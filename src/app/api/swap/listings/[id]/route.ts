import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthSession } from '@/lib/auth'
import { sanitizeInteger, sanitizeText, validateEnum, MAX_LENGTHS } from '@/lib/validation'
import { SWAP_QUANTITY_MAX_LENGTH, isBlockedEitherWay, serializePublicSwapListing } from '@/lib/swap'

const EDITABLE_STATUSES = ['active', 'completed', 'closed'] as const

// GET /api/swap/listings/[id] - listing detail
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params
    const listing = await prisma.swapListing.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, username: true, lastActiveAt: true } },
        plantType: { select: { id: true, name: true, category: true } },
      },
    })

    const isOwner = listing?.userId === session.user.id
    if (!listing || listing.status === 'deleted' || (listing.status === 'hidden' && !isOwner)) {
      return NextResponse.json({ error: 'Listing not found' }, { status: 404 })
    }

    if (!isOwner && await isBlockedEitherWay(prisma, session.user.id, listing.userId)) {
      return NextResponse.json({ error: 'Listing not found' }, { status: 404 })
    }

    return NextResponse.json(isOwner ? listing : serializePublicSwapListing(listing))
  } catch (error) {
    console.error('Error fetching swap listing:', error)
    return NextResponse.json({ error: 'Failed to fetch swap listing' }, { status: 500 })
  }
}

// PATCH /api/swap/listings/[id] - owner-only edit or status change
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params
    const existing = await prisma.swapListing.findFirst({ where: { id, userId: session.user.id } })
    if (!existing || existing.status === 'deleted') {
      return NextResponse.json({ error: 'Listing not found' }, { status: 404 })
    }

    // Owners cannot reactivate or edit moderator-hidden listings
    if (existing.status === 'hidden') {
      return NextResponse.json({ error: 'This listing has been hidden by a moderator and cannot be modified' }, { status: 403 })
    }

    const data = await req.json()
    const update: Record<string, unknown> = {}

    if (data.status !== undefined) {
      update.status = validateEnum(data.status, EDITABLE_STATUSES, existing.status as typeof EDITABLE_STATUSES[number])
    }
    if (data.description !== undefined) update.description = sanitizeText(data.description, MAX_LENGTHS.mediumText)
    if (data.variety !== undefined) update.variety = sanitizeText(data.variety, MAX_LENGTHS.name)
    if (data.quantity !== undefined) update.quantity = sanitizeText(data.quantity, SWAP_QUANTITY_MAX_LENGTH)
    if (data.shippingOk !== undefined) update.shippingOk = data.shippingOk === true
    if (data.localPickupOk !== undefined) update.localPickupOk = data.localPickupOk !== false

    const reduceSeedQuantityBy = sanitizeInteger(data.reduceSeedQuantityBy, 1, 1000000)
    const isCompleting = update.status === 'completed'

    // Atomic lifecycle transition + optional inventory debit inside one transaction
    const result = await prisma.$transaction(async tx => {
      const updated = await tx.swapListing.updateMany({
        where: {
          id,
          userId: session.user.id,
          status: isCompleting ? { notIn: ['completed', 'hidden', 'deleted'] } : { notIn: ['hidden', 'deleted'] },
        },
        data: update,
      })

      if (updated.count === 0) {
        return { conflict: true as const }
      }

      if (isCompleting && reduceSeedQuantityBy && existing.seedId) {
        const seed = await tx.seed.findFirst({
          where: { id: existing.seedId, userId: session.user.id },
          select: { id: true, quantity: true },
        })
        if (seed) {
          await tx.seed.update({
            where: { id: seed.id },
            data: { quantity: Math.max(0, seed.quantity - reduceSeedQuantityBy) },
          })
        }
      }

      const listing = await tx.swapListing.findUnique({ where: { id } })
      return { conflict: false as const, listing }
    })

    if (result.conflict) {
      return NextResponse.json({ error: 'Listing state changed and cannot be updated' }, { status: 409 })
    }

    return NextResponse.json(result.listing)
  } catch (error) {
    console.error('Error updating swap listing:', error)
    return NextResponse.json({ error: 'Failed to update swap listing' }, { status: 500 })
  }
}

// DELETE /api/swap/listings/[id] - owner-only soft removal (preserves moderation & report evidence)
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params
    const existing = await prisma.swapListing.findFirst({ where: { id, userId: session.user.id } })
    if (!existing || existing.status === 'deleted') {
      return NextResponse.json({ error: 'Listing not found' }, { status: 404 })
    }

    if (existing.status === 'hidden') {
      return NextResponse.json({ error: 'Moderated listings cannot be deleted by the owner' }, { status: 403 })
    }

    // Soft-delete so threads, messages, and SwapReport evidence are never cascaded away
    await prisma.swapListing.updateMany({
      where: { id, userId: session.user.id, status: { notIn: ['hidden', 'deleted'] } },
      data: { status: 'deleted' },
    })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deleting swap listing:', error)
    return NextResponse.json({ error: 'Failed to delete swap listing' }, { status: 500 })
  }
}
