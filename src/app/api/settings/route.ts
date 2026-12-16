import { prisma } from '@/lib/prisma'
import { NextResponse } from 'next/server'
import { getAuthSession } from '@/lib/auth'
import { sanitizeText, sanitizeNumber, sanitizeInteger, isValidTimezone } from '@/lib/validation'

const ZONE_REGEX = /^(?:[1-9]|1[0-3])[ab]$/i

function parseOptionalDate(value: unknown): Date | null {
  if (!value) return null
  const d = new Date(String(value))
  return isNaN(d.getTime()) ? null : d
}

function sanitizeSettingsInput(data: Record<string, unknown>, existing?: {
  timezone: string | null
  enableIndoorStartReminders: boolean
  enableDirectSowReminders: boolean
  enableTransplantReminders: boolean
  enableFallReminders: boolean
  enableWishlistReminders: boolean
  swapMessageEmails: boolean
  reminderLeadDays: number
}) {
  const rawZone = sanitizeText(typeof data.hardinessZone === 'string' ? data.hardinessZone : null, 10)
  const hardinessZone = rawZone && ZONE_REGEX.test(rawZone) ? rawZone.toLowerCase() : null
  const zipCode = sanitizeText(typeof data.zipCode === 'string' ? data.zipCode : null, 20)
  const latitude = sanitizeNumber(data.latitude as number | string | null | undefined, -90, 90)
  const longitude = sanitizeNumber(data.longitude as number | string | null | undefined, -180, 180)
  const timezone = data.timezone === undefined
    ? (existing?.timezone ?? null)
    : (isValidTimezone(data.timezone) ? data.timezone : null)

  return {
    zipCode,
    hardinessZone,
    lastFrostDate: parseOptionalDate(data.lastFrostDate),
    firstFrostDate: parseOptionalDate(data.firstFrostDate),
    latitude,
    longitude,
    timezone,
    enableIndoorStartReminders: typeof data.enableIndoorStartReminders === 'boolean'
      ? data.enableIndoorStartReminders
      : (existing?.enableIndoorStartReminders ?? false),
    enableDirectSowReminders: typeof data.enableDirectSowReminders === 'boolean'
      ? data.enableDirectSowReminders
      : (existing?.enableDirectSowReminders ?? false),
    enableTransplantReminders: typeof data.enableTransplantReminders === 'boolean'
      ? data.enableTransplantReminders
      : (existing?.enableTransplantReminders ?? false),
    enableFallReminders: typeof data.enableFallReminders === 'boolean'
      ? data.enableFallReminders
      : (existing?.enableFallReminders ?? true),
    enableWishlistReminders: typeof data.enableWishlistReminders === 'boolean'
      ? data.enableWishlistReminders
      : (existing?.enableWishlistReminders ?? false),
    swapMessageEmails: typeof data.swapMessageEmails === 'boolean'
      ? data.swapMessageEmails
      : (existing?.swapMessageEmails ?? true),
    reminderLeadDays: sanitizeInteger(data.reminderLeadDays as number | string | null | undefined, 0, 90)
      ?? (existing?.reminderLeadDays ?? 7),
  }
}

export async function GET() {
  try {
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    let settings = await prisma.userSettings.findUnique({
      where: { userId: session.user.id },
    })

    if (!settings) {
      settings = await prisma.userSettings.create({
        data: {
          userId: session.user.id,
          hardinessZone: '7a',
        },
      })
    }

    return NextResponse.json(settings)
  } catch (error) {
    console.error('Error fetching settings:', error)
    return NextResponse.json({ error: 'Failed to fetch settings' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const data = await request.json()
    const existing = await prisma.userSettings.findUnique({
      where: { userId: session.user.id },
    })

    if (existing) {
      return NextResponse.json({ error: 'Settings already exist, use PUT to update' }, { status: 409 })
    }

    const settings = await prisma.userSettings.create({
      data: {
        userId: session.user.id,
        ...sanitizeSettingsInput(data),
      },
    })

    return NextResponse.json(settings, { status: 201 })
  } catch (error) {
    console.error('Error creating settings:', error)
    return NextResponse.json({ error: 'Failed to create settings' }, { status: 500 })
  }
}

export async function PUT(request: Request) {
  try {
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const data = await request.json()
    const existing = await prisma.userSettings.findUnique({
      where: { userId: session.user.id },
    })

    if (!existing) {
      const settings = await prisma.userSettings.create({
        data: {
          userId: session.user.id,
          ...sanitizeSettingsInput(data),
        },
      })
      return NextResponse.json(settings)
    }

    const settings = await prisma.userSettings.update({
      where: { userId: session.user.id },
      data: sanitizeSettingsInput(data, existing),
    })

    return NextResponse.json(settings)
  } catch (error) {
    console.error('Error updating settings:', error)
    return NextResponse.json({ error: 'Failed to update settings' }, { status: 500 })
  }
}
