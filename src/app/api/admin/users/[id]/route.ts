import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { getAdminSession } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { AuditAction } from '@/lib/audit'
import { checkUsernameAvailability } from '@/lib/username'
import { sanitizeEmail, MAX_LENGTHS } from '@/lib/validation'

// GET /api/admin/users/[id] - Get single user details
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getAdminSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const { id } = await params
    const user = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        createdAt: true,
        username: true,
        _count: {
          select: {
            seeds: true,
            plantings: true,
            wishlistItems: true,
          },
        },
      },
    })

    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    return NextResponse.json({ user })
  } catch (error) {
    console.error('Error fetching user:', error)
    return NextResponse.json({ error: 'Failed to fetch user' }, { status: 500 })
  }
}

// PATCH /api/admin/users/[id] - Update user
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getAdminSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const { id } = await params
    const body = await req.json()
    const { action, ...data } = body

    const user = await prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, role: true, name: true, username: true },
    })

    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    let updateData: Prisma.UserUpdateInput = {}
    let actionType: AuditAction = 'update_user_role'
    let auditDetails: Record<string, unknown> = { action }
    let demotingAdmin = false
    let emailChangedFrom: string | null = null
    let emailChangedTo: string | null = null

    switch (action) {
      case 'makeAdmin':
        updateData = { role: 'admin' }
        auditDetails.role = 'admin'
        break
      case 'removeAdmin':
        if (user.id === session.user.id) {
          return NextResponse.json({ error: 'Cannot remove your own admin role' }, { status: 400 })
        }
        demotingAdmin = true
        updateData = { role: 'user', sessionVersion: { increment: 1 } }
        auditDetails.role = 'user'
        break
      case 'updateDetails': {
        const rawName = typeof data.name === 'string' ? data.name.trim() : ''
        if (rawName.length > MAX_LENGTHS.name) {
          return NextResponse.json({ error: 'Name is too long' }, { status: 400 })
        }
        const name = rawName || null

        let normalizedUsername: string | null = null
        if (data.username) {
          const result = await checkUsernameAvailability(prisma, data.username, { excludeUserId: id })
          if (!result.available) {
            return NextResponse.json({ error: result.error }, { status: 400 })
          }
          normalizedUsername = result.normalized
        }

        const email = sanitizeEmail(data.email)
        if (!email) {
          return NextResponse.json({ error: 'A valid email is required' }, { status: 400 })
        }
        if (email !== user.email) {
          const existingEmail = await prisma.user.findFirst({ where: { email, NOT: { id } }, select: { id: true } })
          if (existingEmail) {
            return NextResponse.json({ error: 'Another account already uses this email' }, { status: 400 })
          }
          emailChangedFrom = user.email
          emailChangedTo = email
        }

        updateData = {
          name,
          username: normalizedUsername,
          email,
          ...(emailChangedFrom
            ? {
                pendingEmail: null,
                emailChangeToken: null,
                emailChangeExpires: null,
                sessionVersion: { increment: 1 },
              }
            : {}),
        }
        actionType = 'update_user_details'
        auditDetails = {
          action,
          previousName: user.name,
          previousUsername: user.username,
          previousEmail: user.email,
          name,
          username: normalizedUsername,
          email,
        }
        break
      }
      default:
        return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
    }

    try {
      const txResult = await prisma.$transaction(async tx => {
        if (demotingAdmin) {
          // Enforce last-admin invariant atomically inside the transaction
          const adminCount = await tx.user.count({ where: { role: 'admin' } })
          if (adminCount <= 1) {
            return { error: 'Cannot remove the last remaining admin', status: 400 as const }
          }
          // Remove admin notification subscriptions and revoke any active impersonation sessions
          await tx.adminNotificationSettings.deleteMany({
            where: { OR: [{ userId: id }, { adminEmail: user.email }] },
          })
          await tx.impersonationSession.updateMany({
            where: { adminId: id, revokedAt: null },
            data: { revokedAt: new Date() },
          })
        }

        const responseUser = await tx.user.update({
          where: { id },
          data: updateData,
          select: { id: true, name: true, username: true, email: true },
        })

        if (emailChangedFrom && emailChangedTo) {
          await tx.verificationToken.deleteMany({
            where: { identifier: { in: [emailChangedFrom, emailChangedTo] } },
          })
          await tx.adminNotificationSettings.updateMany({
            where: { userId: id },
            data: { adminEmail: emailChangedTo },
          })
        }

        await tx.adminAuditLog.create({
          data: {
            adminId: session.user.id,
            adminEmail: session.user.email || '',
            action: actionType,
            targetType: 'user',
            targetId: id,
            targetEmail: responseUser.email,
            details: JSON.stringify(auditDetails),
          },
        })

        return { user: responseUser }
      })

      if ('error' in txResult) {
        return NextResponse.json({ error: txResult.error }, { status: txResult.status })
      }

      return NextResponse.json({ success: true, user: txResult.user })
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return NextResponse.json({ error: 'That username or email is already in use' }, { status: 409 })
      }
      throw error
    }
  } catch (error) {
    console.error('Error updating user:', error)
    return NextResponse.json({ error: 'Failed to update user' }, { status: 500 })
  }
}

// DELETE /api/admin/users/[id] - Delete user data atomically with audit log
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getAdminSession()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const { id } = await params
    if (id === session.user.id) {
      return NextResponse.json({ error: 'Cannot delete your own account from admin' }, { status: 400 })
    }

    const txResult = await prisma.$transaction(async tx => {
      const user = await tx.user.findUnique({
        where: { id },
        select: { id: true, email: true, role: true },
      })
      if (!user) return { error: 'User not found', status: 404 as const }
      if (user.role === 'admin') {
        return { error: 'Cannot delete another admin account', status: 400 as const }
      }

      await tx.planting.deleteMany({ where: { userId: id } })
      await tx.seed.deleteMany({ where: { userId: id } })
      await tx.wishlistItem.deleteMany({ where: { userId: id } })
      await tx.plantRequest.deleteMany({ where: { userId: id } })
      await tx.session.deleteMany({ where: { userId: id } })
      await tx.account.deleteMany({ where: { userId: id } })
      await tx.adminNotificationSettings.deleteMany({
        where: { OR: [{ userId: id }, { adminEmail: user.email }] },
      })
      await tx.verificationToken.deleteMany({ where: { identifier: user.email } })
      await tx.user.delete({ where: { id } })

      await tx.adminAuditLog.create({
        data: {
          adminId: session.user.id,
          adminEmail: session.user.email || '',
          action: 'delete_user',
          targetType: 'user',
          targetId: id,
          targetEmail: user.email,
          details: JSON.stringify({ deletedEmail: user.email }),
        },
      })

      return { ok: true as const }
    })

    if ('error' in txResult) {
      return NextResponse.json({ error: txResult.error }, { status: txResult.status })
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deleting user:', error)
    return NextResponse.json({ error: 'Failed to delete user' }, { status: 500 })
  }
}
