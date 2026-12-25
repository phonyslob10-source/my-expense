import type { Budget, BudgetScopeType, Category, Member, Transaction } from './types'
import { monthRangeFromYm } from './utils'

export type BudgetHealth = 'ok' | 'warn' | 'over'

export interface BudgetMetrics {
  budgetCents: number
  spentCents: number
  remainingCents: number
  pct: number
  barPct: number
  pacePct: number
  paceDeltaPct: number
  status: BudgetHealth
  dailyRemainingCents: number
  projectedCents: number
  projectedOverCents: number
  remainingDays: number
}

export interface BudgetRowItem {
  scopeType: BudgetScopeType
  scopeKey: string
  label: string
  spentCents: number
  budgetCents: number
  metrics: BudgetMetrics | null
}

export interface BudgetHistoryPoint {
  month: string
  label: string
  spentCents: number
  budgetCents: number
  pct: number
  status: BudgetHealth | 'unset'
}

export interface RecentBudgetAverages {
  monthsUsed: number
  totalCents: number
  byCategory: Record<string, number>
  byMember: Record<string, number>
}

export interface BudgetDashboard {
  month: string
  monthLabel: string
  start: string
  end: string
  accountScope: string
  elapsedDays: number
  totalDays: number
  pacePct: number
  isCurrentMonth: boolean
  isFutureMonth: boolean
  totalBudgetCents: number
  totalSpentCents: number
  totalMetrics: BudgetMetrics | null
  hasAnyBudget: boolean
  categoryRows: BudgetRowItem[]
  unbudgetedCategoryRows: BudgetRowItem[]
  memberRows: BudgetRowItem[]
  categorySumCents: number
  memberSumCents: number
  diffFromTotalCents: number
  unbudgetedSpentCents: number
  warnCount: number
  overCount: number
  history: BudgetHistoryPoint[]
}

const DAY_MS = 86_400_000

const toUtcDate = (iso: string): Date => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1))
}

const roundUpToHundredYuan = (cents: number): number => {
  if (cents <= 0) return 0
  return Math.ceil(cents / 10000) * 10000
}

export const accountCategoryKey = (memberName: string, categoryName: string) =>
  `${memberName}::${categoryName}`

export function parseAccountCategoryKey(scopeKey: string): { member: string | null; category: string } {
  const idx = scopeKey.indexOf('::')
  if (idx === -1) return { member: null, category: scopeKey }
  return { member: scopeKey.slice(0, idx), category: scopeKey.slice(idx + 2) }
}

export function activeBudgetMap(budgets: Budget[]): Map<string, number> {
  const map = new Map<string, number>()
  for (const b of budgets) {
    if (b.amount_cents > 0) map.set(`${b.scope_type}::${b.scope_key}`, b.amount_cents)
  }
  return map
}

export function resolveBudgetStatus(
  spentCents: number,
  budgetCents: number,
  elapsedDays: number,
  totalDays: number
): BudgetMetrics {
  const safeTotalDays = Math.max(1, totalDays)
  const safeElapsed = Math.max(1, Math.min(safeTotalDays, elapsedDays))
  const remainingDays = Math.max(0, safeTotalDays - safeElapsed)
  const pct = budgetCents > 0 ? Math.round((spentCents / budgetCents) * 1000) / 10 : 0
  const barPct = Math.min(100, Math.max(0, pct))
  const pacePct = Math.round((safeElapsed / safeTotalDays) * 1000) / 10
  const paceDeltaPct = Math.round((pct - pacePct) * 10) / 10
  const remainingCents = budgetCents - spentCents

  let status: BudgetHealth = 'ok'
  if (spentCents > budgetCents) status = 'over'
  else if (pct >= 80 || (safeElapsed >= 3 && paceDeltaPct >= 15)) status = 'warn'

  const dailyRemainingCents = remainingDays > 0
    ? Math.floor(Math.max(0, remainingCents) / remainingDays)
    : Math.max(0, remainingCents)
  const projectedCents = Math.round((spentCents / safeElapsed) * safeTotalDays)
  const projectedOverCents = Math.max(0, projectedCents - budgetCents)

  return {
    budgetCents,
    spentCents,
    remainingCents,
    pct,
    barPct,
    pacePct,
    paceDeltaPct,
    status,
    dailyRemainingCents,
    projectedCents,
    projectedOverCents,
    remainingDays,
  }
}

