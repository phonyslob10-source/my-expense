import './setup.mjs'
import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, test } from 'node:test'
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import App from '../src/App.tsx'
import { db } from '../src/db.ts'
import {
  allowedCreateMembers,
  clearUserSession,
  resolveEditPermission,
  saveUserSession,
  txInvolvesJoint,
} from '../src/authPreferences.ts'
import { computeMonthlyTrend, computePeriodInsights } from '../src/statsInsights.ts'
import { today } from '../src/utils.ts'

const currentDate = today()
const stamp = `${currentDate}T08:00:00.000Z`

const members = [
  { id: 'm-jerry', name: 'Jerry', sort_order: 10, is_active: true, updated_at: stamp },
  { id: 'm-flora', name: 'Flora', sort_order: 20, is_active: true, updated_at: stamp },
  { id: 'm-joint', name: 'Jerry&Flora', sort_order: 30, is_active: true, updated_at: stamp },
]

const makeTx = (id, member, type, amount_cents, overrides = {}) => ({
  id,
  project: id,
  date: currentDate,
  member,
  to_member: null,
  type,
  category1: type === 'expense' ? '伙食支出' : type === 'income' ? '工资' : null,
  category2: null,
  amount_cents,
  note: null,
  created_at: stamp,
  updated_at: stamp,
  device_id: 'test-device',
  is_deleted: false,
  ...overrides,
})

beforeEach(async () => {
  await db.transaction('rw', [db.transactions, db.outbox, db.members, db.categories, db.budgets, db.approvals, db.budgetOutbox], async () => {
    await db.transactions.clear()
    await db.outbox.clear()
    await db.members.clear()
    await db.categories.clear()
    await db.budgets.clear()
    await db.approvals.clear()
    await db.budgetOutbox.clear()
    await db.members.bulkPut(members)
    await db.transactions.bulkPut([
      makeTx('jerry-exp', 'Jerry', 'expense', 10000),
      makeTx('flora-exp', 'Flora', 'expense', 25000),
      makeTx('joint-exp', 'Jerry&Flora', 'expense', 40000),
    ])
  })
  localStorage.clear()
  clearUserSession()
})

afterEach(() => cleanup())
after(async () => { db.close() })

test('permission helpers enforce self-direct, joint-approval, and partner-locked rules', () => {
  assert.equal(txInvolvesJoint('Jerry&Flora', null), true)
  assert.equal(txInvolvesJoint('Jerry', 'Jerry&Flora'), true)
  assert.equal(txInvolvesJoint('Jerry', 'Flora'), false)

  assert.equal(resolveEditPermission({ member: 'Jerry', to_member: null }, 'Jerry', false, true), 'direct')
  assert.equal(resolveEditPermission({ member: 'Flora', to_member: null }, 'Jerry', false, true), 'locked')
  assert.equal(resolveEditPermission({ member: 'Jerry&Flora', to_member: null }, 'Jerry', false, true), 'approval')
  assert.equal(resolveEditPermission({ member: 'Jerry', to_member: 'Jerry&Flora' }, 'Jerry', false, true), 'approval')
  assert.equal(resolveEditPermission({ member: 'Flora', to_member: null }, null, false, true), 'login_required')
  assert.equal(resolveEditPermission({ member: 'Flora', to_member: null }, 'Jerry', true, true), 'direct')

  assert.deepEqual(allowedCreateMembers(['Jerry', 'Flora', 'Jerry&Flora'], 'Jerry', false), ['Jerry', 'Jerry&Flora'])
  assert.deepEqual(allowedCreateMembers(['Jerry', 'Flora', 'Jerry&Flora'], 'Flora', false), ['Flora', 'Jerry&Flora'])
  assert.deepEqual(allowedCreateMembers(['Jerry', 'Flora', 'Jerry&Flora'], 'Jerry', true), ['Jerry', 'Flora', 'Jerry&Flora'])
})

