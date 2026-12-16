import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions, resolveActiveImpersonation } from '@/lib/auth'

// GET /api/admin/impersonate/status - Check current impersonation status
export async function GET() {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user?.id || session.user.role !== 'admin') {
      return NextResponse.json({ impersonating: false })
    }

    const active = await resolveActiveImpersonation(session.user.id)
    if (active) {
      return NextResponse.json({
        impersonating: true,
        user: {
          id: active.targetUser.id,
          name: active.targetUser.name,
          email: active.targetUser.email,
          role: active.targetUser.role,
        },
        adminId: session.user.id,
      })
    }

    return NextResponse.json({ impersonating: false })
  } catch (error) {
    console.error('Error checking impersonation status:', error)
    return NextResponse.json({ error: 'Failed to check status' }, { status: 500 })
  }
}
