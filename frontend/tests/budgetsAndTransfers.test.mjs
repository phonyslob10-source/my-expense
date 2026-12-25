import './setup.mjs'
import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, test } from 'node:test'
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import App from '../src/App.tsx'
import { db } from '../src/db.ts'
import { saveBudgetsLocally, syncTransactionBatch } from '../src/transactionStore.ts'
import { accountBalancesMap, balancesAfterTransactions } from '../src/accountBalances.ts'
import { filterBills } from '../src/billFilters.ts'
import {
  computeBudgetDashboard,
  computeRecentAverages,
  resolveBudgetStatus,
} from '../src/budgetInsights.ts'
import {
  computeCumulativeBalanceSeries,
  computeMonthlyTrend,
  computePayerBeneficiaryMatrix,
  computePeriodInsights,
  computeTopExpenses,
  groupIncomeByCategory,
} from '../src/statsInsights.ts'
import { centsToInputString, parseYuanToCents, signedYuan, today } from '../src/utils.ts'
import { THEME_KEY, readTheme } from '../src/themePreferences.ts'

const currentDate = today()
const currentYm = currentDate.slice(0, 7)
const stamp = `${currentDate}T08:00:00.000Z`

const members = [
  { id: 'm-jerry', name: 'Jerry', sort_order: 10, is_active: true, updated_at: stamp },
  { id: 'm-flora', name: 'Flora', sort_order: 20, is_active: true, updated_at: stamp },
  { id: 'm-joint', name: 'Jerry&Flora', sort_order: 30, is_active: true, updated_at: stamp },
]

const categories = [
  { id: 'c-food', type: 'expense_category1', name: '伙食支出', sort_order: 10, is_active: true, updated_at: stamp },
  { id: 'c-life', type: 'expense_category1', name: '生活支出', sort_order: 20, is_active: true, updated_at: stamp },
  { id: 'c-for-j', type: 'expense_category2', name: 'FOR Jerry', sort_order: 10, is_active: true, updated_at: stamp },
  { id: 'c-salary', type: 'income_category', name: '工资', sort_order: 10, is_active: true, updated_at: stamp },
]

const makeTx = (id, member, type, amount_cents, overrides = {}) => ({
  id,
  project: id,
  date: currentDate,
  member,
  to_member: null,
  type,
  category1: type === 'expense' ? '伙食支出' : type === 'income' ? '工资' : null,
  category2: type === 'expense' ? 'FOR Jerry' : null,
  amount_cents,
  note: null,
  created_at: stamp,
  updated_at: stamp,
  device_id: 'test-device',
  is_deleted: false,
  ...overrides,
})

beforeEach(async () => {
  await db.transaction('rw', db.transactions, db.outbox, db.members, db.categories, db.budgets, db.budgetOutbox, async () => {
    await db.transactions.clear()
    await db.outbox.clear()
    await db.members.clear()
    await db.categories.clear()
    await db.budgets.clear()
    await db.budgetOutbox.clear()
    await db.members.bulkPut(members)
    await db.categories.bulkPut(categories)
  })
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
})

afterEach(() => cleanup())
after(async () => { db.close() })

test('parseYuanToCents avoids floating point bugs and rejects malformed inputs', () => {
  assert.equal(parseYuanToCents('19.99'), 1999)
  assert.equal(parseYuanToCents('100.5'), 10050)
  assert.equal(parseYuanToCents('¥1,234.56'), 123456)
  assert.equal(parseYuanToCents('0'), 0)
  assert.equal(parseYuanToCents(''), null)
  assert.equal(parseYuanToCents('-10'), null)
  assert.equal(parseYuanToCents('12.345'), null)
  assert.equal(parseYuanToCents('abc'), null)
  assert.equal(centsToInputString(1999), '19.99')
  assert.equal(centsToInputString(10050), '100.5')
  assert.equal(centsToInputString(10000), '100')
  assert.equal(signedYuan(50000, 'transfer'), '¥500.00')
})

