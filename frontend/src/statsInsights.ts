import { isJointAccountName } from './accountLayout'
import type { Transaction } from './types'

export const DEFAULT_JOINT_SPLIT_WEIGHTS: Readonly<Record<string, number>> = {
  Jerry: 5,
  Flora: 4,
}

export function computeJointShare(
  jointExpenseCents: number,
  memberName: string,
  weights: Readonly<Record<string, number>> = DEFAULT_JOINT_SPLIT_WEIGHTS
): { cents: number; label: string } | null {
  const entries = Object.entries(weights).filter(([, w]) => Number.isFinite(w) && w > 0)
  const idx = entries.findIndex(([name]) => name === memberName)
  if (idx === -1 || entries.length === 0) return null
  const totalWeight = entries.reduce((sum, [, w]) => sum + w, 0)
  const memberWeight = entries[idx][1]
  const label = `${memberWeight}/${totalWeight}`
  if (jointExpenseCents <= 0) return { cents: 0, label }
  if (idx === entries.length - 1) {
    const priorSum = entries
      .slice(0, idx)
      .reduce((sum, [, w]) => sum + Math.round((jointExpenseCents * w) / totalWeight), 0)
    return { cents: jointExpenseCents - priorSum, label }
  }
  return { cents: Math.round((jointExpenseCents * memberWeight) / totalWeight), label }
}

const DAY_MS = 86_400_000

const toUtcDate = (iso: string): Date => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1))
}

const fromUtcDate = (d: Date): string =>
  `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`

const sumCents = (tx: Transaction[], type: 'expense' | 'income'): number =>
  tx.filter(t => t.type === type).reduce((s, t) => s + t.amount_cents, 0)

function isFullCalendarMonth(start: string, end: string): boolean {
  const s = toUtcDate(start)
  const e = toUtcDate(end)
  if (s.getUTCFullYear() !== e.getUTCFullYear() || s.getUTCMonth() !== e.getUTCMonth()) return false
  if (s.getUTCDate() !== 1) return false
  const lastDay = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, 0)).getUTCDate()
  return e.getUTCDate() === lastDay
}

export function previousPeriodRange(start: string, end: string): { start: string; end: string } {
  const s = toUtcDate(start)
  const e = toUtcDate(end)
  if (isFullCalendarMonth(start, end)) {
    const prevStart = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() - 1, 1))
    const prevEnd = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), 0))
    return { start: fromUtcDate(prevStart), end: fromUtcDate(prevEnd) }
  }
  const days = Math.max(1, Math.round((e.getTime() - s.getTime()) / DAY_MS) + 1)
  const prevEnd = new Date(s.getTime() - DAY_MS)
  const prevStart = new Date(prevEnd.getTime() - (days - 1) * DAY_MS)
  return { start: fromUtcDate(prevStart), end: fromUtcDate(prevEnd) }
}

const calcDeltaPct = (curr: number, prev: number): number | null => {
  if (prev === 0) return null
  return Math.round(((curr - prev) / Math.abs(prev)) * 1000) / 10
}

export interface PeriodInsights {
  expense: number
  income: number
  net: number
  savingsRatePct: number | null
  savingsAttributedJointExpense: number
  savingsAttributedNet: number
  savingsShareLabel: string | null
  isJointAccount: boolean
  dailyAvgExpense: number
  projectedExpense: number | null
  elapsedDays: number
  totalDays: number
  expenseDeltaPct: number | null
  incomeDeltaPct: number | null
  netDeltaPct: number | null
}

