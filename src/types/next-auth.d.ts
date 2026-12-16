import 'next-auth'
import { DefaultSession } from 'next-auth'

declare module 'next-auth' {
  interface Session {
    user: {
      id: string
      role: string
      onboardedAt: string | null
      isImpersonating?: boolean
      originalAdminId?: string
    } & DefaultSession['user']
  }

  interface User {
    role: string
  }
}

declare module 'next-auth/jwt' {
  interface JWT {
    id: string
    role: string
    onboardedAt: string | null
    sessionVersion?: number
    issuedAt?: number
  }
}
