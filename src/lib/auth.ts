import { PrismaAdapter } from '@auth/prisma-adapter'
import { NextAuthOptions, getServerSession } from 'next-auth'
import { Adapter } from 'next-auth/adapters'
import EmailProvider from 'next-auth/providers/email'
import GoogleProvider from 'next-auth/providers/google'
import { createHash } from 'node:crypto'
import { prisma } from './prisma'
import { cookies } from 'next/headers'
import { notifyAdmins } from './admin-notifications'
import { readImpersonationCookiePayload } from './impersonation'
import { checkRateLimit } from './validation'
import { escapeHtml } from './html'

const ABSOLUTE_SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000 // 30 days absolute cap
export const SIGNUP_NONCE_COOKIE = 'gst_signup_nonce'

export function hashToken(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

// Email sending function - configure with your email service
async function sendVerificationRequest({
  identifier: email,
  url,
  provider,
}: {
  identifier: string
  url: string
  provider: { from: string; server: any }
}) {
  const IS_PRODUCTION = process.env.NODE_ENV === 'production'

  // Rate-limit magic-link emails per recipient to prevent SMTP flooding
  const normalizedEmail = email.trim().toLowerCase()
  const rateLimit = checkRateLimit(`magic-link:${normalizedEmail}`, 5, 15 * 60 * 1000)
  if (!rateLimit.allowed) {
    throw new Error('Too many sign-in emails requested. Please try again later.')
  }
  
  // Only log dev magic links in explicit development mode (never in production or CI/test)
  if (process.env.NODE_ENV === 'development') {
    console.log('━'.repeat(60))
    console.log('🔐 MAGIC LINK LOGIN (DEV ONLY)')
    console.log('━'.repeat(60))
    console.log('Click to sign in:', url)
    console.log('━'.repeat(60))
  }
  
  try {
    // Use nodemailer to send the email via SMTP
    const nodemailer = require('nodemailer')
    
    const transport = nodemailer.createTransport(provider.server)
    const safeUrl = escapeHtml(url)
    
    const result = await transport.sendMail({
      to: email,
      from: provider.from,
      subject: 'Sign in to Garden Seed Tracker',
      text: `Sign in to Garden Seed Tracker\n\nClick here to sign in: ${url}\n\nThis link expires in 24 hours. If you didn't request this, you can safely ignore this email.`,
      html: `
        <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
          <h1 style="color: #16a34a;">🌱 Garden Seed Tracker</h1>
          <p>Click the button below to sign in to your account:</p>
          <a href="${safeUrl}" style="display: inline-block; background: #16a34a; color: white; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: bold;">
            Sign In
          </a>
          <p style="margin-top: 24px; color: #666; font-size: 14px;">
            This link expires in 24 hours. If you didn't request this, you can safely ignore this email.
          </p>
          <hr style="margin: 24px 0; border: none; border-top: 1px solid #eee;" />
          <p style="color: #888; font-size: 12px;">
            Garden Seed Tracker is open source! If you find it useful, consider 
            <a href="https://ko-fi.com/donswanson" style="color: #16a34a;">supporting the project</a>.
          </p>
        </div>
      `,
    })
    
    if (!IS_PRODUCTION) {
      console.log('Magic link email sent. Message ID:', result.messageId)
    }
  } catch (error) {
    console.error('Failed to send magic link email:', error instanceof Error ? error.message : 'Unknown error')
    throw error
  }
}

// Session duration constants
const ONE_DAY = 24 * 60 * 60 // 1 day in seconds
const ONE_YEAR = 365 * 24 * 60 * 60 // 1 year in seconds

// Only write lastActiveAt when it's stale by more than this, so we don't
// hit the database on every single request that reads the session.
const LAST_ACTIVE_THROTTLE_MS = 15 * 60 * 1000 // 15 minutes

// Check if we're in production - either by NODE_ENV or by detecting HTTPS in NEXTAUTH_URL
const IS_PRODUCTION = process.env.NODE_ENV === 'production' || 
  process.env.NEXTAUTH_URL?.startsWith('https://')

export const authOptions: NextAuthOptions = {
  adapter: PrismaAdapter(prisma) as Adapter,
  session: {
    strategy: 'jwt', // Use JWT for middleware compatibility
    maxAge: ONE_DAY, // Default: 1 day (can be extended with "remember me")
  },
  // Use secure cookies in production (HTTPS)
  useSecureCookies: IS_PRODUCTION,
  pages: {
    signIn: '/auth/signin',
    verifyRequest: '/auth/verify-request',
    error: '/auth/error',
  },
  providers: [
    // Passwordless email magic link authentication
    EmailProvider({
      server: process.env.EMAIL_SERVER || {
        host: process.env.EMAIL_SERVER_HOST || 'smtp.example.com',
        port: Number(process.env.EMAIL_SERVER_PORT) || 587,
        secure: false, // Use TLS but not SSL
        // Only include auth if credentials are provided
        ...(process.env.EMAIL_SERVER_USER && process.env.EMAIL_SERVER_PASSWORD
          ? {
              auth: {
                user: process.env.EMAIL_SERVER_USER,
                pass: process.env.EMAIL_SERVER_PASSWORD,
              },
            }
          : {}),
      },
      from: process.env.EMAIL_FROM || 'Garden Seed Tracker <noreply@example.com>',
      maxAge: 24 * 60 * 60, // Magic link valid for 24 hours
      sendVerificationRequest,
    }),
    // Google OAuth (optional - requires env vars)
    ...(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
      ? [
          GoogleProvider({
            clientId: process.env.GOOGLE_CLIENT_ID,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET,
          }),
        ]
      : []),
  ],
  callbacks: {
    async jwt({ token, user }) {
      // Recheck account existence, role, and sessionVersion on every server session read.
      // A signed JWT must not retain privileges after logout, email change, demotion, or deletion.
      const id = user?.id || token.id
      const dbUser = id ? await prisma.user.findUnique({
        where: { id },
        select: { id: true, role: true, email: true, name: true, lastActiveAt: true, onboardedAt: true, sessionVersion: true },
      }) : null
      if (!dbUser) throw new Error('Session account no longer exists')

      if (user) {
        token.sessionVersion = dbUser.sessionVersion
        token.issuedAt = Date.now()
      } else {
        if (typeof token.sessionVersion === 'number') {
          if (token.sessionVersion !== dbUser.sessionVersion) {
            throw new Error('Session has been revoked')
          }
        } else if (dbUser.sessionVersion > 0) {
          throw new Error('Session has been revoked')
        } else {
          token.sessionVersion = 0
        }

        if (typeof token.issuedAt === 'number' && Date.now() - token.issuedAt > ABSOLUTE_SESSION_MAX_AGE_MS) {
          throw new Error('Session expired')
        }
      }

      token.id = dbUser.id
      token.role = dbUser.role
      token.email = dbUser.email
      token.name = dbUser.name
      token.onboardedAt = dbUser.onboardedAt ? dbUser.onboardedAt.toISOString() : null

      // Throttled "last active" tracking - cheap enough to run on every
      // session read since it's skipped unless the stored value is stale.
      const isStale = !dbUser.lastActiveAt || Date.now() - dbUser.lastActiveAt.getTime() > LAST_ACTIVE_THROTTLE_MS
      if (isStale) {
        // Awaited (not fire-and-forget): on serverless platforms the function
        // can be frozen/terminated right after the response is sent, so an
        // un-awaited write here would be silently dropped most of the time.
        try {
          await prisma.user.update({
            where: { id: dbUser.id },
            data: { lastActiveAt: new Date() },
          })
        } catch (err) {
          console.error('Failed to update lastActiveAt:', err)
        }
      }

      return token
    },
    async session({ session, token }) {
      // Add token data to session
      if (session.user && token) {
        session.user.id = token.id as string
        session.user.role = token.role as string
        session.user.email = token.email
        session.user.name = token.name
        session.user.onboardedAt = token.onboardedAt ?? null
      }
      return session
    },
    async signIn() {
      return true
    },
  },
  events: {
    async signOut({ token }) {
      if (token?.id && typeof token.id === 'string') {
        try {
          await prisma.user.update({
            where: { id: token.id },
            data: { sessionVersion: { increment: 1 } },
          })
          // Also revoke any active impersonation sessions started by this user
          await prisma.impersonationSession.updateMany({
            where: { adminId: token.id, revokedAt: null },
            data: { revokedAt: new Date() },
          })
        } catch (err) {
          console.error('Failed to increment sessionVersion on signOut:', err)
        }
      }
    },
    async createUser({ user }) {
      // First registered user becomes admin (intentional bootstrap behavior)
      const userCount = await prisma.user.count()
      if (userCount === 1) {
        await prisma.user.update({
          where: { id: user.id },
          data: { role: 'admin' }
        })
      }
      
      // Check if there's pending signup data for this email, bound to the initiating browser
      if (user.email) {
        const signupData = await prisma.signupData.findUnique({
          where: { email: user.email.toLowerCase() }
        })
        
        if (signupData && signupData.expiresAt > new Date()) {
          let nonceMatches = !signupData.nonceHash
          if (signupData.nonceHash) {
            try {
              const cookieStore = await cookies()
              const cookieNonce = cookieStore.get(SIGNUP_NONCE_COOKIE)?.value
              if (cookieNonce && hashToken(cookieNonce) === signupData.nonceHash) {
                nonceMatches = true
              }
            } catch {
              nonceMatches = false
            }
          }

          if (nonceMatches) {
            // Apply the signup data to the new user. Since they already went
            // through the guided /auth/signup form in this browser, mark onboarding complete.
            await prisma.user.update({
              where: { id: user.id },
              data: {
                name: signupData.name,
                username: signupData.username,
                onboardedAt: new Date(),
              }
            })
            await prisma.signupData.delete({
              where: { email: user.email.toLowerCase() }
            })
          }
        }
      }
      
      // Create default user settings when a new user signs up
      await prisma.userSettings.create({
        data: {
          userId: user.id,
          hardinessZone: '7a', // Default zone
        },
      })

      // Notify admins of new user signup
      notifyAdmins('newUserSignup', {
        userEmail: user.email || undefined,
        userName: user.name || undefined,
      }).catch(err => console.error('Failed to notify admins of new user:', err))
    },
  },
}

/**
 * Resolve an active, non-revoked impersonation session for the given admin, if any.
 */
export async function resolveActiveImpersonation(adminId: string): Promise<{
  sessionId?: string
  targetUser: {
    id: string
    email: string
    name: string | null
    role: string
    onboardedAt: Date | null
  }
} | null> {
  try {
    const cookieStore = await cookies()
    const impersonationCookie = cookieStore.get('impersonation')
    if (!impersonationCookie) return null

    const payload = readImpersonationCookiePayload(impersonationCookie.value, adminId)
    if (!payload) return null

    // If the cookie carries a server-side sessionId, verify it has not been revoked
    if (payload.sessionId) {
      const dbImp = await prisma.impersonationSession.findFirst({
        where: {
          id: payload.sessionId,
          adminId,
          targetUserId: payload.userId,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        select: { id: true },
      })
      if (!dbImp) return null
    }

    const impersonatedUser = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        onboardedAt: true,
      },
    })

    if (!impersonatedUser || impersonatedUser.role === 'admin') {
      return null
    }

    return { sessionId: payload.sessionId, targetUser: impersonatedUser }
  } catch (error) {
    console.error('Error checking impersonation:', error)
    return null
  }
}

