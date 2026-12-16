import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { PrismaClient } from '@prisma/client'
import type { JWT } from 'next-auth/jwt'

const directory = mkdtempSync(join(tmpdir(), 'gst-security-test-'))
const url = `file:${directory}/garden.db`
let prisma: PrismaClient
let auth: typeof import('../../src/lib/auth')

before(async () => {
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/database/initialize.ts'], { env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' })
  prisma = new PrismaClient({ datasources: { db: { url } } })
  ;(globalThis as unknown as { prisma: PrismaClient }).prisma = prisma
  auth = await import('../../src/lib/auth')
})
after(async () => { await prisma?.$disconnect(); rmSync(directory, { recursive: true, force: true }) })

test('existing login tokens lose admin privileges immediately after demotion', async () => {
  const user = await prisma.user.create({ data: { email: 'admin@example.test', role: 'admin' } })
  const jwt = auth.authOptions.callbacks!.jwt!
  const refresh = (token: JWT) => jwt({ token } as Parameters<typeof jwt>[0])
  const token = { id: user.id, role: 'admin' } as JWT
  assert.equal((await refresh(token)).role, 'admin')
  await prisma.user.update({ where: { id: user.id }, data: { role: 'user' } })
  assert.equal((await refresh(token)).role, 'user')
  await prisma.user.delete({ where: { id: user.id } })
  await assert.rejects(async () => refresh(token), /Session account no longer exists/)
})

test('record routes enforce ownership and reject another gardener’s location', async t => {
  const owner = await prisma.user.create({ data: { email: 'owner@example.test' } })
  const other = await prisma.user.create({ data: { email: 'other@example.test' } })
  const seed = await prisma.seed.create({ data: { userId: owner.id } })
  const foreignSeed = await prisma.seed.create({ data: { userId: other.id } })
  const ownLocation = await prisma.gardenLocation.create({ data: { userId: owner.id, name: 'Own garden' } })
  const foreignLocation = await prisma.gardenLocation.create({ data: { userId: other.id, name: 'Private garden' } })
  const nextAuth = require('next-auth/next')
  t.mock.method(nextAuth, 'getServerSession', async () => ({ user: { id: owner.id, role: 'user', email: owner.email }, expires: '' }))
  const seedRoute = await import('../../src/app/api/seeds/[id]/route')
  const seeds = { params: Promise.resolve({ id: foreignSeed.id }) }
  assert.equal((await seedRoute.GET(new Request('http://localhost/api/seeds/test'), seeds)).status, 404)
  assert.equal((await seedRoute.DELETE(new Request('http://localhost/api/seeds/test', { method: 'DELETE' }), seeds)).status, 404)
  assert.ok(await prisma.seed.findUnique({ where: { id: foreignSeed.id } }))

  const plantings = await import('../../src/app/api/plantings/route')
  const request = (locationId: string) => new Request('http://localhost/api/plantings', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ seedId: seed.id, locationId, locationName: 'Garden', plantingDate: '2026-09-20' }),
  })
  assert.equal((await plantings.POST(request(foreignLocation.id))).status, 404)
  assert.equal(await prisma.planting.count(), 0)
  const created = await plantings.POST(request(ownLocation.id))
  assert.equal(created.status, 201)
  const planting = await created.json()
  const plantingRoute = await import('../../src/app/api/plantings/[id]/route')
  assert.equal((await plantingRoute.PUT(request(foreignLocation.id), { params: Promise.resolve({ id: planting.id }) })).status, 404)
  assert.equal((await prisma.planting.findUniqueOrThrow({ where: { id: planting.id } })).locationId, ownLocation.id)

  const wishlist = await prisma.wishlistItem.create({ data: { userId: owner.id, customPlantName: 'Tomato', sourceUrl: 'https://example.test/' } })
  const wishlistRoute = await import('../../src/app/api/wishlist/[id]/route')
  const update = await wishlistRoute.PUT(new Request('http://localhost/api/wishlist/test', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sourceUrl: 'javascript:alert(1)' }),
  }), { params: Promise.resolve({ id: wishlist.id }) })
  assert.equal(update.status, 200)
  assert.equal((await update.json()).sourceUrl, null)

  // Seed updates also sanitize imageUrl against javascript: schemes
  const seedUpdate = await seedRoute.PUT(new Request('http://localhost/api/seeds/test', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ imageUrl: 'javascript:alert(1)' }),
  }), { params: Promise.resolve({ id: seed.id }) })
  assert.equal(seedUpdate.status, 200)
  assert.equal((await seedUpdate.json()).imageUrl, null)
})

test('copied JWTs are revoked immediately when sessionVersion increments', async () => {
  const user = await prisma.user.create({ data: { email: 'revoke@example.test', role: 'user' } })
  const jwt = auth.authOptions.callbacks!.jwt!
  const token = await jwt({ token: { id: user.id, role: 'user' } as JWT, user: { id: user.id, role: 'user' } } as Parameters<typeof jwt>[0])
  assert.equal(token.sessionVersion, 0)

  // Simulate signOut / email change / demotion incrementing sessionVersion
  await prisma.user.update({ where: { id: user.id }, data: { sessionVersion: { increment: 1 } } })
  await assert.rejects(
    async () => jwt({ token } as Parameters<typeof jwt>[0]),
    /Session has been revoked/
  )
})

