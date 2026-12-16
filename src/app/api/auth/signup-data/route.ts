import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import crypto from 'node:crypto'
import { cookies } from 'next/headers'
import { prisma } from '@/lib/prisma'
import { checkUsernameAvailability } from '@/lib/username'
import { hashToken, SIGNUP_NONCE_COOKIE } from '@/lib/auth'
import { checkRateLimit, getClientIp, sanitizeEmail, sanitizeText, MAX_LENGTHS } from '@/lib/validation'

const IS_PRODUCTION = process.env.NODE_ENV === 'production' ||
  process.env.NEXTAUTH_URL?.startsWith('https://')

// Store signup data (name, username) temporarily for a new user.
// Bound to an HttpOnly browser nonce cookie so third parties cannot poison
// another email's pending profile or overwrite an existing reservation.
export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req)
    const rateLimit = checkRateLimit(`signup-data:${ip}`, 10, 15 * 60 * 1000)
    if (!rateLimit.allowed) {
      return NextResponse.json({ error: 'Too many signup attempts. Please try again later.' }, { status: 429 })
    }

    const body = await req.json()
    const normalizedEmail = sanitizeEmail(body?.email)
    const cleanName = sanitizeText(body?.name, MAX_LENGTHS.name)
    const rawUsername = typeof body?.username === 'string' ? body.username : ''

    if (!normalizedEmail || !cleanName) {
      return NextResponse.json({ error: 'Valid email and name are required' }, { status: 400 })
    }

    // Opportunistic cleanup: expired signup attempts should never block a later signup.
    await prisma.signupData.deleteMany({ where: { expiresAt: { lt: new Date() } } })

    // Avoid email enumeration: return uniform success if account already exists.
    const existingUser = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    })
    if (existingUser) {
      return NextResponse.json({ success: true })
    }

    const cookieStore = await cookies()
    const existingCookieNonce = cookieStore.get(SIGNUP_NONCE_COOKIE)?.value
    const existingCookieHash = existingCookieNonce ? hashToken(existingCookieNonce) : null

    const existingPending = await prisma.signupData.findUnique({
      where: { email: normalizedEmail },
      select: { id: true, nonceHash: true, expiresAt: true },
    })
    // Do not allow an unrelated browser to overwrite someone else's unexpired pending signup
    if (existingPending && existingPending.expiresAt > new Date() && existingPending.nonceHash && existingPending.nonceHash !== existingCookieHash) {
      return NextResponse.json({ success: true })
    }

    let normalizedUsername: string | null = null
    if (rawUsername) {
      const result = await checkUsernameAvailability(prisma, rawUsername, { excludeSignupEmail: normalizedEmail })
      if (!result.available) {
        return NextResponse.json({ error: result.error }, { status: 400 })
      }
      normalizedUsername = result.normalized
    }

    const nonce = existingCookieNonce && existingPending?.nonceHash === existingCookieHash
      ? existingCookieNonce
      : crypto.randomBytes(32).toString('hex')
    const nonceHash = hashToken(nonce)
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000)

    try {
      await prisma.signupData.upsert({
        where: { email: normalizedEmail },
        update: {
          name: cleanName,
          username: normalizedUsername,
          nonceHash,
          expiresAt,
        },
        create: {
          email: normalizedEmail,
          name: cleanName,
          username: normalizedUsername,
          nonceHash,
          expiresAt,
        },
      })
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return NextResponse.json({ error: 'This username is already taken. Please choose another.' }, { status: 409 })
      }
      throw error
    }

    const response = NextResponse.json({ success: true })
    response.cookies.set(SIGNUP_NONCE_COOKIE, nonce, {
      httpOnly: true,
      secure: IS_PRODUCTION,
      sameSite: 'lax',
      path: '/',
      maxAge: 24 * 60 * 60,
    })
    return response
  } catch (error) {
    console.error('Error storing signup data:', error)
    return NextResponse.json({ error: 'Failed to process signup' }, { status: 500 })
  }
}