test('transfers move funds between accounts while staying neutral to stats and total balance', () => {
  const rows = [
    makeTx('t1', 'Jerry', 'income', 100000, { date: '2026-12-01', created_at: '2026-12-01T01:00:00Z' }),
    makeTx('t2', 'Jerry', 'transfer', 40000, { date: '2026-12-02', created_at: '2026-12-02T01:00:00Z', to_member: 'Jerry&Flora', category1: null, category2: null }),
    makeTx('t3', 'Jerry&Flora', 'expense', 15000, { date: '2026-12-03', created_at: '2026-12-03T01:00:00Z' }),
  ]

  const map = accountBalancesMap(rows)
  assert.equal(map.get('Jerry'), 60000)
  assert.equal(map.get('Jerry&Flora'), 25000)

  const after = balancesAfterTransactions(rows)
  assert.equal(after.get('t2'), 60000)
  assert.equal(after.get('t3'), 25000)

  const insights = computePeriodInsights(rows, '2026-12-01', '2026-12-31', '2026-12-24')
  assert.equal(insights.expense, 15000)
  assert.equal(insights.income, 100000)
  assert.equal(insights.net, 85000)

  const trend = computeMonthlyTrend(rows, '2026-12-31', 3)
  assert.equal(trend.points[2].expense, 150)
  assert.equal(trend.points[2].income, 1000)

  const allCurve = computeCumulativeBalanceSeries(rows, 'ALL', '2026-12-31', 2)
  assert.equal(allCurve[1].balance, 850)
  const jerryCurve = computeCumulativeBalanceSeries(rows, 'Jerry', '2026-12-31', 2)
  assert.equal(jerryCurve[1].balance, 600)
  const jointCurve = computeCumulativeBalanceSeries(rows, 'Jerry&Flora', '2026-12-31', 2)
  assert.equal(jointCurve[1].balance, 250)

  assert.equal(computeTopExpenses(rows, 5).length, 1)
  assert.equal(computePayerBeneficiaryMatrix(rows, ['Jerry', 'Jerry&Flora']).grandTotal, 15000)
  assert.deepEqual(groupIncomeByCategory(rows), [{ name: '工资', value: 1000 }])

  // Bill filter matches both outgoing and incoming accounts on transfers and supports date range.
  const all = { q: '', type: '', member: '', category1: '', category2: '', sort: 'date' }
  assert.deepEqual(filterBills(rows, { ...all, member: 'Jerry&Flora' }).map(t => t.id), ['t3', 't2'])
  assert.deepEqual(filterBills(rows, { ...all, type: 'transfer' }).map(t => t.id), ['t2'])
  assert.deepEqual(filterBills(rows, { ...all, start: '2026-12-02', end: '2026-12-02' }).map(t => t.id), ['t2'])
})

