import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { verifyCronAuth } from '@/lib/cron-auth'

async function handleExpire(request: Request) {
  const authError = verifyCronAuth(request)
  if (authError) return authError

  try {
    const result = await prisma.swapListing.updateMany({
      where: { status: 'active', expiresAt: { lt: new Date() } },
      data: { status: 'closed' },
    })

    return NextResponse.json(
      { message: 'Expired swap listings closed', closed: result.count },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch (error) {
    console.error('Swap listing expiry cron failed:', error)
    return NextResponse.json({ error: 'Failed to expire swap listings' }, { status: 500 })
  }
}

// Support both POST (Docker scheduler) and GET (Vercel Cron)
export async function POST(request: Request) {
  return handleExpire(request)
}

export async function GET(request: Request) {
  return handleExpire(request)
}
