import type { Prisma, PrismaClient } from '@prisma/client'

// Shared constants/helpers for the seed swap board.

export const SWAP_LISTING_EXPIRY_DAYS = 90
export const SWAP_QUANTITY_MAX_LENGTH = 60
export const SWAP_MESSAGE_MAX_LENGTH = 2000
// At most one "you have a new message" email per thread in this window,
// no matter how many messages arrive - an active back-and-forth shouldn't
// turn into an email per reply.
export const SWAP_MESSAGE_NOTIFY_THROTTLE_MS = 60 * 60 * 1000

/**
 * Coarse, human "how recently active" label for a poster on the swap board.
 * Deliberately imprecise (unlike the admin user list's exact relative time)
 * - a stranger on a public board shouldn't be able to tell "this person was
 * online 4 minutes ago", just a rough sense of whether the account is alive.
 */
export interface ThreadReadState {
  initiatorId: string
  ownerId: string
  lastMessageAt: Date | string
  initiatorLastReadAt: Date | string | null
  ownerLastReadAt: Date | string | null
}

/**
 * Whether `userId` (a participant in the thread) has unread messages.
 * Prisma can't compare two columns of the same row in a WHERE clause, so
 * this is computed in application code against a small fetched set instead
 * of in SQL - fine at this scale (a user's own swap-board threads).
 */
export function isThreadUnread(thread: ThreadReadState, userId: string): boolean {
  const lastMessageAt = new Date(thread.lastMessageAt).getTime()
  if (thread.initiatorId === userId) {
    return !thread.initiatorLastReadAt || new Date(thread.initiatorLastReadAt).getTime() < lastMessageAt
  }
  if (thread.ownerId === userId) {
    return !thread.ownerLastReadAt || new Date(thread.ownerLastReadAt).getTime() < lastMessageAt
  }
  return false
}

/** Whether a new-message email should be sent, given when the thread was last notified. */
export function shouldSendThreadNotification(lastNotifiedAt: Date | string | null): boolean {
  if (!lastNotifiedAt) return true
  return Date.now() - new Date(lastNotifiedAt).getTime() > SWAP_MESSAGE_NOTIFY_THROTTLE_MS
}

/**
 * Coarse, human "how recently active" label for a poster on the swap board.
 * Deliberately imprecise (unlike the admin user list's exact relative time)
 * - a stranger on a public board shouldn't be able to tell "this person was
 * online 4 minutes ago", just a rough sense of whether the account is alive.
 */
export function coarseActivityLabel(lastActiveAt: Date | string | null): string | null {
  if (!lastActiveAt) return null
  const then = new Date(lastActiveAt).getTime()
  const days = (Date.now() - then) / (1000 * 60 * 60 * 24)

  if (days < 1) return 'Active today'
  if (days < 7) return 'Active this week'
  if (days < 30) return 'Active this month'
  return 'Active a while ago'
}

type Db = PrismaClient | Prisma.TransactionClient

/**
 * True if either user has blocked the other. Blocking is safety-oriented,
 * not a social nicety - checked both directions so a blocked user can't
 * just re-initiate contact from the other side.
 */
export async function isBlockedEitherWay(db: Db, userAId: string, userBId: string): Promise<boolean> {
  const block = await db.userBlock.findFirst({
    where: {
      OR: [
        { blockerId: userAId, blockedId: userBId },
        { blockerId: userBId, blockedId: userAId },
      ],
    },
    select: { id: true },
  })
  return !!block
}

export function isListingExpired(listing: { expiresAt: Date | null }): boolean {
  return listing.expiresAt !== null && listing.expiresAt.getTime() <= Date.now()
}

/** Round distance to coarse 5-mile bands so browse results cannot triangulate a ~1 km pin. */
export function coarsenDistanceMiles(miles: number): number {
  if (!Number.isFinite(miles) || miles <= 5) return 5
  return Math.round(miles / 5) * 5
}

/**
 * Strip private/internal fields (coordinates, inventory seedId, real name, exact lastActiveAt)
 * before returning a swap listing to non-owner callers.
 */
export function serializePublicSwapListing<T extends {
  id: string
  userId: string
  type: string
  plantTypeId: string | null
  customPlantName: string | null
  variety: string | null
  quantity: string | null
  description: string | null
  status: string
  shippingOk: boolean
  localPickupOk: boolean
  expiresAt: Date | null
  createdAt: Date
  updatedAt: Date
  plantType?: { id: string; name: string; category: string } | null
  user?: { id: string; username: string | null; lastActiveAt?: Date | null } | null
}>(listing: T, distanceMiles?: number) {
  return {
    id: listing.id,
    userId: listing.userId,
    type: listing.type,
    plantTypeId: listing.plantTypeId,
    customPlantName: listing.customPlantName,
    variety: listing.variety,
    quantity: listing.quantity,
    description: listing.description,
    status: listing.status,
    shippingOk: listing.shippingOk,
    localPickupOk: listing.localPickupOk,
    expiresAt: listing.expiresAt,
    createdAt: listing.createdAt,
    updatedAt: listing.updatedAt,
    plantType: listing.plantType ?? null,
    user: listing.user
      ? {
          id: listing.user.id,
          username: listing.user.username,
          activityLabel: coarseActivityLabel(listing.user.lastActiveAt ?? null),
        }
      : null,
    ...(distanceMiles !== undefined ? { distanceMiles: coarsenDistanceMiles(distanceMiles) } : {}),
  }
}
