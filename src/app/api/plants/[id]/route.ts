import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthSession } from '@/lib/auth'

// GET /api/plants/[id] - Get plant details
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const session = await getAuthSession()

    const plant = await prisma.plantingGuide.findUnique({
      where: { id },
      omit: { sourceData: true },
      include: {
        submittedBy: {
          select: {
            username: true,
          },
        },
      },
    })

    if (!plant) {
      return NextResponse.json({ error: 'Plant not found' }, { status: 404 })
    }

    // Only approved plants are visible publicly; unapproved submissions are visible only to admins or the submitter
    if (!plant.isApproved) {
      const isAdmin = session?.user?.role === 'admin'
      const isSubmitter = !!session?.user?.id && plant.submittedById === session.user.id
      if (!isAdmin && !isSubmitter) {
        return NextResponse.json({ error: 'Plant not found' }, { status: 404 })
      }
    }

    return NextResponse.json(plant)
  } catch (error) {
    console.error('Error fetching plant:', error)
    return NextResponse.json({ error: 'Failed to fetch plant' }, { status: 500 })
  }
}
