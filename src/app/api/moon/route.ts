import { NextResponse } from 'next/server'

// Moon phase API endpoint
// Uses ipgeolocation.io for accurate astronomical data
// Falls back to local calculation if API unavailable

interface MoonApiResponse {
  moon_phase: string
  moon_illumination: string
  source: 'ipgeolocation' | 'calculated'
  date: string
}

// Bounded cache (max 400 dates) for 6 hours to prevent OOM DoS
const cache = new Map<string, { data: MoonApiResponse; timestamp: number }>()
const CACHE_DURATION = 6 * 60 * 60 * 1000
const MAX_CACHE_ENTRIES = 400
const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/

function parseStrictDate(raw: string | null): string | null {
  const value = (raw || new Date().toISOString().split('T')[0]).trim()
  const match = ISO_DATE_REGEX.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null
  }
  const d = new Date(Date.UTC(year, month - 1, day))
  if (d.getUTCFullYear() !== year || d.getUTCMonth() + 1 !== month || d.getUTCDate() !== day) {
    return null
  }
  return value
}

function setBoundedCache(key: string, data: MoonApiResponse) {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value
    if (oldestKey !== undefined) cache.delete(oldestKey)
  }
  cache.set(key, { data, timestamp: Date.now() })
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const dateParam = parseStrictDate(searchParams.get('date'))

  if (!dateParam) {
    return NextResponse.json({ error: 'Invalid date format. Expected YYYY-MM-DD (1900-2100).' }, { status: 400 })
  }

  const cached = cache.get(dateParam)
  if (cached && Date.now() - cached.timestamp < CACHE_DURATION) {
    return NextResponse.json(cached.data, {
      headers: {
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=7200',
      },
    })
  }

  const IPGEO_API_KEY = process.env.IPGEO_API_KEY

  if (IPGEO_API_KEY) {
    try {
      const upstream = new URL('https://api.ipgeolocation.io/v2/astronomy')
      upstream.searchParams.set('apiKey', IPGEO_API_KEY)
      upstream.searchParams.set('lat', '40.7128')
      upstream.searchParams.set('long', '-74.0060')
      upstream.searchParams.set('date', dateParam)

      const response = await fetch(upstream.toString(), {
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
        cache: 'no-store',
      })

      if (response.ok) {
        const data = await response.json()
        const astronomy = data.astronomy || data
        const rawIllumination = astronomy.moon_illumination_percentage
        const illumination = typeof rawIllumination === 'string'
          ? Math.abs(parseFloat(rawIllumination))
          : typeof rawIllumination === 'number'
            ? Math.abs(rawIllumination)
            : 0

        const result: MoonApiResponse = {
          moon_phase: typeof astronomy.moon_phase === 'string' ? astronomy.moon_phase : 'Unknown',
          moon_illumination: String(Number.isFinite(illumination) ? Math.round(illumination) : 0),
          source: 'ipgeolocation',
          date: dateParam,
        }

        setBoundedCache(dateParam, result)

        return NextResponse.json(result, {
          headers: {
            'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=7200',
          },
        })
      }
    } catch {
      // Do not log raw error object/URL which could contain IPGEO_API_KEY
      console.error('ipgeolocation.io API request failed; falling back to local calculation')
    }
  }

  const calculatedData = calculateMoonPhase(new Date(`${dateParam}T00:00:00Z`))

  const result: MoonApiResponse = {
    moon_phase: calculatedData.phase,
    moon_illumination: String(calculatedData.illumination),
    source: 'calculated',
    date: dateParam,
  }

  setBoundedCache(dateParam, result)

  return NextResponse.json(result, {
    headers: {
      'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=7200',
    },
  })
}

function calculateMoonPhase(date: Date): { phase: string; illumination: number } {
  const KNOWN_NEW_MOON = new Date(Date.UTC(2000, 0, 6, 18, 14, 0))
  const SYNODIC_MONTH = 29.53058867

  const daysSinceNewMoon = (date.getTime() - KNOWN_NEW_MOON.getTime()) / (1000 * 60 * 60 * 24)
  const lunarCycles = daysSinceNewMoon / SYNODIC_MONTH
  const cyclePosition = lunarCycles - Math.floor(lunarCycles)
  const illumination = Math.round((1 - Math.cos(cyclePosition * 2 * Math.PI)) / 2 * 100)

  let phase: string
  if (cyclePosition < 0.0625) phase = 'New Moon'
  else if (cyclePosition < 0.1875) phase = 'Waxing Crescent'
  else if (cyclePosition < 0.3125) phase = 'First Quarter'
  else if (cyclePosition < 0.4375) phase = 'Waxing Gibbous'
  else if (cyclePosition < 0.5625) phase = 'Full Moon'
  else if (cyclePosition < 0.6875) phase = 'Waning Gibbous'
  else if (cyclePosition < 0.8125) phase = 'Last Quarter'
  else if (cyclePosition < 0.9375) phase = 'Waning Crescent'
  else phase = 'New Moon'

  return { phase, illumination }
}
