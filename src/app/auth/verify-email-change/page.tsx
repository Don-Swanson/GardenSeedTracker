'use client'

import { Suspense, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { CheckCircle, AlertCircle, Loader2, Mail } from 'lucide-react'

function VerifyEmailChangeContent() {
  const searchParams = useSearchParams()
  const token = searchParams.get('token') || ''
  const [status, setStatus] = useState<'idle' | 'submitting' | 'success' | 'error'>('idle')
  const [error, setError] = useState('')

  const handleConfirm = async () => {
    if (!token) {
      setError('Missing verification token.')
      setStatus('error')
      return
    }
    setStatus('submitting')
    setError('')
    try {
      const res = await fetch('/api/auth/verify-email-change', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error || 'Verification failed.')
        setStatus('error')
        return
      }
      setStatus('success')
    } catch {
      setError('Failed to verify email change.')
      setStatus('error')
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-garden-50 to-garden-100 dark:from-gray-900 dark:to-gray-800 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white dark:bg-gray-800 rounded-2xl shadow-xl p-8 text-center">
        {status === 'success' ? (
          <>
            <CheckCircle className="w-12 h-12 text-garden-600 mx-auto mb-4" />
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">Email Updated</h1>
            <p className="text-gray-600 dark:text-gray-300 mb-6">
              Your email address has been changed and previous sessions have been signed out for security. Please sign in with your new email address.
            </p>
            <Link href="/auth/signin" className="btn btn-primary inline-block">
              Sign In
            </Link>
          </>
        ) : status === 'error' ? (
          <>
            <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-4" />
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">Verification Failed</h1>
            <p className="text-gray-600 dark:text-gray-300 mb-6">{error}</p>
            <Link href="/settings" className="btn btn-secondary inline-block">
              Back to Settings
            </Link>
          </>
        ) : (
          <>
            <Mail className="w-12 h-12 text-garden-600 mx-auto mb-4" />
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">Confirm Email Change</h1>
            <p className="text-gray-600 dark:text-gray-300 mb-6">
              Click the button below to confirm your new email address. Active sessions will be signed out once updated.
            </p>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={status === 'submitting' || !token}
              className="btn btn-primary w-full flex items-center justify-center gap-2"
            >
              {status === 'submitting' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Confirming...
                </>
              ) : (
                'Confirm Email Change'
              )}
            </button>
          </>
        )}
      </div>
    </div>
  )
}

export default function VerifyEmailChangePage() {
  return (
    <Suspense fallback={<div className="min-h-screen flex items-center justify-center">Loading...</div>}>
      <VerifyEmailChangeContent />
    </Suspense>
  )
}
