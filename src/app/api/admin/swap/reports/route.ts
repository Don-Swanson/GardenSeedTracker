import { NextRequest, NextResponse } from 'next/server'
import { getAdminSession } from '@/lib/auth'
import { prisma } from '@/lib/prisma'

// GET /api/admin/swap/reports - list swap board reports with bounded pagination
export async function GET(req: NextRequest) {
  try {
    const session = await getAdminSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const { searchParams } = new URL(req.url)
    const status = searchParams.get('status')
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1)
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '50', 10) || 50))
    const where = status && status !== 'all' ? { status } : {}

    const [reports, counts, total] = await Promise.all([
      prisma.swapReport.findMany({
        where,
        include: {
          reporter: { select: { id: true, username: true, email: true } },
          reportedUser: { select: { id: true, username: true, email: true } },
          listing: { select: { id: true, customPlantName: true, status: true, plantType: { select: { name: true } } } },
          message: { select: { id: true, body: true, threadId: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.swapReport.groupBy({ by: ['status'], _count: true }),
      prisma.swapReport.count({ where }),
    ])

    const countsByStatus: Record<string, number> = { pending: 0, resolved: 0, dismissed: 0 }
    for (const c of counts) countsByStatus[c.status] = c._count

    return NextResponse.json({
      reports,
      counts: countsByStatus,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    })
  } catch (error) {
    console.error('Error fetching swap reports:', error)
    return NextResponse.json({ error: 'Failed to fetch swap reports' }, { status: 500 })
  }
}
