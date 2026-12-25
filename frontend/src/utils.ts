export const yuan = (cents: number) => {
  const rounded = Math.round(cents)
  const abs = (Math.abs(rounded) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return rounded < 0 ? `-¥${abs}` : `¥${abs}`
}

export const signedYuan = (cents: number, kind?: 'expense' | 'income' | 'balance' | 'transfer') => {
  const rounded = Math.round(cents)
  if (rounded === 0) return '¥0.00'
  if (kind === 'transfer') return yuan(Math.abs(rounded))
  if (kind === 'expense') return `-${yuan(Math.abs(rounded))}`
  if (kind === 'income') return `+${yuan(Math.abs(rounded))}`
  return rounded > 0 ? `+${yuan(rounded)}` : yuan(rounded)
}

/**
 * Parse a decimal yuan string strictly into integer cents without IEEE-754 float error.
 * Returns null if blank, invalid, negative, or more than 2 decimal places.
 */
export function parseYuanToCents(input: string): number | null {
  const raw = input.trim().replace(/[,\s¥￥]/g, '')
  if (!raw) return null
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw)
  if (!match) return null
  const whole = Number(match[1])
  const frac = (match[2] || '').padEnd(2, '0')
  const cents = whole * 100 + Number(frac)
  if (!Number.isSafeInteger(cents)) return null
  return cents
}

export const centsToInputString = (cents?: number | null): string => {
  if (!cents || cents <= 0) return ''
  const whole = Math.floor(cents / 100)
  const rem = cents % 100
  if (rem === 0) return String(whole)
  return `${whole}.${String(rem).padStart(2, '0').replace(/0$/, '')}`
}

export const today = () => toDateInput(new Date())
export const nowIso = () => new Date().toISOString()
export const uid = () => {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()

  // iOS Safari / local HTTP may not expose crypto.randomUUID().
  const bytes = new Uint8Array(16)
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function monthRange(d = new Date()) {
  const y = d.getFullYear(), m = d.getMonth()
  const start = new Date(y, m, 1)
  const end = new Date(y, m + 1, 0)
  return { start: toDateInput(start), end: toDateInput(end) }
}

export function monthRangeFromYm(ym: string) {
  const [y, m] = ym.split('-').map(Number)
  const year = y || new Date().getFullYear()
  const month = m || (new Date().getMonth() + 1)
  const start = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`
  const lastDay = new Date(year, month, 0).getDate()
  const end = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
  return { start, end }
}

export function toDateInput(d: Date) {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000)
  return z.toISOString().slice(0, 10)
}