export async function getAuthSession() {
  const session = await getServerSession(authOptions)
  
  if (!session?.user?.id) {
    return session
  }
  
  // Check if admin is impersonating another user
  if (session?.user?.role === 'admin') {
    const active = await resolveActiveImpersonation(session.user.id)
    if (active) {
      const { targetUser } = active
      return {
        ...session,
        user: {
          ...session.user,
          id: targetUser.id,
          email: targetUser.email,
          name: targetUser.name,
          role: targetUser.role,
          onboardedAt: targetUser.onboardedAt ? targetUser.onboardedAt.toISOString() : null,
          isImpersonating: true,
          originalAdminId: session.user.id,
        }
      }
    }
  }
  
  return session
}

/**
 * Require a real admin session that is NOT currently impersonating another user.
 * Use this on all admin API routes except impersonation status/stop.
 */
export async function getAdminSession() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id || session.user.role !== 'admin') {
    return null
  }
  const active = await resolveActiveImpersonation(session.user.id)
  if (active) {
    return null
  }
  return session
}

export async function getCurrentUser() {
  const session = await getAuthSession()
  
  if (!session?.user?.id) {
    return null
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    include: { settings: true },
  })

  return user
}

export async function requireAuth() {
  const user = await getCurrentUser()
  
  if (!user) {
    throw new Error('Unauthorized')
  }
  
  return user
}

export async function requireAdmin() {
  const user = await requireAuth()
  
  if (user.role !== 'admin') {
    throw new Error('Admin access required')
  }
  
  return user
}

export async function isAdmin() {
  const session = await getAuthSession()
  return session?.user?.role === 'admin'
}
