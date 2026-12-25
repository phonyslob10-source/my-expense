import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  computeCumulativeBalanceSeries,
  computeJointCockpitMetrics,
  computeJointShare,
  computeMonthlyPersonalCompare,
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

test('computeJointShare conserves exact cents under default 5:4 split', () => {
  const j = computeJointShare(100, 'Jerry')
  const f = computeJointShare(100, 'Flora')
  assert.deepEqual(j, { cents: 56, label: '5/9' })
  assert.deepEqual(f, { cents: 44, label: '4/9' })
  assert.equal(j.cents + f.cents, 100)
  assert.equal(computeJointShare(1, 'Jerry').cents + computeJointShare(1, 'Flora').cents, 1)
  assert.equal(computeJointShare(100, 'Jerry&Flora'), null)
  assert.equal(computeJointShare(100, 'Other'), null)
})

test('computePeriodInsights attributes joint expenses 5:4 to personal savings rate and ignores transfers', () => {
  const rows = [
    tx('j-in', '2026-12-10', 'Jerry', 'income', 8106700),
    tx('j-ex', '2026-12-12', 'Jerry', 'expense', 1286366),
    tx('j-tr', '2026-12-15', 'Jerry', 'transfer', 2563939, { to_member: 'Jerry&Flora' }),
    tx('f-in', '2026-12-10', 'Flora', 'income', 8132515),
    tx('f-ex', '2026-12-12', 'Flora', 'expense', 2902315),
    tx('f-tr', '2026-12-22', 'Flora', 'transfer', 2050925, { to_member: 'Jerry&Flora' }),
    tx('jf-ex', '2026-12-14', 'Jerry&Flora', 'expense', 4149864),
  ]

  const all = computePeriodInsights(rows, '2026-12-01', '2026-12-31', '2026-12-25', 'ALL')
  const jerry = computePeriodInsights(rows, '2026-12-01', '2026-12-31', '2026-12-25', 'Jerry')
  const flora = computePeriodInsights(rows, '2026-12-01', '2026-12-31', '2026-12-25', 'Flora')
  const joint = computePeriodInsights(rows, '2026-12-01', '2026-12-31', '2026-12-25', 'Jerry&Flora')

  // Personal expense/income/net cards stay strictly on own account
  assert.equal(jerry.expense, 1286366)
  assert.equal(flora.expense, 2902315)
  // Attributed savings rate follows Scheme A (5:4)
  assert.equal(jerry.savingsAttributedJointExpense, 2305480)
  assert.equal(jerry.savingsShareLabel, '5/9')
  assert.equal(jerry.savingsRatePct, 55.7)
  assert.equal(flora.savingsAttributedJointExpense, 1844384)
  assert.equal(flora.savingsShareLabel, '4/9')
  assert.equal(flora.savingsRatePct, 41.6)
  // Conservation check: Jerry + Flora attributed net === ALL net
  assert.equal(jerry.savingsAttributedNet + flora.savingsAttributedNet, all.net)
  assert.equal(all.savingsRatePct, 48.7)
  assert.equal(all.savingsAttributedJointExpense, 0)
  assert.equal(all.savingsShareLabel, null)
  // Joint account has no income -> null savings rate
  assert.equal(joint.isJointAccount, true)
  assert.equal(joint.savingsRatePct, null)
  assert.equal(joint.savingsAttributedJointExpense, 0)

  // Monthly trend aligns expense, net, and savingsRatePct under Scheme 1
  const jerryTrend = computeMonthlyTrend(rows, '2026-12-31', 2, 'Jerry')
  const floraTrend = computeMonthlyTrend(rows, '2026-12-31', 2, 'Flora')
  const jointTrend = computeMonthlyTrend(rows, '2026-12-31', 2, 'Jerry&Flora')
  assert.equal(jerryTrend.points[1].expense, 35918)
  assert.equal(jerryTrend.points[1].net, 81067 - 35918)
  assert.equal(jerryTrend.points[1].savingsRatePct, jerry.savingsRatePct)
  assert.equal(floraTrend.points[1].expense, 47467)
  assert.equal(floraTrend.points[1].net, 81325 - 47467)
  assert.equal(floraTrend.points[1].savingsRatePct, flora.savingsRatePct)
  assert.equal(jointTrend.points[1].savingsRatePct, null)
  assert.equal(jerryTrend.avgExpense, 35918)
  assert.equal(floraTrend.avgExpense, 47467)

  // Monthly personal compare excludes joint account and transfers
  const cmp = computeMonthlyPersonalCompare(rows, '2026-12-31', 2)
  assert.equal(cmp.rows[0].month, '2026-12')
  assert.equal(cmp.rows[0].flora, 2902315)
  assert.equal(cmp.rows[0].jerry, 1286366)
  assert.equal(cmp.rows[0].diff, 2902315 - 1286366)
  assert.equal(cmp.totalFlora, 2902315)
  assert.equal(cmp.totalJerry, 1286366)
  assert.equal(cmp.totalDiff, 2902315 - 1286366)
})

