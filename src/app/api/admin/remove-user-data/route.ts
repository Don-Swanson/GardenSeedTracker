import { NextResponse } from 'next/server'
import { getAdminSession } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { getRequestMetadata } from '@/lib/audit'
import { sanitizeEmail, sanitizeText, MAX_LENGTHS } from '@/lib/validation'

const VALID_DATA_TYPES = ['plantings', 'seeds', 'wishlist', 'images', 'locations', 'pro-data', 'all'] as const
type DataType = typeof VALID_DATA_TYPES[number]

// Admin-only endpoint to remove user data atomically with audit log
// POST /api/admin/remove-user-data
export async function POST(request: Request) {
  try {
    const session = await getAdminSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const body = await request.json()
    const userId = typeof body?.userId === 'string' ? body.userId.trim() : ''
    const userEmail = typeof body?.userEmail === 'string' ? sanitizeEmail(body.userEmail) : null
    const reason = sanitizeText(body?.reason, MAX_LENGTHS.mediumText)
    const rawDataTypes = Array.isArray(body?.dataTypes) ? body.dataTypes : []
    const dataTypes = rawDataTypes.filter((t: unknown): t is DataType => typeof t === 'string' && VALID_DATA_TYPES.includes(t as DataType))

    if ((userId && userEmail) || (!userId && !userEmail)) {
      return NextResponse.json({ error: 'Provide exactly one of userId or valid userEmail' }, { status: 400 })
    }

    if (dataTypes.length === 0) {
      return NextResponse.json({ error: 'dataTypes array is required' }, { status: 400 })
    }

    if (!reason) {
      return NextResponse.json({ error: 'A non-empty string reason is required for audit purposes' }, { status: 400 })
    }

    const targetUser = await prisma.user.findFirst({
      where: userId ? { id: userId } : { email: userEmail! },
      select: { id: true, email: true, name: true },
    })

    if (!targetUser) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    const { ipAddress, userAgent } = getRequestMetadata(request)
    const shouldDelete = (type: DataType) =>
      dataTypes.includes(type) || dataTypes.includes('all') || dataTypes.includes('pro-data')

    const deletedCounts = await prisma.$transaction(async tx => {
      const counts: Record<string, number> = {}

      if (shouldDelete('plantings')) {
        const plantingEvents = await tx.plantingEvent.deleteMany({
          where: { planting: { userId: targetUser.id } },
        })
        counts['plantingEvents'] = plantingEvents.count
        const plantings = await tx.planting.deleteMany({ where: { userId: targetUser.id } })
        counts['plantings'] = plantings.count
      }

      if (shouldDelete('locations')) {
        const locations = await tx.gardenLocation.deleteMany({ where: { userId: targetUser.id } })
        counts['gardenLocations'] = locations.count
      }

      if (dataTypes.includes('seeds') || dataTypes.includes('all')) {
        const seeds = await tx.seed.deleteMany({ where: { userId: targetUser.id } })
        counts['seeds'] = seeds.count
      }

      if (dataTypes.includes('wishlist') || dataTypes.includes('all')) {
        const wishlist = await tx.wishlistItem.deleteMany({ where: { userId: targetUser.id } })
        counts['wishlistItems'] = wishlist.count
      }

      if (dataTypes.includes('all')) {
        const settings = await tx.userSettings.deleteMany({ where: { userId: targetUser.id } })
        counts['settings'] = settings.count
      }

      if (shouldDelete('pro-data')) {
        const requests = await tx.plantRequest.deleteMany({ where: { userId: targetUser.id } })
        counts['plantRequests'] = requests.count
      }

      // Commit deletions and audit record together so destructive mutations never commit without an audit trail
      await tx.adminAuditLog.create({
        data: {
          adminId: session.user.id,
          adminEmail: session.user.email || '',
          action: 'delete_user_data',
          targetType: 'user',
          targetId: targetUser.id,
          targetEmail: targetUser.email,
          reason,
          details: JSON.stringify({ dataTypes, deletedCounts: counts }),
          ipAddress,
          userAgent,
        },
      })

      return counts
    })

    return NextResponse.json({
      message: `Successfully removed data for ${targetUser.email}`,
      user: {
        id: targetUser.id,
        email: targetUser.email,
        name: targetUser.name,
      },
      deletedCounts,
      removedBy: session.user.email,
      reason,
      timestamp: new Date().toISOString(),
    })
  } catch (error) {
    console.error('Failed to remove user data:', error)
    return NextResponse.json({ error: 'Failed to remove user data' }, { status: 500 })
  }
}

// GET - List users for admin review (bounded)
export async function GET(request: Request) {
  try {
    const session = await getAdminSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1)
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '50', 10) || 50))

    const [users, total] = await Promise.all([
      prisma.user.findMany({
        select: {
          id: true,
          email: true,
          name: true,
          createdAt: true,
          _count: {
            select: {
              seeds: true,
              plantings: true,
              wishlistItems: true,
              gardenLocations: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.user.count(),
    ])

    return NextResponse.json({
      count: users.length,
      total,
      page,
      limit,
      users: users.map(user => ({
        id: user.id,
        email: user.email,
        name: user.name,
        createdAt: user.createdAt,
        dataCounts: user._count,
      })),
    })
  } catch (error) {
    console.error('Failed to list users:', error)
    return NextResponse.json({ error: 'Failed to list users' }, { status: 500 })
  }
}
