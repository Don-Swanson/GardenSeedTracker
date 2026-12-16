import { NextRequest, NextResponse } from 'next/server'
import { getAdminSession } from '@/lib/auth'
import { prisma } from '@/lib/prisma'

// GET /api/admin/submissions - List plant submissions with bounded pagination
export async function GET(req: NextRequest) {
  try {
    const session = await getAdminSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const { searchParams } = new URL(req.url)
    const status = searchParams.get('status') || 'all'
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1)
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '20', 10) || 20))
    const skip = (page - 1) * limit

    const where: Record<string, unknown> = {}
    if (status && status !== 'all') {
      where.status = status
    }

    const [submissions, total] = await Promise.all([
      prisma.plantRequest.findMany({
        where,
        include: {
          user: {
            select: {
              id: true,
              email: true,
              name: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.plantRequest.count({ where }),
    ])

    // Batch-fetch associated PlantingGuides in a single query (avoids N+1)
    const plantNames = Array.from(new Set(submissions.map(s => s.plantName)))
    const guides = plantNames.length > 0
      ? await prisma.plantingGuide.findMany({
          where: { name: { in: plantNames }, isUserSubmitted: true },
        })
      : []
    const guideByName = new Map(guides.map(g => [g.name, g]))

    const submissionsWithPlantData = submissions.map(submission => ({
      ...submission,
      plantingGuide: guideByName.get(submission.plantName) ?? null,
    }))

    return NextResponse.json({
      submissions: submissionsWithPlantData,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    })
  } catch (error) {
    console.error('Error fetching submissions:', error)
    return NextResponse.json({ error: 'Failed to fetch submissions' }, { status: 500 })
  }
}
