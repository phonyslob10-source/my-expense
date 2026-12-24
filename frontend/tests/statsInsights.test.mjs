import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  computeCumulativeBalanceSeries,
  computeMonthlyTrend,
  computePayerBeneficiaryMatrix,
  computePeriodInsights,
  computeTopExpenses,
  groupIncomeByCategory,
  previousPeriodRange,
} from '../src/statsInsights.ts'

const tx = (id, date, member, type, amount_cents, overrides = {}) => ({
  id,
  project: id,
  date,
  member,
  type,
  category1: type === 'expense' ? '生活支出' : '工资',
  category2: null,
  amount_cents,
  note: null,
  created_at: `${date}T08:00:00.000Z`,
  updated_at: `${date}T08:00:00.000Z`,
  device_id: 'test',
  is_deleted: false,
  ...overrides,
})

const sample = [
  tx('nov-in', '2026-11-10', 'Jerry', 'income', 1000000),
  tx('nov-ex', '2026-11-15', 'Jerry', 'expense', 400000),
  tx('dec-in', '2026-12-10', 'Jerry', 'income', 1200000),
  tx('dec-ex-1', '2026-12-12', 'Flora', 'expense', 300000),
  tx('dec-ex-2', '2026-12-18', 'Jerry&Flora', 'expense', 200000),
  tx('dec-ex-3', '2026-12-20', 'Jerry', 'expense', 100000),
  tx('dec-del', '2026-12-21', 'Jerry', 'expense', 999999, { is_deleted: true }),
]

test('previousPeriodRange maps calendar month to previous calendar month', () => {
  assert.deepEqual(previousPeriodRange('2026-12-01', '2026-12-31'), { start: '2026-11-01', end: '2026-11-30' })
  assert.deepEqual(previousPeriodRange('2026-12-10', '2026-12-16'), { start: '2026-12-03', end: '2026-12-09' })
})

test('computePeriodInsights calculates savings rate, daily avg, projection, and MoM deltas', () => {
  const result = computePeriodInsights(sample, '2026-12-01', '2026-12-31', '2026-12-24')
  assert.equal(result.expense, 600000)
  assert.equal(result.income, 1200000)
  assert.equal(result.net, 600000)
  assert.equal(result.savingsRatePct, 50)
  assert.equal(result.elapsedDays, 24)
  assert.equal(result.totalDays, 31)
  assert.equal(result.dailyAvgExpense, 25000)
  assert.equal(result.projectedExpense, 775000)
  assert.equal(result.expenseDeltaPct, 50)
  assert.equal(result.incomeDeltaPct, 20)
  assert.equal(result.netDeltaPct, 0)
})

test('computeMonthlyTrend returns 6 months with accurate average monthly expense', () => {
  const { points, avgExpense } = computeMonthlyTrend(sample, '2026-12-31', 6)
  assert.equal(points.length, 6)
  assert.equal(points[4].month, '2026-11')
  assert.equal(points[4].expense, 4000)
  assert.equal(points[5].month, '2026-12')
  assert.equal(points[5].expense, 6000)
  assert.equal(points[5].income, 12000)
  assert.equal(points[5].net, 6000)
  assert.equal(avgExpense, 5000)
})

test('computeCumulativeBalanceSeries tracks cumulative net balance across months and filters by account', () => {
  const all = computeCumulativeBalanceSeries(sample, 'ALL', '2026-12-31', 3)
  assert.deepEqual(all.map(p => [p.month, p.balance]), [
    ['2026-10', 0],
    ['2026-11', 6000],
    ['2026-12', 12000],
  ])
  const joint = computeCumulativeBalanceSeries(sample, 'Jerry&Flora', '2026-12-31', 3)
  assert.deepEqual(joint.map(p => p.balance), [0, 0, -2000])
})

test('computeTopExpenses returns descending active expenses capped at limit', () => {
  const top = computeTopExpenses(sample.filter(t => t.date >= '2026-12-01'), 2)
  assert.deepEqual(top.map(t => t.id), ['dec-ex-1', 'dec-ex-2'])
})

test('computePayerBeneficiaryMatrix cross-tabulates payer accounts against FOR beneficiaries', () => {
  const rows = [
    tx('m1', '2026-12-01', 'Jerry', 'expense', 10000, { category2: 'FOR Jerry&Flora' }),
    tx('m2', '2026-12-02', 'Flora', 'expense', 20000, { category2: 'FOR Flora' }),
    tx('m3', '2026-12-03', 'Jerry&Flora', 'expense', 30000, { category2: 'FOR Jerry' }),
    tx('m4', '2026-12-04', 'Jerry', 'income', 50000, { category2: 'FOR Jerry' }),
  ]
  const m = computePayerBeneficiaryMatrix(rows, ['Flora', 'Jerry', 'Jerry&Flora'])
  assert.deepEqual(m.payers, ['Flora', 'Jerry', 'Jerry&Flora'])
  assert.deepEqual(m.beneficiaries, ['FOR Jerry', 'FOR Flora', 'FOR Jerry&Flora'])
  assert.equal(m.rowTotals.Jerry, 10000)
  assert.equal(m.rowTotals.Flora, 20000)
  assert.equal(m.rowTotals['Jerry&Flora'], 30000)
  assert.equal(m.colTotals['FOR Jerry'], 30000)
  assert.equal(m.grandTotal, 60000)
})

test('groupIncomeByCategory groups income rows descending and ignores expenses/deleted', () => {
  const grouped = groupIncomeByCategory([
    tx('i1', '2026-12-01', 'Jerry', 'income', 100000, { category1: '工资' }),
    tx('i2', '2026-12-02', 'Flora', 'income', 20000, { category1: '其他收入' }),
    tx('i3', '2026-12-03', 'Jerry', 'expense', 50000, { category1: '生活支出' }),
  ])
  assert.deepEqual(grouped, [
    { name: '工资', value: 1000 },
    { name: '其他收入', value: 200 },
  ])
})