export function computePeriodInsights(
  allTransactions: Transaction[],
  start: string,
  end: string,
  todayStr: string,
  memberFilter = 'ALL',
  jointSplitWeights: Readonly<Record<string, number>> = DEFAULT_JOINT_SPLIT_WEIGHTS
): PeriodInsights {
  const nonTransfer = allTransactions.filter(t => !t.is_deleted && t.type !== 'transfer')
  const active = nonTransfer.filter(t => memberFilter === 'ALL' || t.member === memberFilter)
  const currTx = active.filter(t => t.date >= start && t.date <= end)
  const prev = previousPeriodRange(start, end)
  const prevTx = active.filter(t => t.date >= prev.start && t.date <= prev.end)

  const expense = sumCents(currTx, 'expense')
  const income = sumCents(currTx, 'income')
  const net = income - expense

  const isJointAccount = memberFilter !== 'ALL' && isJointAccountName(memberFilter)
  const jointExpenseCents = memberFilter !== 'ALL' && !isJointAccount
    ? sumCents(
        nonTransfer.filter(t => isJointAccountName(t.member) && t.date >= start && t.date <= end),
        'expense'
      )
    : 0
  const share = memberFilter !== 'ALL' && !isJointAccount
    ? computeJointShare(jointExpenseCents, memberFilter, jointSplitWeights)
    : null
  const savingsAttributedJointExpense = share?.cents ?? 0
  const savingsAttributedNet = income - (expense + savingsAttributedJointExpense)

  const prevExpense = sumCents(prevTx, 'expense')
  const prevIncome = sumCents(prevTx, 'income')
  const prevNet = prevIncome - prevExpense
  const prevJointExpenseCents = memberFilter !== 'ALL' && !isJointAccount
    ? sumCents(
        nonTransfer.filter(t => isJointAccountName(t.member) && t.date >= prev.start && t.date <= prev.end),
        'expense'
      )
    : 0
  const prevShare = memberFilter !== 'ALL' && !isJointAccount
    ? computeJointShare(prevJointExpenseCents, memberFilter, jointSplitWeights)
    : null
  const prevAttributedNet = prevIncome - (prevExpense + (prevShare?.cents ?? 0))

  const sDate = toUtcDate(start)
  const eDate = toUtcDate(end)
  const tDate = toUtcDate(todayStr)
  const totalDays = Math.max(1, Math.round((eDate.getTime() - sDate.getTime()) / DAY_MS) + 1)

  const inProgress = tDate.getTime() >= sDate.getTime() && tDate.getTime() < eDate.getTime()
  const elapsedDays = inProgress
    ? Math.max(1, Math.round((tDate.getTime() - sDate.getTime()) / DAY_MS) + 1)
    : totalDays

  const dailyAvgExpense = Math.round(expense / elapsedDays)
  const projectedExpense = inProgress ? Math.round((expense / elapsedDays) * totalDays) : null
  const savingsRatePct = income > 0 ? Math.round((savingsAttributedNet / income) * 1000) / 10 : null

  return {
    expense,
    income,
    net,
    savingsRatePct,
    savingsAttributedJointExpense,
    savingsAttributedNet,
    savingsShareLabel: share?.label ?? null,
    isJointAccount,
    dailyAvgExpense,
    projectedExpense,
    elapsedDays,
    totalDays,
    expenseDeltaPct: calcDeltaPct(expense, prevExpense),
    incomeDeltaPct: calcDeltaPct(income, prevIncome),
    netDeltaPct: calcDeltaPct(savingsAttributedNet, prevAttributedNet),
  }
}

export interface MonthlyTrendPoint {
  month: string
  label: string
  expense: number
  income: number
  net: number
  savingsRatePct: number | null
}

