import { NextRequest, NextResponse } from 'next/server'
import { getAdminSession } from '@/lib/auth'
import { prisma } from '@/lib/prisma'

// GET /api/admin/users - List users with filtering and bounded pagination
export async function GET(req: NextRequest) {
  try {
    const session = await getAdminSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const { searchParams } = new URL(req.url)
    const search = (searchParams.get('search') || '').slice(0, 100)
    const filter = searchParams.get('filter') || 'all'
    const sort = searchParams.get('sort') === 'lastActive' ? 'lastActive' : 'joined'
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1)
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '10', 10) || 10))
    const skip = (page - 1) * limit

    // Build where clause
    const where: any = {}

    // Search filter
    if (search) {
      where.OR = [
        { email: { contains: search } },
        { name: { contains: search } }
      ]
    }

    // Status filter
    switch (filter) {
      case 'admin':
        where.role = 'admin'
        break
    }

    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        select: {
          id: true,
          email: true,
          name: true,
          username: true,
          role: true,
          createdAt: true,
          lastActiveAt: true,
          _count: {
            select: {
              seeds: true,
              plantings: true
            }
          }
        },
        orderBy: sort === 'lastActive'
          ? [{ lastActiveAt: 'desc' }, { createdAt: 'desc' }]
          : { createdAt: 'desc' },
        skip,
        take: limit
      }),
      prisma.user.count({ where })
    ])

    return NextResponse.json({
      users: users.map((user: any) => ({
        ...user,
        seedCount: user._count.seeds,
        plantingCount: user._count.plantings
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    })
  } catch (error) {
    console.error('Error fetching users:', error)
    return NextResponse.json({ error: 'Failed to fetch users' }, { status: 500 })
  }
}
