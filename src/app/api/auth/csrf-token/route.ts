import { NextResponse } from 'next/server'

// Legacy DB-session CSRF endpoint retired: mutation origin protection is enforced in src/proxy.ts.
export async function GET() {
  return NextResponse.json({ error: 'This endpoint has been retired' }, { status: 410 })
}
