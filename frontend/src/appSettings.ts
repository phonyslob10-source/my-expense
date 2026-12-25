import type { AppSettings, AssetEntry } from './types'

export const DEFAULT_APP_SETTINGS: AppSettings = {
  joint_split_jerry: 5,
  joint_split_flora: 4,
  pf_monthly_jerry_cents: 192000,
  pf_monthly_flora_cents: 432000,
  pf_start_month_jerry: '2026-07',
  pf_start_month_flora: '2026-08',
  pf_auto_enabled: true,
}

const APP_SETTINGS_CACHE_KEY = 'expense-app-settings-cache'
const ASSETS_CACHE_KEY = 'expense-assets-cache'

export function readAppSettingsCache(): AppSettings {
  try {
    const raw = localStorage.getItem(APP_SETTINGS_CACHE_KEY)
    if (!raw) return DEFAULT_APP_SETTINGS
    const p = JSON.parse(raw)
    if (!p || typeof p !== 'object') return DEFAULT_APP_SETTINGS
    return {
      joint_split_jerry: Number(p.joint_split_jerry) >= 1 ? Math.round(Number(p.joint_split_jerry)) : 5,
      joint_split_flora: Number(p.joint_split_flora) >= 1 ? Math.round(Number(p.joint_split_flora)) : 4,
      pf_monthly_jerry_cents: Number(p.pf_monthly_jerry_cents) >= 0 ? Math.round(Number(p.pf_monthly_jerry_cents)) : 192000,
      pf_monthly_flora_cents: Number(p.pf_monthly_flora_cents) >= 0 ? Math.round(Number(p.pf_monthly_flora_cents)) : 432000,
      pf_start_month_jerry: typeof p.pf_start_month_jerry === 'string' ? p.pf_start_month_jerry : '2026-07',
      pf_start_month_flora: typeof p.pf_start_month_flora === 'string' ? p.pf_start_month_flora : '2026-08',
      pf_auto_enabled: p.pf_auto_enabled !== false,
    }
  } catch {
    return DEFAULT_APP_SETTINGS
  }
}

export function writeAppSettingsCache(settings: AppSettings) {
  try {
    localStorage.setItem(APP_SETTINGS_CACHE_KEY, JSON.stringify(settings))
  } catch {}
}

export function readAssetsCache(): AssetEntry[] {
  try {
    const raw = localStorage.getItem(ASSETS_CACHE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function writeAssetsCache(entries: AssetEntry[]) {
  try {
    localStorage.setItem(ASSETS_CACHE_KEY, JSON.stringify(entries))
  } catch {}
}

export function splitWeightsFromSettings(settings: AppSettings): Readonly<Record<string, number>> {
  return {
    Jerry: Math.max(1, settings.joint_split_jerry),
    Flora: Math.max(1, settings.joint_split_flora),
  }
}

export function formatSplitRatio(weights: Readonly<Record<string, number>>): string {
  const j = Math.max(1, weights.Jerry ?? 5)
  const f = Math.max(1, weights.Flora ?? 4)
  return `${j}:${f}`
}
