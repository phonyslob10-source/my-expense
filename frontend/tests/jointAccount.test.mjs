import './setup.mjs'
import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, test } from 'node:test'
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import App from '../src/App.tsx'
import { db } from '../src/db.ts'
import { orderHomeAccounts } from '../src/accountLayout.ts'
import { signedYuan, today, yuan } from '../src/utils.ts'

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
  type,
  category1: null,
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
  await db.transaction('rw', db.transactions, db.outbox, db.members, db.categories, async () => {
    await db.transactions.clear()
    await db.outbox.clear()
    await db.members.clear()
    await db.categories.clear()
    await db.members.bulkPut(members)
    await db.transactions.bulkPut([
      makeTx('jerry-in', 'Jerry', 'income', 100000, { created_at: `${currentDate}T01:00:00.000Z` }),
      makeTx('flora-out', 'Flora', 'expense', 20000, { created_at: `${currentDate}T02:00:00.000Z` }),
      makeTx('joint-in', 'Jerry&Flora', 'income', 50000, { created_at: `${currentDate}T03:00:00.000Z` }),
      makeTx('joint-out', 'Jerry&Flora', 'expense', 15000, { created_at: `${currentDate}T04:00:00.000Z` }),
    ])
  })
  localStorage.clear()
})

afterEach(() => cleanup())
after(async () => { db.close() })

test('orderHomeAccounts always places Jerry&Flora in joint regardless of sort_order or spacing', () => {
  const result = orderHomeAccounts([
    { id: '1', name: 'Jerry & Flora', sort_order: 1, is_active: true, updated_at: stamp },
    { id: '2', name: 'Flora', sort_order: 20, is_active: true, updated_at: stamp },
    { id: '3', name: 'Jerry', sort_order: 10, is_active: true, updated_at: stamp },
    { id: '4', name: 'Old', sort_order: 5, is_active: false, updated_at: stamp },
  ])
  assert.deepEqual(result.primary.map(m => m.name), ['Jerry', 'Flora'])
  assert.deepEqual(result.joint.map(m => m.name), ['Jerry & Flora'])
})

test('homepage shows Jerry&Flora on a separate full-width row with independent figures', async () => {
  render(React.createElement(App))
  await screen.findByText('joint-out')

  const cards = Array.from(document.querySelectorAll('.account-grid .account-card'))
  assert.deepEqual(cards.map(el => el.getAttribute('data-account')), ['Jerry', 'Flora', 'Jerry&Flora'])
  assert.equal(cards[0].classList.contains('account-card-full'), false)
  assert.equal(cards[1].classList.contains('account-card-full'), false)
  assert.equal(cards[2].classList.contains('account-card-full'), true)
  assert.equal(cards[2].querySelectorAll('.account-metrics > div').length, 3)

  assert.match(cards[0].textContent, /\+¥1,000\.00/)
  assert.match(cards[1].textContent, /-¥200\.00/)
  assert.doesNotMatch(cards[0].textContent, /-¥0\.00/)
  assert.match(cards[2].textContent, /共同账户/)
  assert.match(cards[2].textContent, /\+¥350\.00/)
  assert.match(cards[2].textContent, /-¥150\.00/)
  assert.match(cards[2].textContent, /\+¥500\.00/)

  const hero = document.querySelector('.hero-card')
  const heroTiles = hero.querySelectorAll('.hero-metrics > div')
  assert.equal(heroTiles.length, 3)
  assert.match(hero.textContent, /全部账户/)
  assert.match(hero.textContent, /本月结余 \+¥1,150\.00/)
  assert.match(heroTiles[0].textContent, /总余额\+¥1,150\.00/)
  assert.match(heroTiles[1].textContent, /本月支出-¥350\.00/)
  assert.match(heroTiles[2].textContent, /本月收入\+¥1,500\.00/)

  const jointRow = screen.getByRole('button', { name: /^joint-out/ })
  assert.match(jointRow.textContent, /本笔后余额 ¥350\.00/)
  const floraRow = screen.getByRole('button', { name: /^flora-out/ })
  assert.match(floraRow.textContent, /本笔后余额 -¥200\.00/)

  // Only one primary "记一笔" action remains (the bottom FAB).
  assert.equal(screen.getAllByRole('button', { name: /记一笔/ }).length, 1)
  fireEvent.click(screen.getByRole('button', { name: /记一笔/ }))
  const accountSelect = screen.getByRole('combobox', { name: '账户' })
  assert.deepEqual(Array.from(accountSelect.querySelectorAll('option')).map(o => o.textContent), ['Jerry', 'Flora', 'Jerry&Flora'])

  fireEvent.click(screen.getByRole('button', { name: /账单/ }))
  fireEvent.click(screen.getByRole('button', { name: /^筛选/ }))
  const billMemberSelect = screen.getByRole('combobox', { name: '账户筛选' })
  assert.deepEqual(Array.from(billMemberSelect.querySelectorAll('option')).map(o => o.textContent), ['全部账户', 'Jerry', 'Flora', 'Jerry&Flora'])
})

test('yuan and signedYuan format negative balances and zero amounts cleanly', () => {
  assert.equal(yuan(-20000), '-¥200.00')
  assert.equal(yuan(-0), '¥0.00')
  assert.equal(signedYuan(0, 'expense'), '¥0.00')
  assert.equal(signedYuan(0, 'income'), '¥0.00')
  assert.equal(signedYuan(0, 'balance'), '¥0.00')
  assert.equal(signedYuan(1200, 'expense'), '-¥12.00')
  assert.equal(signedYuan(1200, 'income'), '+¥12.00')
  assert.equal(signedYuan(-1200, 'balance'), '-¥12.00')
})

test('hero card total balance includes prior months while monthly figures stay current-month only', async () => {
  await db.transactions.put(makeTx('prior-in', 'Flora', 'income', 50000, { date: '2020-01-01', created_at: '2020-01-01T00:00:00.000Z' }))
  render(React.createElement(App))
  await screen.findByText('joint-out')

  const hero = document.querySelector('.hero-card')
  const heroTiles = hero.querySelectorAll('.hero-metrics > div')
  assert.match(hero.textContent, /本月结余 \+¥1,150\.00/)
  assert.match(heroTiles[0].textContent, /总余额\+¥1,650\.00/)
  assert.match(heroTiles[1].textContent, /本月支出-¥350\.00/)
  assert.match(heroTiles[2].textContent, /本月收入\+¥1,500\.00/)
})
