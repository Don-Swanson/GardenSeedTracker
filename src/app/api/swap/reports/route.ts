import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthSession } from '@/lib/auth'
import { sanitizeText, checkRateLimit, MAX_LENGTHS } from '@/lib/validation'
import { isBlockedEitherWay } from '@/lib/swap'
import { notifyAdmins } from '@/lib/admin-notifications'

// POST /api/swap/reports - report a listing or a specific message
export async function POST(req: NextRequest) {
  try {
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const rateLimit = checkRateLimit(`swap-report-create:${session.user.id}`, 10, 60 * 60 * 1000)
    if (!rateLimit.allowed) {
      return NextResponse.json({ error: 'Too many reports filed. Please try again later.' }, { status: 429 })
    }

    const data = await req.json()
    const requestedListingId = sanitizeText(data.listingId, MAX_LENGTHS.name)
    const messageId = sanitizeText(data.messageId, MAX_LENGTHS.name)
    const reason = sanitizeText(data.reason, MAX_LENGTHS.mediumText)

    if (!requestedListingId && !messageId) {
      return NextResponse.json({ error: 'A listing or message must be specified' }, { status: 400 })
    }
    if (!reason) {
      return NextResponse.json({ error: 'A reason is required' }, { status: 400 })
    }

    let listingId: string | null = requestedListingId
    let reportedUserId: string | null = null
    let snapshotText: string | null = null

    if (messageId) {
      // Derive listingId from the message's own thread so reporters cannot pair a message with an unrelated listing
      const message = await prisma.swapMessage.findUnique({
        where: { id: messageId },
        select: {
          senderId: true,
          body: true,
          thread: { select: { initiatorId: true, ownerId: true, listingId: true } },
        },
      })
      if (!message) {
        return NextResponse.json({ error: 'Message not found' }, { status: 404 })
      }
      const isParticipant = message.thread.initiatorId === session.user.id || message.thread.ownerId === session.user.id
      if (!isParticipant) {
        return NextResponse.json({ error: 'Message not found' }, { status: 404 })
      }
      listingId = message.thread.listingId
      reportedUserId = message.senderId
      snapshotText = message.body.slice(0, MAX_LENGTHS.mediumText)
    } else if (listingId) {
      const listing = await prisma.swapListing.findUnique({
        where: { id: listingId },
        select: { userId: true, status: true, customPlantName: true, variety: true, description: true, plantType: { select: { name: true } } },
      })
      if (!listing || listing.status === 'deleted' || (listing.status === 'hidden' && listing.userId !== session.user.id)) {
        return NextResponse.json({ error: 'Listing not found' }, { status: 404 })
      }
      if (listing.userId !== session.user.id && await isBlockedEitherWay(prisma, session.user.id, listing.userId)) {
        return NextResponse.json({ error: 'Listing not found' }, { status: 404 })
      }
      reportedUserId = listing.userId
      const title = listing.plantType?.name || listing.customPlantName || 'Listing'
      snapshotText = `${title}${listing.variety ? ` (${listing.variety})` : ''}${listing.description ? `: ${listing.description}` : ''}`.slice(0, MAX_LENGTHS.mediumText)
    }

    // Deduplicate open reports from the same reporter against the same target
    const existingOpen = await prisma.swapReport.findFirst({
      where: {
        reporterId: session.user.id,
        status: 'pending',
        ...(messageId ? { messageId } : { listingId, messageId: null }),
      },
      select: { id: true },
    })
    if (existingOpen) {
      return NextResponse.json({ id: existingOpen.id, duplicate: true }, { status: 200 })
    }

    const report = await prisma.swapReport.create({
      data: {
        reporterId: session.user.id,
        listingId,
        messageId,
        reportedUserId,
        reason,
        snapshotText,
      },
    })

    // Do not include reporter PII or raw report reason in outbound email; admins review in the console
    notifyAdmins('newSwapReport', {}).catch(err => console.error('Failed to notify admins of swap report:', err))

    return NextResponse.json(report, { status: 201 })
  } catch (error) {
    console.error('Error creating swap report:', error)
    return NextResponse.json({ error: 'Failed to file report' }, { status: 500 })
  }
}
