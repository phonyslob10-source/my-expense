import type { Member } from './types'

export const JOINT_ACCOUNT_NAME = 'Jerry&Flora'

export function isJointAccountName(name: string): boolean {
  return name.replace(/\s+/g, '') === JOINT_ACCOUNT_NAME
}

export function orderHomeAccounts(members: Member[]): {
  primary: Member[]
  joint: Member[]
} {
  const active = members
    .filter(m => m.is_active)
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'zh-CN'))
  return {
    primary: active.filter(m => !isJointAccountName(m.name)),
    joint: active.filter(m => isJointAccountName(m.name)),
  }
}
