import { prisma } from '@/lib/prisma'
import { NextResponse } from 'next/server'
import { getAuthSession } from '@/lib/auth'
import { sanitizeText, sanitizeInteger, validateEnum, MAX_LENGTHS } from '@/lib/validation'

const PLANTING_STATUSES = ['planted', 'germinated', 'growing', 'harvested', 'failed'] as const

export async function GET() {
  try {
    // Require authentication
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Only fetch plantings belonging to the authenticated user
    const plantings = await prisma.planting.findMany({
      where: { userId: session.user.id },
      orderBy: { createdAt: 'desc' },
      include: { 
        seed: true,
        plantingEvents: {
          orderBy: { date: 'desc' },
        },
      },
    })
    return NextResponse.json(plantings)
  } catch (error) {
    console.error('Error fetching plantings:', error)
    return NextResponse.json({ error: 'Failed to fetch plantings' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    // Require authentication
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const data = await request.json()

    if (data.locationId && !await prisma.gardenLocation.findFirst({
      where: { id: data.locationId, userId: session.user.id },
      select: { id: true },
    })) {
      return NextResponse.json({ error: 'Location not found' }, { status: 404 })
    }
    
    // Verify the seed belongs to this user before creating planting
    if (data.seedId) {
      const seed = await prisma.seed.findFirst({
        where: { 
          id: data.seedId,
          userId: session.user.id,
        },
      })
      if (!seed) {
        return NextResponse.json({ error: 'Seed not found' }, { status: 404 })
      }
    }

    const locationName = sanitizeText(data.location || data.locationName, MAX_LENGTHS.name) || 'Garden'
    const quantityPlanted = sanitizeInteger(data.quantityPlanted, 1, 1000000) ?? 1
    const status = validateEnum(data.status, PLANTING_STATUSES, 'planted')
    const notes = sanitizeText(data.notes, MAX_LENGTHS.notes)
    const method = sanitizeText(data.method, MAX_LENGTHS.shortText)
    const initialNotes = sanitizeText(data.initialNotes, MAX_LENGTHS.notes)
    const parsedDate = data.plantingDate ? new Date(data.plantingDate) : new Date()
    if (isNaN(parsedDate.getTime())) {
      return NextResponse.json({ error: 'Invalid planting date' }, { status: 400 })
    }

    const planting = await prisma.planting.create({
      data: {
        seedId: data.seedId,
        userId: session.user.id, // Secure: use authenticated user ID
        locationName,
        locationId: data.locationId || null,
        quantityPlanted,
        status,
        notes,
        // Create initial planting event
        plantingEvents: {
          create: {
            date: parsedDate,
            quantity: quantityPlanted,
            method,
            notes: initialNotes,
          },
        },
      },
      include: {
        seed: true,
        plantingEvents: true,
      },
    })

    return NextResponse.json(planting, { status: 201 })
  } catch (error) {
    console.error('Error creating planting:', error)
    return NextResponse.json({ error: 'Failed to create planting' }, { status: 500 })
  }
}
