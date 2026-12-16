import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthSession } from '@/lib/auth'

// POST /api/swap/threads/[id]/read - mark a conversation as read (origin-checked mutation)
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const userId = session.user.id
    const { id } = await params

    const thread = await prisma.swapThread.findUnique({
      where: { id },
      select: { id: true, initiatorId: true, ownerId: true },
    })

    if (!thread || (thread.initiatorId !== userId && thread.ownerId !== userId)) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })
    }

    const body = await req.json().catch(() => ({}))
    const parsedAt = typeof body?.readThrough === 'string' ? new Date(body.readThrough) : null
    const readAt = parsedAt && !isNaN(parsedAt.getTime()) ? parsedAt : new Date()

    const isInitiator = thread.initiatorId === userId
    await prisma.swapThread.update({
      where: { id },
      data: isInitiator ? { initiatorLastReadAt: readAt } : { ownerLastReadAt: readAt },
    })

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error marking swap thread read:', error)
    return NextResponse.json({ error: 'Failed to update read status' }, { status: 500 })
  }
}