test('budget insights compute status, pace delta, averages, reconciliation diff, and 6-month history', () => {
  assert.equal(resolveBudgetStatus(50000, 100000, 15, 30).status, 'ok')
  assert.equal(resolveBudgetStatus(85000, 100000, 20, 30).status, 'warn')
  assert.equal(resolveBudgetStatus(110000, 100000, 20, 30).status, 'over')
  // Pace alert: 50% spent in first 20% of month (+30% ahead of pace) triggers warn.
  assert.equal(resolveBudgetStatus(50000, 100000, 6, 30).status, 'warn')

  const txs = [
    makeTx('sep', 'Jerry', 'expense', 300000, { date: '2026-09-10', category1: '伙食支出' }),
    makeTx('oct', 'Jerry', 'expense', 360000, { date: '2026-10-10', category1: '伙食支出' }),
    makeTx('nov', 'Flora', 'expense', 420000, { date: '2026-11-10', category1: '生活支出' }),
    makeTx('dec1', 'Jerry', 'expense', 240000, { date: '2026-12-05', category1: '伙食支出' }),
    makeTx('dec2', 'Flora', 'expense', 120000, { date: '2026-12-10', category1: '生活支出' }),
    makeTx('dec-tr', 'Jerry', 'transfer', 999999, { date: '2026-12-12', to_member: 'Jerry&Flora', category1: null, category2: null }),
  ]

  const avg = computeRecentAverages(txs, '2026-12-20', 3)
  assert.equal(avg.monthsUsed, 3)
  assert.equal(avg.totalCents, 360000)
  assert.equal(avg.byCategory['伙食支出'], 220000)

  const budgets = [
    { id: 'b-jerry-total', scope_type: 'member', scope_key: 'Jerry', amount_cents: 250000, updated_at: stamp },
    { id: 'b-flora-total', scope_type: 'member', scope_key: 'Flora', amount_cents: 150000, updated_at: stamp },
    { id: 'b-j-food', scope_type: 'category1', scope_key: 'Jerry::伙食支出', amount_cents: 200000, updated_at: stamp },
    { id: 'b-f-life', scope_type: 'category1', scope_key: 'Flora::生活支出', amount_cents: 250000, updated_at: stamp },
  ]
  // ALL scope has NO combined household budget — only the 3 independent account cards.
  const allDash = computeBudgetDashboard(txs, budgets, categories, members, '2026-12-31', '2026-12-20', 'ALL')
  assert.equal(allDash.totalBudgetCents, 0)
  assert.equal(allDash.totalMetrics, null)
  assert.equal(allDash.categoryRows.length, 0)
  assert.equal(allDash.memberRows.length, 3)
  assert.equal(allDash.memberRows.find(r => r.scopeKey === 'Jerry')?.budgetCents, 250000)
  assert.equal(allDash.memberRows.find(r => r.scopeKey === 'Flora')?.budgetCents, 150000)
  assert.equal(allDash.memberRows.find(r => r.scopeKey === 'Jerry&Flora')?.budgetCents, 0)
  assert.equal(allDash.warnCount, 2) // Jerry 96% + Flora 80%
  assert.equal(allDash.history.length, 0)

  // Personal account scope has full category budgets + 6-month history!
  const jerryDash = computeBudgetDashboard(txs, budgets, categories, members, '2026-12-31', '2026-12-20', 'Jerry')
  assert.equal(jerryDash.totalBudgetCents, 250000)
  assert.equal(jerryDash.totalSpentCents, 240000)
  assert.equal(jerryDash.categoryRows.length, 1)
  assert.equal(jerryDash.categoryRows[0].label, '伙食支出')
  assert.equal(jerryDash.categoryRows[0].budgetCents, 200000)
  assert.equal(jerryDash.categoryRows[0].spentCents, 240000)
  assert.equal(jerryDash.overCount, 1)
  assert.equal(jerryDash.history.length, 6)
  assert.equal(jerryDash.history[5].pct, 96)
})

test('budget sync queue preserves newer local removal (amount_cents=0) during stale server response', async () => {
  const b1 = { id: 'b-total', scope_type: 'total', scope_key: 'ALL', amount_cents: 800000, updated_at: '2026-12-24T01:00:00.000Z' }
  const bCleared = { ...b1, amount_cents: 0, updated_at: '2026-12-24T02:00:00.000Z' }
  await saveBudgetsLocally([b1])
  await syncTransactionBatch(async (txChanges, budgetChanges) => {
    assert.equal(txChanges.length, 0)
    assert.equal(budgetChanges.length, 1)
    await saveBudgetsLocally([bCleared])
    return { transactions: [], categories, members, budgets: [b1] }
  })
  assert.equal((await db.budgets.get('b-total')).amount_cents, 0)
  assert.equal(await db.budgetOutbox.count(), 1)
})

test('AddPage clears residual categories when switching types and prevents duplicate submit', async () => {
  render(React.createElement(App))
  await screen.findByText('全部账户')
  fireEvent.click(screen.getByRole('button', { name: /记一笔/ }))

  fireEvent.change(screen.getByRole('combobox', { name: '分类1' }), { target: { value: '伙食支出' } })
  fireEvent.change(screen.getByRole('combobox', { name: '分类2' }), { target: { value: 'FOR Jerry' } })

  // Switch to income -> expense categories cleared cleanly.
  fireEvent.click(screen.getByRole('button', { name: '收入' }))
  assert.equal(screen.getByRole('combobox', { name: '收入分类' }).value, '')
  assert.equal(screen.queryByRole('combobox', { name: '分类2' }), null)

  // Switch to transfer -> record transfer and ensure double click creates only 1 row.
  fireEvent.click(screen.getByRole('button', { name: '转账' }))
  fireEvent.change(screen.getByRole('textbox', { name: '金额' }), { target: { value: '19.99' } })
  fireEvent.change(screen.getByRole('textbox', { name: '转账说明' }), { target: { value: '存共同账户' } })
  fireEvent.change(screen.getByRole('combobox', { name: '转入账户' }), { target: { value: 'Jerry&Flora' } })

  const saveBtn = screen.getByRole('button', { name: '保存' })
  fireEvent.click(saveBtn)
  fireEvent.click(saveBtn)

  await screen.findByText('存共同账户')
  const saved = await db.transactions.toArray()
  assert.equal(saved.length, 1)
  assert.equal(saved[0].type, 'transfer')
  assert.equal(saved[0].to_member, 'Jerry&Flora')
  assert.equal(saved[0].category1, null)
  assert.equal(saved[0].category2, null)
  assert.equal(saved[0].amount_cents, 1999)
})

