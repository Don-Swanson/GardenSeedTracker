import { prisma } from '@/lib/prisma'
import { NextResponse } from 'next/server'
import { getAuthSession } from '@/lib/auth'
import { sanitizeText, sanitizeUrl, sanitizeInteger, MAX_LENGTHS } from '@/lib/validation'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params
    const seed = await prisma.seed.findFirst({
      where: {
        id,
        userId: session.user.id,
      },
      include: {
        plantings: true,
        plantType: true,
      },
    })

    if (!seed) {
      return NextResponse.json({ error: 'Seed not found' }, { status: 404 })
    }

    return NextResponse.json(seed)
  } catch (error) {
    console.error('Error fetching seed:', error)
    return NextResponse.json({ error: 'Failed to fetch seed' }, { status: 500 })
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  return handleUpdate(request, params)
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  return handleUpdate(request, params)
}

function parseOptionalDate(value: unknown): Date | null {
  if (!value) return null
  const parsed = new Date(String(value))
  return isNaN(parsed.getTime()) ? null : parsed
}

async function handleUpdate(
  request: Request,
  params: Promise<{ id: string }>
) {
  try {
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params
    const data = await request.json()

    const existing = await prisma.seed.findFirst({
      where: { id, userId: session.user.id },
    })

    if (!existing) {
      return NextResponse.json({ error: 'Seed not found' }, { status: 404 })
    }

    let plantTypeId: string | null | undefined = undefined
    if (data.plantTypeId !== undefined) {
      if (!data.plantTypeId) {
        plantTypeId = null
      } else if (typeof data.plantTypeId === 'string') {
        const plantType = await prisma.plantingGuide.findUnique({
          where: { id: data.plantTypeId },
          select: { id: true },
        })
        plantTypeId = plantType ? plantType.id : null
      } else {
        plantTypeId = null
      }
    }

    const resolvedPlantTypeId = plantTypeId === undefined ? existing.plantTypeId : plantTypeId
    const finalCustomPlantName = resolvedPlantTypeId
      ? null
      : (data.customPlantName === undefined ? existing.customPlantName : sanitizeText(data.customPlantName, MAX_LENGTHS.name))
    const finalCustomCategory = resolvedPlantTypeId
      ? null
      : (data.customCategory === undefined ? existing.customCategory : sanitizeText(data.customCategory, MAX_LENGTHS.name))

    const seed = await prisma.seed.update({
      where: { id },
      data: {
        nickname: data.nickname === undefined ? undefined : sanitizeText(data.nickname, MAX_LENGTHS.name),
        variety: data.variety === undefined ? undefined : sanitizeText(data.variety, MAX_LENGTHS.name),
        brand: data.brand === undefined ? undefined : sanitizeText(data.brand, MAX_LENGTHS.name),
        quantity: data.quantity === undefined ? undefined : (sanitizeInteger(data.quantity, 0, 1000000) ?? existing.quantity),
        quantityUnit: data.quantityUnit === undefined ? undefined : (sanitizeText(data.quantityUnit, 50) || 'seeds'),
        purchaseDate: data.purchaseDate === undefined ? undefined : parseOptionalDate(data.purchaseDate),
        expirationDate: data.expirationDate === undefined ? undefined : parseOptionalDate(data.expirationDate),
        daysToGerminate: data.daysToGerminate === undefined ? undefined : sanitizeInteger(data.daysToGerminate, 0, 365),
        daysToMaturity: data.daysToMaturity === undefined ? undefined : sanitizeInteger(data.daysToMaturity, 0, 730),
        sunRequirement: data.sunRequirement === undefined ? undefined : sanitizeText(data.sunRequirement, MAX_LENGTHS.shortText),
        waterNeeds: data.waterNeeds === undefined ? undefined : sanitizeText(data.waterNeeds, MAX_LENGTHS.shortText),
        spacing: data.spacing === undefined ? undefined : sanitizeText(data.spacing, MAX_LENGTHS.shortText),
        plantingDepth: data.plantingDepth === undefined ? undefined : sanitizeText(data.plantingDepth, MAX_LENGTHS.shortText),
        plantTypeId,
        customPlantName: finalCustomPlantName,
        customCategory: finalCustomCategory,
        notes: data.notes === undefined ? undefined : sanitizeText(data.notes, MAX_LENGTHS.notes),
        imageUrl: data.imageUrl === undefined ? undefined : sanitizeUrl(data.imageUrl),
        lotNumber: data.lotNumber === undefined ? undefined : sanitizeText(data.lotNumber, MAX_LENGTHS.shortText),
        source: data.source === undefined ? undefined : sanitizeText(data.source, MAX_LENGTHS.name),
        isArchived: typeof data.isArchived === 'boolean' ? data.isArchived : undefined,
        enableIndoorStartReminder: typeof data.enableIndoorStartReminder === 'boolean' ? data.enableIndoorStartReminder : existing.enableIndoorStartReminder,
        enableDirectSowReminder: typeof data.enableDirectSowReminder === 'boolean' ? data.enableDirectSowReminder : existing.enableDirectSowReminder,
        enableTransplantReminder: typeof data.enableTransplantReminder === 'boolean' ? data.enableTransplantReminder : existing.enableTransplantReminder,
      },
      include: { plantType: true },
    })

    return NextResponse.json(seed)
  } catch (error) {
    console.error('Error updating seed:', error)
    return NextResponse.json({ error: 'Failed to update seed' }, { status: 500 })
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params
    const existing = await prisma.seed.findFirst({
      where: { id, userId: session.user.id },
    })

    if (!existing) {
      return NextResponse.json({ error: 'Seed not found' }, { status: 404 })
    }

    await prisma.seed.delete({ where: { id } })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deleting seed:', error)
    return NextResponse.json({ error: 'Failed to delete seed' }, { status: 500 })
  }
}