test('stats insights support member filtering while excluding transfers', () => {
  const rows = [
    makeTx('j-in', 'Jerry', 'income', 100000, { date: '2026-12-01' }),
    makeTx('j-ex', 'Jerry', 'expense', 20000, { date: '2026-12-02' }),
    makeTx('f-ex', 'Flora', 'expense', 50000, { date: '2026-12-03' }),
    makeTx('j-tr', 'Jerry', 'transfer', 30000, { date: '2026-12-04', to_member: 'Jerry&Flora' }),
  ]
  const jerryInsights = computePeriodInsights(rows, '2026-12-01', '2026-12-31', '2026-12-25', 'Jerry')
  assert.equal(jerryInsights.income, 100000)
  assert.equal(jerryInsights.expense, 20000)
  assert.equal(jerryInsights.net, 80000)

  const floraTrend = computeMonthlyTrend(rows, '2026-12-31', 3, 'Flora')
  assert.equal(floraTrend.points[2].expense, 500)
  assert.equal(floraTrend.points[2].income, 0)
})

test('StatsPage defaults to logged-in user account and switches KPIs across accounts', async () => {
  saveUserSession('Jerry', 'demo-token-jerry')
  render(React.createElement(App))
  await screen.findByText('jerry-exp')

  fireEvent.click(screen.getByRole('button', { name: /统计/ }))
  const bar = screen.getByRole('group', { name: '统计账户筛选' })
  const jerryBtn = bar.querySelector('button.selected')
  assert.equal(jerryBtn?.textContent, 'Jerry')
  assert.match(document.querySelector('.kpi-expense')?.textContent || '', /-¥100\.00/)

  fireEvent.click(screen.getByRole('button', { name: 'Flora' }))
  await waitFor(() => {
    assert.match(document.querySelector('.kpi-expense')?.textContent || '', /-¥250\.00/)
  })

  fireEvent.click(screen.getByRole('button', { name: '全部账户' }))
  await waitFor(() => {
    assert.match(document.querySelector('.kpi-expense')?.textContent || '', /-¥750\.00/)
  })
})

test('logged-in Jerry sees Flora records as read-only and joint edits show approval notice', async () => {
  saveUserSession('Jerry', 'demo-token-jerry')
  render(React.createElement(App))
  await screen.findByText('flora-exp')

  // Open Flora's record -> locked
  fireEvent.click(screen.getByRole('button', { name: /^flora-exp/ }))
  assert.ok(screen.getByRole('heading', { name: '查看记录' }))
  assert.ok(screen.getByText(/这是 Flora 的个人账户记录/))
  assert.equal(screen.getByRole('button', { name: '仅限本人修改' }).disabled, true)

  // Return and open Jerry&Flora record -> approval banner & button
  fireEvent.click(screen.getAllByRole('button', { name: '返回' })[0])
  fireEvent.click(screen.getByRole('button', { name: /^joint-exp/ }))
  assert.ok(screen.getByText(/涉及共同账户 Jerry&Flora/))
  assert.ok(screen.getByRole('button', { name: '提交修改审批' }))
  assert.ok(screen.getByRole('button', { name: '申请删除' }))
})

test('home approval banner opens ApprovalsSheet with batch selection controls', async () => {
  saveUserSession('Flora', 'demo-token-flora')
  await db.approvals.bulkPut([
    {
      id: 'app-1',
      action: 'create',
      target_tx_id: 'new-joint-1',
      payload: makeTx('new-joint-1', 'Jerry&Flora', 'expense', 36000, { project: '超市采购' }),
      before: null,
      requested_by: 'Jerry',
      approver: 'Flora',
      status: 'pending',
      created_at: stamp,
    },
    {
      id: 'app-2',
      action: 'create',
      target_tx_id: 'new-joint-2',
      payload: makeTx('new-joint-2', 'Jerry&Flora', 'expense', 12000, { project: '家庭宽带' }),
      before: null,
      requested_by: 'Jerry',
      approver: 'Flora',
      status: 'pending',
      created_at: stamp,
    },
  ])
  render(React.createElement(App))
  const banner = await screen.findByRole('button', { name: /有 2 笔共同账户变更待你审批/ })
  fireEvent.click(banner)
  assert.ok(screen.getByRole('dialog', { name: '共同账户审批中心' }))
  assert.ok(screen.getByText('超市采购'))
  assert.ok(screen.getByText('家庭宽带'))
  fireEvent.click(screen.getByLabelText('全选 (2)'))
  assert.ok(screen.getByRole('button', { name: '批量通过 (2)' }))
  assert.ok(screen.getByRole('button', { name: '批量驳回 (2)' }))
})
