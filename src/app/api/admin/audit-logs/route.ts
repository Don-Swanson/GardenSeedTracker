import { NextRequest, NextResponse } from 'next/server'
import { getAdminSession } from '@/lib/auth'
import { queryAuditLogs, AuditAction } from '@/lib/audit'

// GET /api/admin/audit-logs - Query admin audit logs
export async function GET(request: NextRequest) {
  try {
    const session = await getAdminSession()
    if (!session?.user?.id) {
      return NextResponse.json(
        { error: 'Admin access required' },
        { status: 403 }
      )
    }

    // Parse query parameters
    const { searchParams } = new URL(request.url)
    const adminId = searchParams.get('adminId') || undefined
    const targetId = searchParams.get('targetId') || undefined
    const targetEmail = searchParams.get('targetEmail') || undefined
    const action = searchParams.get('action') as AuditAction | undefined
    const startDate = searchParams.get('startDate') 
      ? new Date(searchParams.get('startDate')!) 
      : undefined
    const endDate = searchParams.get('endDate') 
      ? new Date(searchParams.get('endDate')!) 
      : undefined
    const limit = searchParams.get('limit') 
      ? parseInt(searchParams.get('limit')!) 
      : 50
    const offset = searchParams.get('offset') 
      ? parseInt(searchParams.get('offset')!) 
      : 0

    // Query audit logs
    const result = await queryAuditLogs({
      adminId,
      targetId,
      targetEmail,
      action,
      startDate,
      endDate,
      limit: Math.min(limit, 100), // Cap at 100
      offset,
    })

    return NextResponse.json(result)
  } catch (error) {
    console.error('Error fetching audit logs:', error)
    return NextResponse.json(
      { error: 'Failed to fetch audit logs' },
      { status: 500 }
    )
  }
}