export function computeMonthlyTrend(
  allTransactions: Transaction[],
  endDateStr: string,
  monthsCount = 6,
  memberFilter = 'ALL',
  jointSplitWeights: Readonly<Record<string, number>> = DEFAULT_JOINT_SPLIT_WEIGHTS
): { points: MonthlyTrendPoint[]; avgExpense: number } {
  const nonTransfer = allTransactions.filter(t => !t.is_deleted && t.type !== 'transfer')
  const active = nonTransfer.filter(t => memberFilter === 'ALL' || t.member === memberFilter)
  const isJointAccount = memberFilter !== 'ALL' && isJointAccountName(memberFilter)
  const e = toUtcDate(endDateStr)
  const months: string[] = []
  for (let i = monthsCount - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth() - i, 1))
    months.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`)
  }

  const buckets = new Map<string, { expense: number; income: number; jointExpense: number }>()
  for (const m of months) buckets.set(m, { expense: 0, income: 0, jointExpense: 0 })

  for (const tx of active) {
    const m = tx.date.slice(0, 7)
    const bucket = buckets.get(m)
    if (!bucket) continue
    if (tx.type === 'expense') bucket.expense += tx.amount_cents
    else if (tx.type === 'income') bucket.income += tx.amount_cents
  }

  if (memberFilter !== 'ALL' && !isJointAccount && memberFilter in jointSplitWeights) {
    for (const tx of nonTransfer) {
      if (tx.type !== 'expense' || !isJointAccountName(tx.member)) continue
      const bucket = buckets.get(tx.date.slice(0, 7))
      if (bucket) bucket.jointExpense += tx.amount_cents
    }
  }

  const points: MonthlyTrendPoint[] = months.map(m => {
    const b = buckets.get(m)!
    const share = memberFilter !== 'ALL' && !isJointAccount
      ? computeJointShare(b.jointExpense, memberFilter, jointSplitWeights)
      : null
    const attributedExpenseCents = b.expense + (share?.cents ?? 0)
    const expenseYuan = Math.round(attributedExpenseCents / 100)
    const incomeYuan = Math.round(b.income / 100)
    const attributedNetCents = b.income - attributedExpenseCents
    const savingsRatePct = b.income > 0 ? Math.round((attributedNetCents / b.income) * 1000) / 10 : null
    return {
      month: m,
      label: `${Number(m.slice(5, 7))}月`,
      expense: expenseYuan,
      income: incomeYuan,
      net: incomeYuan - expenseYuan,
      savingsRatePct,
    }
  })

  const activeMonths = points.filter(p => p.expense > 0 || p.income > 0)
  const avgExpense = activeMonths.length
    ? Math.round(activeMonths.reduce((s, p) => s + p.expense, 0) / activeMonths.length)
    : 0

  return { points, avgExpense }
}

export interface BalanceCurvePoint {
  month: string
  label: string
  balance: number
}

export function computeCumulativeBalanceSeries(
  allTransactions: Transaction[],
  memberFilter: string,
  endDateStr: string,
  monthsCount = 6
): BalanceCurvePoint[] {
  const active = allTransactions
    .filter(t => !t.is_deleted)
    .filter(t => {
      if (memberFilter === 'ALL') return t.type !== 'transfer'
      return t.member === memberFilter || t.to_member === memberFilter
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.created_at.localeCompare(b.created_at))

  const e = toUtcDate(endDateStr)
  const months: string[] = []
  for (let i = monthsCount - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth() - i, 1))
    months.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`)
  }

  const points: BalanceCurvePoint[] = []
  let idx = 0
  let runningCents = 0
  for (const m of months) {
    while (idx < active.length && active[idx].date.slice(0, 7) <= m) {
      const tx = active[idx]
      if (tx.type === 'transfer') {
        if (memberFilter !== 'ALL') {
          if (tx.member === memberFilter) runningCents -= tx.amount_cents
          if (tx.to_member === memberFilter) runningCents += tx.amount_cents
        }
      } else {
        runningCents += tx.type === 'income' ? tx.amount_cents : -tx.amount_cents
      }
      idx++
    }
    points.push({
      month: m,
      label: `${Number(m.slice(5, 7))}月`,
      balance: Math.round(runningCents / 100),
    })
  }
  return points
}

export function computeTopExpenses(txInRange: Transaction[], limit = 5): Transaction[] {
  return txInRange
    .filter(t => !t.is_deleted && t.type === 'expense')
    .sort((a, b) => b.amount_cents - a.amount_cents || b.date.localeCompare(a.date))
    .slice(0, limit)
}

export interface PayerBeneficiaryMatrix {
  payers: string[]
  beneficiaries: string[]
  cells: Record<string, Record<string, number>>
  rowTotals: Record<string, number>
  colTotals: Record<string, number>
  grandTotal: number
}

export function computePayerBeneficiaryMatrix(
  txInRange: Transaction[],
  memberNames: string[]
): PayerBeneficiaryMatrix {
  const expenses = txInRange.filter(t => !t.is_deleted && t.type === 'expense')
  const payerSet = new Set(memberNames)
  const benSet = new Set<string>()
  const cells: Record<string, Record<string, number>> = {}
  const rowTotals: Record<string, number> = {}
  const colTotals: Record<string, number> = {}
  let grandTotal = 0

  for (const tx of expenses) {
    const payer = tx.member || '未指定'
    const ben = tx.category2 || '未分类'
    payerSet.add(payer)
    benSet.add(ben)
    cells[payer] = cells[payer] || {}
    cells[payer][ben] = (cells[payer][ben] || 0) + tx.amount_cents
    rowTotals[payer] = (rowTotals[payer] || 0) + tx.amount_cents
    colTotals[ben] = (colTotals[ben] || 0) + tx.amount_cents
    grandTotal += tx.amount_cents
  }

  const payers = [...payerSet]
  const beneficiaries = [...benSet].sort((a, b) => {
    const rank = (name: string) => (name === 'FOR Jerry' ? 1 : name === 'FOR Flora' ? 2 : name.includes('Jerry') && name.includes('Flora') ? 3 : 4)
    return rank(a) - rank(b) || a.localeCompare(b, 'zh-CN')
  })

  return { payers, beneficiaries, cells, rowTotals, colTotals, grandTotal }
}

export interface MonthlyPersonalCompareRow {
  month: string
  flora: number
  jerry: number
  diff: number
}