test('StatsPage quick-range, admin-only budget editor save, sub-page detail, and theme toggle work end to end', async () => {
  await db.transactions.put(makeTx('cur-exp', 'Jerry', 'expense', 250000, { category1: '伙食支出' }))
  // Non-admin cannot open BudgetEditor.
  const app1 = render(React.createElement(App))
  await screen.findByText('cur-exp')
  assert.equal(screen.queryByRole('button', { name: /配置预算/ }), null)
  assert.ok(screen.getByText('管理员管理'))
  app1.unmount()

  // Admin can configure budgets and jump into the deep stats sub-page.
  localStorage.setItem('expense-admin-token', 'test-admin-token')
  render(React.createElement(App))
  await screen.findByText('cur-exp')

  // Open BudgetEditor from HomePage CTA as admin (per-account editor, no summary tab!).
  fireEvent.click(screen.getByRole('button', { name: /配置预算/ }))
  assert.ok(screen.getByRole('dialog', { name: '编辑月度预算' }))
  assert.equal(screen.queryByRole('tab', { name: '汇总' }), null)
  fireEvent.change(screen.getByRole('textbox', { name: 'Jerry总预算' }), { target: { value: '5000' } })
  fireEvent.change(screen.getByRole('textbox', { name: 'Jerry伙食支出预算' }), { target: { value: '2000' } })
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  await screen.findByText(`${Number(currentYm.slice(0, 4))}年${Number(currentYm.slice(5, 7))}月各账户预算`)
  await waitFor(async () => {
    const all = await db.budgets.toArray()
    assert.equal(all.find(b => b.scope_type === 'member' && b.scope_key === 'Jerry')?.amount_cents, 500000)
    assert.equal(all.find(b => b.scope_type === 'category1' && b.scope_key === 'Jerry::伙食支出')?.amount_cents, 200000)
  })

  // StatsPage ALL shows 3 independent account budget cards and quick range 上月/本月/今年.
  fireEvent.click(screen.getByRole('button', { name: /统计/ }))
  assert.ok(screen.getByRole('group', { name: '快速设置时间范围' }))
  assert.ok(screen.getByRole('button', { name: '上月' }))
  assert.equal(screen.queryByRole('button', { name: '本周' }), null)
  assert.ok(screen.getByText('各账户月度预算'))
  fireEvent.click(screen.getByRole('button', { name: /Jerry.*2,500\.00/ }))
  assert.ok(screen.getByText('Jerry 月度预算中心'))
  fireEvent.click(screen.getByRole('button', { name: /收支与结余趋势/ }))
  assert.ok(screen.getByRole('heading', { name: '收支与结余趋势' }))
  assert.ok(screen.getByText('月度收支趋势'))
  assert.ok(screen.getByText('累计总余额曲线'))
  assert.equal(screen.queryByText('大额支出 Top 5'), null)
  fireEvent.click(screen.getByRole('button', { name: '返回统计概览' }))
  assert.ok(screen.getByText('Jerry 月度预算中心'))
  fireEvent.click(screen.getByRole('button', { name: /对比与分担/ }))
  assert.ok(screen.getByText('月度个人支出对比'))
  assert.ok(screen.getByRole('button', { name: /点击补充本月主要原因/ }))
  fireEvent.click(screen.getByRole('button', { name: '返回统计概览' }))
  fireEvent.click(screen.getByRole('button', { name: /总资产分布/ }))
  assert.ok(screen.getByRole('heading', { name: '总资产分布' }))
  assert.ok(screen.getByText('全家庭总净资产'))
  assert.ok(screen.getByText('公积金自动记账'))

  // Theme toggle persists and sets data-theme.
  fireEvent.click(screen.getByRole('button', { name: /设置/ }))
  fireEvent.click(screen.getByRole('button', { name: '深色' }))
  assert.equal(document.documentElement.getAttribute('data-theme'), 'dark')
  assert.equal(localStorage.getItem(THEME_KEY), 'dark')
  assert.equal(readTheme(), 'dark')
})
