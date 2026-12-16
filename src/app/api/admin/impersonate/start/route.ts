import { NextRequest, NextResponse } from 'next/server'
import { getAdminSession } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { createAuditLog } from '@/lib/audit'
import { cookies } from 'next/headers'
import { createImpersonationCookie } from '@/lib/impersonation'

const IS_PRODUCTION = process.env.NODE_ENV === 'production' ||
  process.env.NEXTAUTH_URL?.startsWith('https://')

// POST /api/admin/impersonate/start - Start impersonating a user
export async function POST(req: NextRequest) {
  try {
    const session = await getAdminSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const body = await req.json()
    const { userId } = body

    if (typeof userId !== 'string' || !userId) {
      return NextResponse.json({ error: 'User ID is required' }, { status: 400 })
    }

    const targetUser = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
      },
    })

    if (!targetUser) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    if (targetUser.role === 'admin') {
      return NextResponse.json({ error: 'Cannot impersonate admin users' }, { status: 400 })
    }

    const expiresAt = new Date(Date.now() + 60 * 60 * 1000)

    // Revoke any prior active impersonation sessions for this admin and create a revocable record
    const impSession = await prisma.$transaction(async tx => {
      await tx.impersonationSession.updateMany({
        where: { adminId: session.user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      })
      return tx.impersonationSession.create({
        data: {
          adminId: session.user.id,
          targetUserId: targetUser.id,
          expiresAt,
        },
      })
    })

    const token = createImpersonationCookie(session.user.id, targetUser.id, undefined, impSession.id)

    const cookieStore = await cookies()

    cookieStore.set('admin_session', JSON.stringify({
      adminId: session.user.id,
      adminEmail: session.user.email,
    }), {
      httpOnly: true,
      secure: IS_PRODUCTION,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60,
    })

    cookieStore.set('impersonation', token, {
      httpOnly: true,
      secure: IS_PRODUCTION,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60,
    })

    await createAuditLog({
      adminId: session.user.id,
      adminEmail: session.user.email || '',
      action: 'impersonate_start',
      targetType: 'user',
      targetId: userId,
      targetEmail: targetUser.email,
      details: {
        action: 'impersonation_started',
        impersonationSessionId: impSession.id,
      },
    })

    // Never return the signed cookie token in JSON
    return NextResponse.json({
      success: true,
      user: targetUser,
    })
  } catch (error) {
    console.error('Error starting impersonation:', error)
    return NextResponse.json({ error: 'Failed to start impersonation' }, { status: 500 })
  }
}