export function computeMonthlyPersonalCompare(
  allTransactions: Transaction[],
  endDateStr: string,
  monthsCount = 6
): { rows: MonthlyPersonalCompareRow[]; totalFlora: number; totalJerry: number; totalDiff: number } {
  const e = toUtcDate(endDateStr)
  const months: string[] = []
  for (let i = 0; i < monthsCount; i++) {
    const d = new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth() - i, 1))
    months.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`)
  }
  const buckets = new Map<string, { flora: number; jerry: number }>()
  for (const m of months) buckets.set(m, { flora: 0, jerry: 0 })
  for (const tx of allTransactions) {
    if (tx.is_deleted || tx.type !== 'expense') continue
    const bucket = buckets.get(tx.date.slice(0, 7))
    if (!bucket) continue
    if (tx.member === 'Flora') bucket.flora += tx.amount_cents
    else if (tx.member === 'Jerry') bucket.jerry += tx.amount_cents
  }
  const rows: MonthlyPersonalCompareRow[] = months.map(m => {
    const b = buckets.get(m)!
    return { month: m, flora: b.flora, jerry: b.jerry, diff: b.flora - b.jerry }
  })
  const totalFlora = rows.reduce((s, r) => s + r.flora, 0)
  const totalJerry = rows.reduce((s, r) => s + r.jerry, 0)
  return { rows, totalFlora, totalJerry, totalDiff: totalFlora - totalJerry }
}

export interface JointCockpitMetrics {
  balanceCents: number
  totalTransferInCents: number
  totalExpenseCents: number
  monthsCounted: number
  allMonthlyAvgCents: number
  dailyMonthlyAvgCents: number
  allRunwayMonths: number | null
  dailyRunwayMonths: number | null
}

export function computeJointCockpitMetrics(
  allTransactions: Transaction[],
  endDateStr: string,
  monthsWindow = 6
): JointCockpitMetrics {
  let totalTransferInCents = 0
  let totalIncomeCents = 0
  let totalTransferOutCents = 0
  let totalExpenseCents = 0

  const e = toUtcDate(endDateStr)
  const months: string[] = []
  for (let i = 0; i < monthsWindow; i++) {
    const d = new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth() - i, 1))
    months.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`)
  }
  const monthSet = new Set(months)
  const activeMonths = new Set<string>()
  let windowAllCents = 0
  let windowRentCents = 0

  for (const t of allTransactions) {
    if (t.is_deleted) continue
    const isMemberJoint = isJointAccountName(t.member)
    const isToJoint = Boolean(t.to_member && isJointAccountName(t.to_member))
    if (t.type === 'transfer') {
      if (isToJoint) totalTransferInCents += t.amount_cents
      if (isMemberJoint) totalTransferOutCents += t.amount_cents
    } else if (isMemberJoint) {
      if (t.type === 'income') totalIncomeCents += t.amount_cents
      else if (t.type === 'expense') {
        totalExpenseCents += t.amount_cents
        const ym = t.date.slice(0, 7)
        if (monthSet.has(ym)) {
          activeMonths.add(ym)
          windowAllCents += t.amount_cents
          if ((t.project || '').includes('房租')) windowRentCents += t.amount_cents
        }
      }
    }
  }

  const balanceCents = totalIncomeCents + totalTransferInCents - totalExpenseCents - totalTransferOutCents
  const monthsCounted = Math.max(1, activeMonths.size || monthsWindow)
  const allMonthlyAvgCents = Math.round(windowAllCents / monthsCounted)
  const dailyMonthlyAvgCents = Math.round((windowAllCents - windowRentCents) / monthsCounted)
  const allRunwayMonths = allMonthlyAvgCents > 0 ? Math.max(0, balanceCents / allMonthlyAvgCents) : null
  const dailyRunwayMonths = dailyMonthlyAvgCents > 0 ? Math.max(0, balanceCents / dailyMonthlyAvgCents) : null

  return {
    balanceCents,
    totalTransferInCents,
    totalExpenseCents,
    monthsCounted,
    allMonthlyAvgCents,
    dailyMonthlyAvgCents,
    allRunwayMonths,
    dailyRunwayMonths,
  }
}

export function groupIncomeByCategory(txInRange: Transaction[]): { name: string; value: number }[] {
  const map: Record<string, number> = {}
  txInRange
    .filter(t => !t.is_deleted && t.type === 'income')
    .forEach(t => {
      const k = t.category1 || '未分类'
      map[k] = (map[k] || 0) + t.amount_cents
    })
  return Object.entries(map)
    .map(([name, value]) => ({ name, value: value / 100 }))
    .sort((a, b) => b.value - a.value)
}
