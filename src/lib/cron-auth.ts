import { createHash, timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'

/**
 * Constant-time Bearer token check for cron endpoints.
 * Fails closed when CRON_SECRET is unset.
 */
export function verifyCronAuth(request: Request): NextResponse | null {
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret) {
    console.error('SECURITY ERROR: CRON_SECRET environment variable is not set')
    return NextResponse.json({ error: 'Server configuration error' }, { status: 500 })
  }

  const authHeader = request.headers.get('authorization') || ''
  const expected = `Bearer ${cronSecret}`
  // Hash both sides to fixed length so timingSafeEqual never leaks secret length
  const a = createHash('sha256').update(authHeader).digest()
  const b = createHash('sha256').update(expected).digest()

  if (!timingSafeEqual(a, b)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  return null
}