test('email change verification is read-only on GET and atomically consumes hashed tokens on POST', async () => {
  const rawToken = 'test-raw-email-change-token-123456'
  const user = await prisma.user.create({
    data: {
      email: 'old@example.test',
      pendingEmail: 'new@example.test',
      emailChangeToken: auth.hashToken(rawToken),
      emailChangeExpires: new Date(Date.now() + 60_000),
    },
  })
  await prisma.verificationToken.create({
    data: { identifier: 'old@example.test', token: 'old-magic-link', expires: new Date(Date.now() + 60_000) },
  })

  const { NextRequest } = await import('next/server')
  const verifyRoute = await import('../../src/app/api/auth/verify-email-change/route')

  // GET must not mutate email
  const getRes = await verifyRoute.GET(new NextRequest(`https://garden.example/api/auth/verify-email-change?token=${rawToken}`))
  assert.equal(getRes.status, 307)
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email, 'old@example.test')

  // POST atomically updates email, increments sessionVersion, and purges old magic links
  const postRes = await verifyRoute.POST(new NextRequest('https://garden.example/api/auth/verify-email-change', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: rawToken }),
  }))
  assert.equal(postRes.status, 200)
  const updated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } })
  assert.equal(updated.email, 'new@example.test')
  assert.equal(updated.emailChangeToken, null)
  assert.equal(updated.sessionVersion, 1)
  assert.equal(await prisma.verificationToken.count({ where: { identifier: 'old@example.test' } }), 0)

  // Replay fails
  const replay = await verifyRoute.POST(new NextRequest('https://garden.example/api/auth/verify-email-change', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: rawToken }),
  }))
  assert.equal(replay.status, 400)
})

test('swap listings strip private metadata, enforce blocks on detail, and protect moderation state', async t => {
  const poster = await prisma.user.create({
    data: { email: 'poster@example.test', name: 'Secret Real Name', username: 'poster_handle', lastActiveAt: new Date() },
  })
  const viewer = await prisma.user.create({
    data: { email: 'viewer@example.test', name: 'Viewer Name', username: 'viewer_handle' },
  })
  const seed = await prisma.seed.create({ data: { userId: poster.id, customPlantName: 'Basil', quantity: 20 } })
  const listing = await prisma.swapListing.create({
    data: {
      userId: poster.id,
      type: 'offer',
      seedId: seed.id,
      customPlantName: 'Basil',
      latitude: 30.52,
      longitude: -86.49,
      status: 'active',
    },
  })

  const { NextRequest } = await import('next/server')
  const nextAuth = require('next-auth/next')
  let activeUser = viewer
  t.mock.method(nextAuth, 'getServerSession', async () => ({ user: { id: activeUser.id, role: 'user', email: activeUser.email }, expires: '' }))

  const detailRoute = await import('../../src/app/api/swap/listings/[id]/route')
  const detailRes = await detailRoute.GET(new NextRequest(`https://garden.example/api/swap/listings/${listing.id}`), { params: Promise.resolve({ id: listing.id }) })
  assert.equal(detailRes.status, 200)
  const detailJson = await detailRes.json()
  assert.equal(detailJson.latitude, undefined)
  assert.equal(detailJson.longitude, undefined)
  assert.equal(detailJson.seedId, undefined)
  assert.equal(detailJson.user.name, undefined)
  assert.equal(detailJson.user.lastActiveAt, undefined)
  assert.equal(detailJson.user.username, 'poster_handle')

  // Mutual block hides direct listing detail
  await prisma.userBlock.create({ data: { blockerId: poster.id, blockedId: viewer.id } })
  const blockedRes = await detailRoute.GET(new NextRequest(`https://garden.example/api/swap/listings/${listing.id}`), { params: Promise.resolve({ id: listing.id }) })
  assert.equal(blockedRes.status, 404)

  // Moderator hides listing -> owner cannot reactivate or delete it
  await prisma.swapListing.update({ where: { id: listing.id }, data: { status: 'hidden' } })
  activeUser = poster
  const unhideAttempt = await detailRoute.PATCH(new NextRequest(`https://garden.example/api/swap/listings/${listing.id}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'active' }),
  }), { params: Promise.resolve({ id: listing.id }) })
  assert.equal(unhideAttempt.status, 403)
  assert.equal((await prisma.swapListing.findUniqueOrThrow({ where: { id: listing.id } })).status, 'hidden')

  const deleteHiddenAttempt = await detailRoute.DELETE(new NextRequest(`https://garden.example/api/swap/listings/${listing.id}`, { method: 'DELETE' }), { params: Promise.resolve({ id: listing.id }) })
  assert.equal(deleteHiddenAttempt.status, 403)

  // Active listing with report -> owner DELETE soft-deletes and preserves report
  const activeListing = await prisma.swapListing.create({ data: { userId: poster.id, type: 'offer', customPlantName: 'Mint', status: 'active' } })
  const report = await prisma.swapReport.create({ data: { reporterId: viewer.id, listingId: activeListing.id, reportedUserId: poster.id, reason: 'spam' } })
  const softDel = await detailRoute.DELETE(new NextRequest(`https://garden.example/api/swap/listings/${activeListing.id}`, { method: 'DELETE' }), { params: Promise.resolve({ id: activeListing.id }) })
  assert.equal(softDel.status, 200)
  assert.equal((await prisma.swapListing.findUniqueOrThrow({ where: { id: activeListing.id } })).status, 'deleted')
  assert.ok(await prisma.swapReport.findUnique({ where: { id: report.id } }))
})
