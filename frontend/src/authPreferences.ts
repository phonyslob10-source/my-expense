import type { AuthMember, Transaction } from './types'

export const USER_TOKEN_KEY = 'expense-user-token'
export const USER_MEMBER_KEY = 'expense-user-member'

export interface UserSession {
  member: AuthMember
  token: string
}

export type EditPermission = 'direct' | 'approval' | 'locked' | 'login_required'

export function isJointMemberName(name?: string | null): boolean {
  if (!name) return false
  const norm = name.replace(/\s+/g, '').toLowerCase()
  return norm === 'jerry&flora' || norm === 'flora&jerry'
}

export function txInvolvesJoint(member?: string | null, toMember?: string | null): boolean {
  return isJointMemberName(member) || isJointMemberName(toMember)
}

export function partnerOf(member: AuthMember): AuthMember {
  return member === 'Jerry' ? 'Flora' : 'Jerry'
}

export function readUserSession(): UserSession | null {
  try {
    const token = localStorage.getItem(USER_TOKEN_KEY)
    const member = localStorage.getItem(USER_MEMBER_KEY)
    if (token && (member === 'Jerry' || member === 'Flora')) {
      return { member, token }
    }
  } catch {}
  return null
}

export function readUserToken(): string | null {
  return readUserSession()?.token ?? null
}

export function saveUserSession(member: AuthMember, token: string) {
  try {
    localStorage.setItem(USER_MEMBER_KEY, member)
    localStorage.setItem(USER_TOKEN_KEY, token)
  } catch {}
}

export function clearUserSession() {
  try {
    localStorage.removeItem(USER_MEMBER_KEY)
    localStorage.removeItem(USER_TOKEN_KEY)
  } catch {}
}

export function resolveEditPermission(
  tx: Pick<Transaction, 'member' | 'to_member'>,
  currentUser: AuthMember | null,
  adminMode: boolean,
  authEnabled: boolean
): EditPermission {
  if (adminMode) return 'direct'
  if (!currentUser) return authEnabled ? 'login_required' : 'direct'
  if (txInvolvesJoint(tx.member, tx.to_member)) return 'approval'
  if (tx.member === currentUser) return 'direct'
  return 'locked'
}

export function allowedCreateMembers(
  activeMemberNames: string[],
  currentUser: AuthMember | null,
  adminMode: boolean
): string[] {
  if (adminMode || !currentUser) return activeMemberNames
  return activeMemberNames.filter(name => name === currentUser || isJointMemberName(name))
}
