export const yuan = (cents: number) => {
  const rounded = Math.round(cents)
  const abs = (Math.abs(rounded) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return rounded < 0 ? `-¥${abs}` : `¥${abs}`
}
export const signedYuan = (cents: number, kind?: 'expense' | 'income' | 'balance') => {
  const rounded = Math.round(cents)
  if (rounded === 0) return '¥0.00'
  if (kind === 'expense') return `-${yuan(Math.abs(rounded))}`
  if (kind === 'income') return `+${yuan(Math.abs(rounded))}`
  return rounded > 0 ? `+${yuan(rounded)}` : yuan(rounded)
}
export const today = () => toDateInput(new Date())
export const nowIso = () => new Date().toISOString()
export const uid = () => {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()

  // iOS Safari / local HTTP may not expose crypto.randomUUID().
  // UUID v4-compatible fallback is sufficient for this private, small-scale app.
  const bytes = new Uint8Array(16)
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`
}

export function monthRange(d = new Date()) {
  const y = d.getFullYear(), m = d.getMonth()
  const start = new Date(y, m, 1)
  const end = new Date(y, m + 1, 0)
  return { start: toDateInput(start), end: toDateInput(end) }
}
export function toDateInput(d: Date) {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000)
  return z.toISOString().slice(0, 10)
}
