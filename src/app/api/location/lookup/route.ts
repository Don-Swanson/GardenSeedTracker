import { NextRequest, NextResponse } from 'next/server'
import { getAuthSession } from '@/lib/auth'
import {
  combineLocationLookup,
  isValidUsZip,
  type PhzmapiResponse,
  type ZippopotamResponse,
} from '@/lib/location'
import { checkRateLimit } from '@/lib/validation'

interface CachedResult {
  data: ReturnType<typeof combineLocationLookup> | null
  timestamp: number
}

const cache = new Map<string, CachedResult>()
const inflight = new Map<string, Promise<ReturnType<typeof combineLocationLookup> | null>>()
const CACHE_DURATION = 6 * 60 * 60 * 1000
const NEGATIVE_CACHE_DURATION = 5 * 60 * 1000
const MAX_CACHE_ENTRIES = 2000

function setCache(zip: string, data: ReturnType<typeof combineLocationLookup> | null) {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value
    if (oldestKey !== undefined) cache.delete(oldestKey)
  }
  cache.set(zip, { data, timestamp: Date.now() })
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
      cache: 'no-store',
    })
    if (!res.ok) return null
    return (await res.json()) as T
  } catch (error) {
    console.error('Location lookup upstream request failed:', error instanceof Error ? error.message : 'Unknown error')
    return null
  }
}

export async function GET(req: NextRequest) {
  const session = await getAuthSession()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const rateLimit = checkRateLimit(`location-lookup:${session.user.id}`, 20, 15 * 60 * 1000)
  if (!rateLimit.allowed) {
    return NextResponse.json({ error: 'Too many location lookups. Please try again later.' }, { status: 429 })
  }

  const { searchParams } = new URL(req.url)
  const zip = (searchParams.get('zip') || '').trim()

  if (!isValidUsZip(zip)) {
    return NextResponse.json({ error: 'Please enter a valid 5-digit US ZIP code' }, { status: 400 })
  }

  const cached = cache.get(zip)
  if (cached) {
    const ttl = cached.data ? CACHE_DURATION : NEGATIVE_CACHE_DURATION
    if (Date.now() - cached.timestamp < ttl) {
      if (!cached.data) {
        return NextResponse.json({ error: 'Could not find location for this ZIP code' }, { status: 404 })
      }
      return NextResponse.json(cached.data)
    }
  }

  let pending = inflight.get(zip)
  if (!pending) {
    pending = (async () => {
      const [zippopotam, phzmapi] = await Promise.all([
        fetchJson<ZippopotamResponse>(`https://api.zippopotam.us/us/${zip}`),
        fetchJson<PhzmapiResponse>(`https://phzmapi.org/${zip}.json`),
      ])
      const combined = combineLocationLookup(zip, zippopotam, phzmapi)
      const valid = combined.latitude !== null && combined.longitude !== null ? combined : null
      setCache(zip, valid)
      return valid
    })().finally(() => {
      inflight.delete(zip)
    })
    inflight.set(zip, pending)
  }

  const result = await pending
  if (!result) {
    return NextResponse.json({ error: 'Could not find location for this ZIP code' }, { status: 404 })
  }

  return NextResponse.json(result)
}