export function computeRecentAverages(
  transactions: Transaction[],
  refDateStr: string,
  monthsCount = 3,
  accountScope = 'ALL'
): RecentBudgetAverages {
  const isAll = !accountScope || accountScope === 'ALL'
  const ref = toUtcDate(refDateStr)
  const months: string[] = []
  for (let i = monthsCount; i >= 1; i--) {
    const d = new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth() - i, 1))
    months.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`)
  }
  const activeMonths = new Set<string>()
  const expenses = transactions.filter(
    t => !t.is_deleted && t.type === 'expense' && (isAll || t.member === accountScope)
  )
  const relevant = expenses.filter(t => months.includes(t.date.slice(0, 7)))
  for (const tx of relevant) activeMonths.add(tx.date.slice(0, 7))

  const used = activeMonths.size > 0
    ? relevant
    : expenses.filter(t => t.date.slice(0, 7) === refDateStr.slice(0, 7))
  const divisor = activeMonths.size > 0 ? activeMonths.size : (used.length > 0 ? 1 : 0)

  if (divisor === 0) {
    return { monthsUsed: 0, totalCents: 0, byCategory: {}, byMember: {} }
  }

  let total = 0
  const catSums: Record<string, number> = {}
  const memSums: Record<string, number> = {}
  for (const tx of used) {
    total += tx.amount_cents
    const cat = tx.category1 || '未分类'
    catSums[cat] = (catSums[cat] || 0) + tx.amount_cents
    memSums[tx.member] = (memSums[tx.member] || 0) + tx.amount_cents
  }

  const byCategory: Record<string, number> = {}
  for (const [k, v] of Object.entries(catSums)) byCategory[k] = roundUpToHundredYuan(v / divisor)
  const byMember: Record<string, number> = {}
  for (const [k, v] of Object.entries(memSums)) byMember[k] = roundUpToHundredYuan(v / divisor)

  return {
    monthsUsed: divisor,
    totalCents: roundUpToHundredYuan(total / divisor),
    byCategory,
    byMember,
  }
}

/**
 * Every budget is account-based:
 * - Member total budget: scope_type='member', scope_key='<account>'
 * - Member category budget: scope_type='category1', scope_key='<account>::<category>'
 * - Household 'ALL' view automatically sums across all accounts (falling back to legacy
 *   'total::ALL' or plain 'category1::<category>' keys only if no per-account entries exist).
 */
export function computeBudgetDashboard(
  transactions: Transaction[],
  budgets: Budget[],
  categories: Category[],
  members: Member[],
  endDateStr: string,
  todayStr: string,
  accountScope = 'ALL'
): BudgetDashboard {
  const month = endDateStr.slice(0, 7)
  const [yNum, mNum] = month.split('-').map(Number)
  const monthLabel = `${yNum}年${mNum}月`
  const { start, end } = monthRangeFromYm(month)

  const sDate = toUtcDate(start)
  const eDate = toUtcDate(end)
  const tDate = toUtcDate(todayStr)
  const totalDays = Math.max(1, Math.round((eDate.getTime() - sDate.getTime()) / DAY_MS) + 1)
  const todayMonth = todayStr.slice(0, 7)
  const isCurrentMonth = month === todayMonth
  const isFutureMonth = month > todayMonth

  let elapsedDays = totalDays
  if (isCurrentMonth) elapsedDays = Math.max(1, Math.min(totalDays, Math.round((tDate.getTime() - sDate.getTime()) / DAY_MS) + 1))
  else if (isFutureMonth) elapsedDays = 1

  const pacePct = isFutureMonth ? 0 : Math.round((elapsedDays / totalDays) * 1000) / 10

  const bMap = activeBudgetMap(budgets)
  const isAll = !accountScope || accountScope === 'ALL'

  const activeMembers = members.filter(m => m.is_active)
  const memKeys = new Set<string>(activeMembers.map(m => m.name))
  for (const b of budgets) {
    if (b.scope_type === 'member' && b.amount_cents > 0) memKeys.add(b.scope_key)
  }

  const expensesAll = transactions.filter(t => !t.is_deleted && t.type === 'expense')
  const allMonthExpenses = expensesAll.filter(t => t.date >= start && t.date <= end)
  const memSpent = new Map<string, number>()
  for (const tx of allMonthExpenses) {
    memSpent.set(tx.member, (memSpent.get(tx.member) ?? 0) + tx.amount_cents)
  }

  const statusRank = (s?: BudgetHealth) => (s === 'over' ? 0 : s === 'warn' ? 1 : 2)

  // Combined "ALL" view has NO household-level budget — it only surfaces each account's own budget card.
  if (isAll) {
    const memberRows: BudgetRowItem[] = Array.from(memKeys).map(key => {
      const budgetCents = bMap.get(`member::${key}`) ?? 0
      const spentCents = memSpent.get(key) ?? 0
      return {
        scopeType: 'member' as const,
        scopeKey: key,
        label: key,
        spentCents,
        budgetCents,
        metrics: budgetCents > 0 ? resolveBudgetStatus(spentCents, budgetCents, elapsedDays, totalDays) : null,
      }
    })
    const warnCount = memberRows.filter(r => r.metrics?.status === 'warn').length
    const overCount = memberRows.filter(r => r.metrics?.status === 'over').length
    const hasAnyBudget = memberRows.some(r => r.budgetCents > 0)
    return {
      month,
      monthLabel,
      start,
      end,
      accountScope: 'ALL',
      elapsedDays,
      totalDays,
      pacePct,
      isCurrentMonth,
      isFutureMonth,
      totalBudgetCents: 0,
      totalSpentCents: allMonthExpenses.reduce((s, t) => s + t.amount_cents, 0),
      totalMetrics: null,
      hasAnyBudget,
      categoryRows: [],
      unbudgetedCategoryRows: [],
      memberRows,
      categorySumCents: 0,
      memberSumCents: memberRows.reduce((s, r) => s + r.budgetCents, 0),
      diffFromTotalCents: 0,
      unbudgetedSpentCents: 0,
      warnCount,
      overCount,
      history: [],
    }
  }

  const totalBudgetCents = bMap.get(`member::${accountScope}`) ?? 0
  const scopedExpensesAll = expensesAll.filter(t => t.member === accountScope)
  const monthExpenses = scopedExpensesAll.filter(t => t.date >= start && t.date <= end)
  const totalSpentCents = monthExpenses.reduce((s, t) => s + t.amount_cents, 0)

  const catSpent = new Map<string, number>()
  for (const tx of monthExpenses) {
    const cat = tx.category1 || '未分类'
    catSpent.set(cat, (catSpent.get(cat) ?? 0) + tx.amount_cents)
  }

  const activeCatNames = categories
    .filter(c => c.type === 'expense_category1' && c.is_active)
    .map(c => c.name)
  const allCatKeys = new Set<string>(activeCatNames)
  for (const b of budgets) {
    if (b.scope_type !== 'category1' || b.amount_cents <= 0) continue
    const parsed = parseAccountCategoryKey(b.scope_key)
    if (parsed.member === accountScope) allCatKeys.add(parsed.category)
  }
  for (const k of catSpent.keys()) allCatKeys.add(k)

  const categoryRows: BudgetRowItem[] = []
  const unbudgetedCategoryRows: BudgetRowItem[] = []
  let categorySumCents = 0
  let unbudgetedSpentCents = 0

  for (const key of allCatKeys) {
    const budgetCents = bMap.get(`category1::${accountCategoryKey(accountScope, key)}`) ?? 0
    const spentCents = catSpent.get(key) ?? 0
    if (budgetCents > 0) {
      categorySumCents += budgetCents
      categoryRows.push({
        scopeType: 'category1',
        scopeKey: key,
        label: key,
        spentCents,
        budgetCents,
        metrics: resolveBudgetStatus(spentCents, budgetCents, elapsedDays, totalDays),
      })
    } else if (spentCents > 0) {
      unbudgetedSpentCents += spentCents
      unbudgetedCategoryRows.push({
        scopeType: 'category1',
        scopeKey: key,
        label: key,
        spentCents,
        budgetCents: 0,
        metrics: null,
      })
    }
  }

  categoryRows.sort((a, b) =>
    statusRank(a.metrics?.status) - statusRank(b.metrics?.status) ||
    (b.metrics?.pct ?? 0) - (a.metrics?.pct ?? 0) ||
    b.spentCents - a.spentCents
  )
  unbudgetedCategoryRows.sort((a, b) => b.spentCents - a.spentCents)

  const totalMetrics = totalBudgetCents > 0
    ? resolveBudgetStatus(totalSpentCents, totalBudgetCents, elapsedDays, totalDays)
    : null

  const warnCount = categoryRows.filter(r => r.metrics?.status === 'warn').length
  const overCount = categoryRows.filter(r => r.metrics?.status === 'over').length

  const history: BudgetHistoryPoint[] = []
  const monthBuckets = new Map<string, number>()
  for (const tx of scopedExpensesAll) {
    const m = tx.date.slice(0, 7)
    monthBuckets.set(m, (monthBuckets.get(m) ?? 0) + tx.amount_cents)
  }
  const refEnd = toUtcDate(end)
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.UTC(refEnd.getUTCFullYear(), refEnd.getUTCMonth() - i, 1))
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
    const spentCents = monthBuckets.get(ym) ?? 0
    const pct = totalBudgetCents > 0 ? Math.round((spentCents / totalBudgetCents) * 100) : 0
    const status: BudgetHealth | 'unset' = totalBudgetCents <= 0
      ? 'unset'
      : spentCents > totalBudgetCents
        ? 'over'
        : pct >= 80
          ? 'warn'
          : 'ok'
    history.push({
      month: ym,
      label: `${d.getUTCMonth() + 1}月`,
      spentCents,
      budgetCents: totalBudgetCents,
      pct,
      status,
    })
  }

  return {
    month,
    monthLabel,
    start,
    end,
    accountScope,
    elapsedDays,
    totalDays,
    pacePct,
    isCurrentMonth,
    isFutureMonth,
    totalBudgetCents,
    totalSpentCents,
    totalMetrics,
    hasAnyBudget: totalBudgetCents > 0 || categoryRows.length > 0,
    categoryRows,
    unbudgetedCategoryRows,
    memberRows: [],
    categorySumCents,
    memberSumCents: totalBudgetCents,
    diffFromTotalCents: categorySumCents - totalBudgetCents,
    unbudgetedSpentCents,
    warnCount,
    overCount,
    history,
  }
}
