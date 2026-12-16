import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { hashToken } from '@/lib/auth'
import { checkRateLimit, getClientIp } from '@/lib/validation'

// GET /api/auth/verify-email-change - Read-only redirect to confirmation page.
// Never mutates state on GET so email link scanners/prefetchers cannot auto-complete changes.
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url)
  const token = searchParams.get('token')
  if (!token || token.length > 256) {
    return NextResponse.redirect(new URL('/settings?error=invalid_token', req.url))
  }
  const confirmUrl = new URL('/auth/verify-email-change', req.url)
  confirmUrl.searchParams.set('token', token)
  return NextResponse.redirect(confirmUrl)
}

// POST /api/auth/verify-email-change - Atomically verify and complete email change
export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req)
    const rateLimit = checkRateLimit(`verify-email-change:${ip}`, 10, 15 * 60 * 1000)
    if (!rateLimit.allowed) {
      return NextResponse.json({ error: 'Too many verification attempts. Please try again later.' }, { status: 429 })
    }

    const body = await req.json().catch(() => null)
    const token = typeof body?.token === 'string' ? body.token.trim() : ''
    if (!token || token.length > 256) {
      return NextResponse.json({ error: 'Invalid verification token' }, { status: 400 })
    }

    const tokenHash = hashToken(token)
    const now = new Date()

    const outcome = await prisma.$transaction(async tx => {
      const user = await tx.user.findFirst({
        where: {
          emailChangeToken: tokenHash,
          emailChangeExpires: { gt: now },
          pendingEmail: { not: null },
        },
        select: {
          id: true,
          email: true,
          pendingEmail: true,
        },
      })

      if (!user || !user.pendingEmail) {
        return { status: 'expired' as const }
      }

      const oldEmail = user.email
      const newEmail = user.pendingEmail

      const existingUser = await tx.user.findUnique({
        where: { email: newEmail },
        select: { id: true },
      })

      if (existingUser) {
        // Only clear pending state if it still matches this exact token
        await tx.user.updateMany({
          where: { id: user.id, emailChangeToken: tokenHash },
          data: {
            pendingEmail: null,
            emailChangeToken: null,
            emailChangeExpires: null,
          },
        })
        return { status: 'email_taken' as const }
      }

      // Atomic consumption guarded by user ID, token digest, pending email, and expiry
      const updated = await tx.user.updateMany({
        where: {
          id: user.id,
          emailChangeToken: tokenHash,
          pendingEmail: newEmail,
          emailChangeExpires: { gt: now },
        },
        data: {
          email: newEmail,
          pendingEmail: null,
          emailChangeToken: null,
          emailChangeExpires: null,
          emailVerified: now,
          sessionVersion: { increment: 1 },
        },
      })

      if (updated.count === 0) {
        return { status: 'expired' as const }
      }

      // Purge any outstanding magic links for old or new email addresses
      await tx.verificationToken.deleteMany({
        where: { identifier: { in: [oldEmail, newEmail] } },
      })

      // Keep admin notification email synced if linked by userId
      await tx.adminNotificationSettings.updateMany({
        where: { userId: user.id },
        data: { adminEmail: newEmail },
      })

      return { status: 'ok' as const, userId: user.id }
    })

    if (outcome.status === 'expired') {
      return NextResponse.json({ error: 'Verification link is invalid or has expired' }, { status: 400 })
    }
    if (outcome.status === 'email_taken') {
      return NextResponse.json({ error: 'This email is already in use by another account' }, { status: 409 })
    }

    return NextResponse.json({
      success: true,
      message: 'Email updated. Please sign in again with your new email address.',
    })
  } catch (error) {
    console.error('Error verifying email change:', error)
    return NextResponse.json({ error: 'Failed to verify email change' }, { status: 500 })
  }
}
