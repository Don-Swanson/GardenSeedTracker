import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { createAuditLog } from '@/lib/audit'
import { cookies } from 'next/headers'
import { readImpersonationCookiePayload } from '@/lib/impersonation'

// POST /api/admin/impersonate/stop - Stop impersonating a user and revoke server-side record
export async function POST() {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user?.id || session.user.role !== 'admin') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const cookieStore = await cookies()
    const impersonationData = cookieStore.get('impersonation')

    // Always revoke any active impersonation sessions for this admin in DB
    await prisma.impersonationSession.updateMany({
      where: { adminId: session.user.id, revokedAt: null },
      data: { revokedAt: new Date() },
    })

    if (!impersonationData) {
      cookieStore.delete('admin_session')
      return NextResponse.json({ error: 'Not currently impersonating' }, { status: 400 })
    }

    const payload = readImpersonationCookiePayload(impersonationData.value, session.user.id)
    if (!payload) {
      cookieStore.delete('impersonation')
      cookieStore.delete('admin_session')
      return NextResponse.json({ success: true })
    }

    await createAuditLog({
      adminId: session.user.id,
      adminEmail: session.user.email || '',
      action: 'impersonate_end',
      targetType: 'user',
      targetId: payload.userId,
      details: {
        action: 'impersonation_ended',
        impersonationSessionId: payload.sessionId ?? null,
      },
    })

    cookieStore.delete('impersonation')
    cookieStore.delete('admin_session')

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error stopping impersonation:', error)
    return NextResponse.json({ error: 'Failed to stop impersonation' }, { status: 500 })
  }
}
