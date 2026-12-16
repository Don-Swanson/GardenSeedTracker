import { NextResponse } from 'next/server'

// Legacy DB-session extension endpoint retired under JWT session strategy.
export async function POST() {
  return NextResponse.json({ error: 'This endpoint has been retired' }, { status: 410 })
}
