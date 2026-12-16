import { prisma } from './prisma'
import { generateSwapMessageNotificationEmailHtml } from './swap-message-email'
import { SWAP_MESSAGE_NOTIFY_THROTTLE_MS } from './swap'
import { checkRateLimit } from './validation'

const IS_PRODUCTION = process.env.NODE_ENV === 'production'

/**
 * Called after a swap message is created. Atomically claims the per-thread
 * notification slot and enforces a per-recipient hourly email budget so
 * concurrent sends or multi-listing spam cannot flood a recipient's inbox.
 */
export async function notifyThreadParticipant(params: {
  threadId: string
  recipientId: string
  senderUsername: string
  plantName: string
}): Promise<void> {
  try {
    const recipientBudget = checkRateLimit(`swap-email-recipient:${params.recipientId}`, 10, 60 * 60 * 1000)
    if (!recipientBudget.allowed) return

    const recipient = await prisma.user.findUnique({
      where: { id: params.recipientId },
      select: { email: true, name: true, settings: { select: { swapMessageEmails: true } } },
    })
    if (!recipient?.email || recipient.settings?.swapMessageEmails === false) return

    // Atomically claim the notification window to prevent concurrent double-sends
    const now = new Date()
    const cutoff = new Date(now.getTime() - SWAP_MESSAGE_NOTIFY_THROTTLE_MS)
    const claimed = await prisma.swapThread.updateMany({
      where: {
        id: params.threadId,
        OR: [{ lastNotifiedAt: null }, { lastNotifiedAt: { lt: cutoff } }],
      },
      data: { lastNotifiedAt: now },
    })
    if (claimed.count === 0) return

    await notifySwapMessageRecipient({
      recipientEmail: recipient.email,
      recipientName: recipient.name || 'Gardener',
      senderUsername: params.senderUsername,
      plantName: params.plantName,
    })
  } catch (error) {
    console.error('Failed to send swap message notification:', error instanceof Error ? error.message : 'Unknown error')
  }
}

/**
 * "You have a new swap board message" email - sent via nodemailer.
 * Never includes the message text or either party's email address.
 */
export async function notifySwapMessageRecipient(params: {
  recipientEmail: string
  recipientName: string
  senderUsername: string
  plantName: string
}): Promise<void> {
  const html = generateSwapMessageNotificationEmailHtml({
    recipientName: params.recipientName,
    senderUsername: params.senderUsername,
    plantName: params.plantName,
    inboxUrl: `${process.env.NEXTAUTH_URL}/swap/inbox`,
    settingsUrl: `${process.env.NEXTAUTH_URL}/settings`,
  })
  const subject = `New swap board message from @${params.senderUsername}`

  if (!IS_PRODUCTION) {
    if (process.env.NODE_ENV === 'development') {
      console.log('SWAP MESSAGE NOTIFICATION (DEV MODE - NOT SENT):', subject)
    }
    return
  }

  try {
    const nodemailer = require('nodemailer')
    const transport = nodemailer.createTransport({
      host: process.env.EMAIL_SERVER_HOST,
      port: parseInt(process.env.EMAIL_SERVER_PORT || '587'),
      secure: process.env.EMAIL_SERVER_PORT === '465',
      auth: {
        user: process.env.EMAIL_SERVER_USER,
        pass: process.env.EMAIL_SERVER_PASSWORD,
      },
    })

    await transport.sendMail({
      from: process.env.EMAIL_FROM || 'Garden Seed Tracker <noreply@example.com>',
      to: params.recipientEmail,
      subject,
      html,
    })
  } catch (error) {
    console.error('Failed to send swap message notification email:', error instanceof Error ? error.message : 'Unknown error')
  }
}
