import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { getAuthSession } from '@/lib/auth'
import { sanitizeText, checkRateLimit, MAX_LENGTHS } from '@/lib/validation'
import { SWAP_MESSAGE_MAX_LENGTH, isBlockedEitherWay, isListingExpired, isThreadUnread } from '@/lib/swap'
import { notifyThreadParticipant } from '@/lib/swap-notifications'

const threadInclude = {
  listing: { select: { id: true, customPlantName: true, type: true, status: true, plantType: { select: { name: true } } } },
  initiator: { select: { id: true, username: true } },
  owner: { select: { id: true, username: true } },
  messages: { orderBy: { createdAt: 'desc' as const }, take: 1 },
}

// GET /api/swap/threads - your inbox (as initiator or listing owner)
export async function GET() {
  try {
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const userId = session.user.id

    const threads = await prisma.swapThread.findMany({
      where: { OR: [{ initiatorId: userId }, { ownerId: userId }] },
      include: threadInclude,
      orderBy: { lastMessageAt: 'desc' },
    })

    return NextResponse.json({
      threads: threads.map(thread => ({
        id: thread.id,
        listing: thread.listing,
        otherUser: thread.initiatorId === userId ? thread.owner : thread.initiator,
        lastMessage: thread.messages[0] || null,
        lastMessageAt: thread.lastMessageAt,
        unread: isThreadUnread(thread, userId),
      })),
    })
  } catch (error) {
    console.error('Error fetching swap threads:', error)
    return NextResponse.json({ error: 'Failed to fetch swap threads' }, { status: 500 })
  }
}

// POST /api/swap/threads - start (or continue) a conversation about a listing
export async function POST(req: NextRequest) {
  try {
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const userId = session.user.id

    const sender = await prisma.user.findUnique({ where: { id: userId }, select: { username: true } })
    if (!sender?.username) {
      return NextResponse.json({ error: 'Set a username in Settings before messaging on the swap board' }, { status: 400 })
    }

    const rateLimit = checkRateLimit(`swap-message-send:${userId}`, 30, 60 * 60 * 1000)
    if (!rateLimit.allowed) {
      return NextResponse.json({ error: 'Too many messages sent. Please try again later.' }, { status: 429 })
    }

    const data = await req.json()
    const listingId = sanitizeText(data.listingId, MAX_LENGTHS.name)
    const body = sanitizeText(data.message, SWAP_MESSAGE_MAX_LENGTH)
    if (!listingId || !body) {
      return NextResponse.json({ error: 'A listing and a message are required' }, { status: 400 })
    }

    const listing = await prisma.swapListing.findUnique({
      where: { id: listingId },
      select: { id: true, userId: true, status: true, expiresAt: true, customPlantName: true, plantType: { select: { name: true } } },
    })
    if (!listing || listing.status === 'hidden' || listing.status === 'deleted') {
      return NextResponse.json({ error: 'Listing not found' }, { status: 404 })
    }
    if (listing.userId === userId) {
      return NextResponse.json({ error: "You can't message yourself about your own listing" }, { status: 400 })
    }

    const txResult = await prisma.$transaction(async tx => {
      if (await isBlockedEitherWay(tx, userId, listing.userId)) {
        return { error: 'Unable to message this user', status: 403 as const }
      }

      let thread = await tx.swapThread.findUnique({
        where: { listingId_initiatorId: { listingId, initiatorId: userId } },
      })

      if (!thread) {
        if (listing.status !== 'active' || isListingExpired(listing)) {
          return { error: 'This listing is no longer active', status: 400 as const }
        }
        try {
          thread = await tx.swapThread.create({
            data: { listingId, initiatorId: userId, ownerId: listing.userId },
          })
        } catch (err) {
          if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
            thread = await tx.swapThread.findUniqueOrThrow({
              where: { listingId_initiatorId: { listingId, initiatorId: userId } },
            })
          } else {
            throw err
          }
        }
      }

      const now = new Date()
      await tx.swapMessage.create({ data: { threadId: thread.id, senderId: userId, body } })
      const updatedThread = await tx.swapThread.update({
        where: { id: thread.id },
        data: { lastMessageAt: now, initiatorLastReadAt: now },
      })
      return { threadId: updatedThread.id, status: 201 as const }
    })

    if ('error' in txResult) {
      return NextResponse.json({ error: txResult.error }, { status: txResult.status })
    }

    await notifyThreadParticipant({
      threadId: txResult.threadId,
      recipientId: listing.userId,
      senderUsername: sender.username,
      plantName: listing.plantType?.name || listing.customPlantName || 'plant',
    })

    return NextResponse.json({ threadId: txResult.threadId }, { status: 201 })
  } catch (error) {
    console.error('Error sending swap message:', error)
    return NextResponse.json({ error: 'Failed to send message' }, { status: 500 })
  }
}
