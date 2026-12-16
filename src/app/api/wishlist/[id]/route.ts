import { prisma } from '@/lib/prisma'
import { NextResponse } from 'next/server'
import { getAuthSession } from '@/lib/auth'
import { sanitizeUrl, sanitizeText, sanitizeNumber, sanitizeInteger, MAX_LENGTHS } from '@/lib/validation'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    // Require authentication
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params
    
    // Only fetch item if it belongs to the authenticated user
    const item = await prisma.wishlistItem.findFirst({
      where: { 
        id,
        userId: session.user.id, // Security: scope to user
      },
      include: {
        plantType: {
          select: { name: true }
        }
      }
    })

    if (!item) {
      return NextResponse.json({ error: 'Item not found' }, { status: 404 })
    }

    return NextResponse.json(item)
  } catch (error) {
    console.error('Error fetching item:', error)
    return NextResponse.json({ error: 'Failed to fetch item' }, { status: 500 })
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    // Require authentication
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params
    const data = await request.json()

    // Verify item belongs to user before updating
    const existing = await prisma.wishlistItem.findFirst({
      where: { id, userId: session.user.id },
    })
    
    if (!existing) {
      return NextResponse.json({ error: 'Item not found' }, { status: 404 })
    }

    const item = await prisma.wishlistItem.update({
      where: { id },
      data: {
        customPlantName: (data.name === undefined && data.customPlantName === undefined)
          ? undefined
          : sanitizeText(data.name || data.customPlantName, MAX_LENGTHS.name),
        plantTypeId: data.plantTypeId === undefined ? undefined : sanitizeText(data.plantTypeId, MAX_LENGTHS.name),
        variety: data.variety === undefined ? undefined : sanitizeText(data.variety, MAX_LENGTHS.name),
        brand: data.brand === undefined ? undefined : sanitizeText(data.brand, MAX_LENGTHS.name),
        estimatedPrice: data.estimatedPrice === undefined ? undefined : sanitizeNumber(data.estimatedPrice, 0, 100000),
        priority: data.priority === undefined ? undefined : (sanitizeInteger(data.priority, 1, 5) ?? existing.priority),
        sourceUrl: data.sourceUrl === undefined ? undefined : sanitizeUrl(data.sourceUrl),
        notes: data.notes === undefined ? undefined : sanitizeText(data.notes, MAX_LENGTHS.notes),
        purchased: typeof data.purchased === 'boolean' ? data.purchased : undefined,
        indoorStartWeeks: data.indoorStartWeeks === undefined ? undefined : sanitizeInteger(data.indoorStartWeeks, 0, 20),
        outdoorStartWeeks: data.outdoorStartWeeks === undefined ? undefined : sanitizeInteger(data.outdoorStartWeeks, -10, 20),
      },
    })

    return NextResponse.json(item)
  } catch (error) {
    console.error('Error updating item:', error)
    return NextResponse.json({ error: 'Failed to update item' }, { status: 500 })
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    // Require authentication
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params
    
    // Verify item belongs to user before deleting
    const existing = await prisma.wishlistItem.findFirst({
      where: { id, userId: session.user.id },
    })
    
    if (!existing) {
      return NextResponse.json({ error: 'Item not found' }, { status: 404 })
    }

    await prisma.wishlistItem.delete({
      where: { id },
    })

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deleting item:', error)
    return NextResponse.json({ error: 'Failed to delete item' }, { status: 500 })
  }
}
