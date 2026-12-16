import { NextRequest, NextResponse } from 'next/server'
import { getAuthSession, hashToken } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import crypto from 'node:crypto'
import { sanitizeEmail, checkRateLimit } from '@/lib/validation'
import { escapeHtml } from '@/lib/html'

function createMailTransport() {
  const nodemailer = require('nodemailer')
  return nodemailer.createTransport({
    host: process.env.EMAIL_SERVER_HOST || 'smtp.example.com',
    port: Number(process.env.EMAIL_SERVER_PORT) || 587,
    secure: process.env.EMAIL_SERVER_PORT === '465',
    ...(process.env.EMAIL_SERVER_USER && process.env.EMAIL_SERVER_PASSWORD
      ? {
          auth: {
            user: process.env.EMAIL_SERVER_USER,
            pass: process.env.EMAIL_SERVER_PASSWORD,
          },
        }
      : {}),
  })
}

// POST /api/auth/change-email - Request email change (sends verification to new email + alert to old email)
export async function POST(req: NextRequest) {
  try {
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (session.user.isImpersonating) {
      return NextResponse.json({ error: 'Email changes are not allowed while impersonating a user' }, { status: 403 })
    }

    const rateLimit = checkRateLimit(`change-email:${session.user.id}`, 3, 60 * 60 * 1000)
    if (!rateLimit.allowed) {
      return NextResponse.json({ error: 'Too many email change requests. Please try again later.' }, { status: 429 })
    }

    const { newEmail } = await req.json()

    if (typeof newEmail !== 'string' || !newEmail.trim()) {
      return NextResponse.json({ error: 'New email is required' }, { status: 400 })
    }

    const normalizedEmail = sanitizeEmail(newEmail)
    if (!normalizedEmail) {
      return NextResponse.json({ error: 'Invalid email format' }, { status: 400 })
    }

    const currentUser = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { email: true },
    })

    if (!currentUser) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    if (currentUser.email.toLowerCase() === normalizedEmail) {
      return NextResponse.json({ error: 'This is already your email address' }, { status: 400 })
    }

    const existingUser = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    })

    if (existingUser) {
      return NextResponse.json({ error: 'This email is already in use by another account' }, { status: 400 })
    }

    // Generate raw token for email link; store only SHA-256 digest in DB
    const token = crypto.randomBytes(32).toString('hex')
    const tokenHash = hashToken(token)
    const expires = new Date(Date.now() + 24 * 60 * 60 * 1000) // 24 hours

    await prisma.user.update({
      where: { id: session.user.id },
      data: {
        pendingEmail: normalizedEmail,
        emailChangeToken: tokenHash,
        emailChangeExpires: expires,
      },
    })

    const baseUrl = process.env.NEXTAUTH_URL || 'http://localhost:3000'
    const verifyUrl = `${baseUrl}/auth/verify-email-change?token=${encodeURIComponent(token)}`
    const safeVerifyUrl = escapeHtml(verifyUrl)
    const settingsUrl = escapeHtml(`${baseUrl}/settings`)
    const from = process.env.EMAIL_FROM || 'Garden Seed Tracker <noreply@example.com>'

    try {
      const transport = createMailTransport()

      await transport.sendMail({
        to: normalizedEmail,
        from,
        subject: 'Verify Your New Email - Garden Seed Tracker',
        text: `Verify Your New Email\n\nYou requested to change your email address for your Garden Seed Tracker account.\n\nOpen this link to confirm: ${verifyUrl}\n\nThis link expires in 24 hours. If you didn't request this, you can safely ignore this email.`,
        html: `
          <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
            <h1 style="color: #16a34a;">🌱 Garden Seed Tracker</h1>
            <h2>Verify Your New Email</h2>
            <p>You requested to change your email address for your Garden Seed Tracker account.</p>
            <p>Click the button below to confirm your new email address:</p>
            <a href="${safeVerifyUrl}" style="display: inline-block; background: #16a34a; color: white; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: bold;">
              Verify Email
            </a>
            <p style="margin-top: 24px; color: #666; font-size: 14px;">
              This link expires in 24 hours. If you didn't request this change, you can safely ignore this email.
            </p>
          </div>
        `,
      })

      // Notify the current (old) email address so the owner is alerted and can cancel
      await transport.sendMail({
        to: currentUser.email,
        from,
        subject: 'Security Notice: Email Change Requested - Garden Seed Tracker',
        text: `A request was made to change the email address on your Garden Seed Tracker account.\n\nIf you did not make this request, sign in immediately and cancel the pending change in Settings: ${baseUrl}/settings`,
        html: `
          <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
            <h1 style="color: #16a34a;">🌱 Garden Seed Tracker</h1>
            <h2>Security Notice: Email Change Requested</h2>
            <p>A request was made to change the email address on your account.</p>
            <p>If you did <strong>not</strong> make this request, please visit your <a href="${settingsUrl}" style="color: #16a34a;">Settings</a> immediately to cancel the pending change.</p>
          </div>
        `,
      }).catch((err: unknown) => console.error('Failed to send old-email security notice:', err instanceof Error ? err.message : 'Unknown error'))
    } catch (emailError) {
      console.error('Failed to send email change verification:', emailError instanceof Error ? emailError.message : 'Unknown error')
      if (process.env.NODE_ENV === 'development') {
        console.log('EMAIL CHANGE VERIFICATION (DEV ONLY):', verifyUrl)
      }
    }

    return NextResponse.json({
      success: true,
      message: 'Verification email sent to your new email address. Please check your inbox.',
    })
  } catch (error) {
    console.error('Error requesting email change:', error)
    return NextResponse.json({ error: 'Failed to request email change' }, { status: 500 })
  }
}

// DELETE /api/auth/change-email - Cancel pending email change
export async function DELETE() {
  try {
    const session = await getAuthSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (session.user.isImpersonating) {
      return NextResponse.json({ error: 'Email changes are not allowed while impersonating a user' }, { status: 403 })
    }

    await prisma.user.update({
      where: { id: session.user.id },
      data: {
        pendingEmail: null,
        emailChangeToken: null,
        emailChangeExpires: null,
      },
    })

    return NextResponse.json({
      success: true,
      message: 'Email change cancelled.',
    })
  } catch (error) {
    console.error('Error cancelling email change:', error)
    return NextResponse.json({ error: 'Failed to cancel email change' }, { status: 500 })
  }
}