test('computePeriodInsights computes attributed netDeltaPct across periods', () => {
  const rows = [
    tx('nov-in', '2026-11-10', 'Jerry', 'income', 1000000),
    tx('nov-ex', '2026-11-12', 'Jerry', 'expense', 200000),
    tx('nov-jf', '2026-11-15', 'Jerry&Flora', 'expense', 360000), // Jerry 5/9 = 200000 -> net = 600000
    tx('dec-in', '2026-12-10', 'Jerry', 'income', 1000000),
    tx('dec-ex', '2026-12-12', 'Jerry', 'expense', 200000),
    tx('dec-jf', '2026-12-15', 'Jerry&Flora', 'expense', 900000), // Jerry 5/9 = 500000 -> net = 300000
  ]
  const res = computePeriodInsights(rows, '2026-12-01', '2026-12-31', '2026-12-25', 'Jerry')
  assert.equal(res.savingsAttributedNet, 300000)
  assert.equal(res.netDeltaPct, -50)

  // Configurable split ratio (3:2) updates both overview and monthly trend
  const custom = computePeriodInsights(rows, '2026-12-01', '2026-12-31', '2026-12-25', 'Jerry', { Jerry: 3, Flora: 2 })
  assert.equal(custom.savingsAttributedJointExpense, 540000)
  assert.equal(custom.savingsShareLabel, '3/5')
  assert.equal(custom.savingsAttributedNet, 260000)
  const customTrend = computeMonthlyTrend(rows, '2026-12-31', 2, 'Jerry', { Jerry: 3, Flora: 2 })
  assert.equal(customTrend.points[1].expense, 7400)
  assert.equal(customTrend.points[1].net, 2600)
})

test('computeJointCockpitMetrics separates rent pulses from daily runway accurately', () => {
  const rows = [
    tx('tr-1', '2026-07-01', 'Jerry', 'transfer', 2563939, { to_member: 'Jerry&Flora' }),
    tx('tr-2', '2026-07-01', 'Flora', 'transfer', 2050925, { to_member: 'Jerry&Flora' }),
    tx('jf-06', '2026-06-25', 'Jerry&Flora', 'expense', 250000, { project: '电动车' }),
    tx('jf-07', '2026-07-10', 'Jerry&Flora', 'expense', 184600, { project: '买菜' }),
    tx('jf-08', '2026-08-10', 'Jerry&Flora', 'expense', 449258, { project: '日用' }),
    tx('jf-08r', '2026-08-21', 'Jerry&Flora', 'expense', 200000, { project: '房租押金垫付' }),
    tx('jf-09', '2026-09-10', 'Jerry&Flora', 'expense', 90740, { project: '吃饭' }),
    tx('jf-09r', '2026-09-17', 'Jerry&Flora', 'expense', 980000, { project: '房租' }),
    tx('jf-10', '2026-10-10', 'Jerry&Flora', 'expense', 224950, { project: '买菜' }),
    tx('jf-10r', '2026-10-24', 'Jerry&Flora', 'expense', 200000, { project: '房租垫付' }),
    tx('jf-11', '2026-11-10', 'Jerry&Flora', 'expense', 112316, { project: '水电气' }),
    tx('jf-12', '2026-12-10', 'Jerry&Flora', 'expense', 278000, { project: '聚餐' }),
    tx('jf-12r', '2026-12-14', 'Jerry&Flora', 'expense', 1180000, { project: '房租' }),
  ]
  const m = computeJointCockpitMetrics(rows, '2026-12-31', 6)
  assert.equal(m.balanceCents, 465000)
  assert.equal(m.monthsCounted, 6)
  assert.equal(m.allMonthlyAvgCents, 649977)
  assert.equal(m.dailyMonthlyAvgCents, 223311)
  assert.equal(Math.round(m.allRunwayMonths * 10) / 10, 0.7)
  assert.equal(Math.round(m.dailyRunwayMonths * 10) / 10, 2.1)
})
