import './setup.mjs'
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { DateWheelPicker, daysInMonth, formatIsoDate, parseIsoDate } from '../src/DateWheelPicker.tsx'

afterEach(() => cleanup())

test('daysInMonth and date helpers clamp leap years and month ends accurately', () => {
  assert.equal(daysInMonth(2024, 2), 29)
  assert.equal(daysInMonth(2026, 2), 28)
  assert.equal(daysInMonth(2026, 4), 30)
  assert.equal(daysInMonth(2026, 12), 31)
  assert.deepEqual(parseIsoDate('2026-02-31'), { year: 2026, month: 2, day: 28 })
  assert.equal(formatIsoDate(2026, 2, 31), '2026-02-28')
  assert.equal(formatIsoDate(2024, 2, 31), '2024-02-29')
})

test('DateWheelPicker opens wheel sheet, clamps day when switching to Feb, and confirms selection', () => {
  let picked = ''
  render(React.createElement(DateWheelPicker, {
    value: '2026-01-31',
    title: '选择日期',
    ariaLabel: '日期',
    onChange: v => { picked = v },
  }))

  fireEvent.click(screen.getByRole('button', { name: '日期' }))
  assert.ok(screen.getByRole('dialog', { name: '选择日期' }))
  assert.ok(screen.getByRole('listbox', { name: '选择年份' }))
  assert.ok(screen.getByRole('listbox', { name: '选择月份' }))
  assert.ok(screen.getByRole('listbox', { name: '选择日期' }))

  fireEvent.click(screen.getByRole('option', { name: '02月' }))
  fireEvent.click(screen.getByRole('button', { name: '确定' }))
  assert.equal(picked, '2026-02-28')
  assert.equal(screen.queryByRole('dialog'), null)
})

test('hidden native date proxy remains wired for statsEnhance quick-range buttons', () => {
  let picked = ''
  const { container } = render(React.createElement(DateWheelPicker, {
    value: '2026-12-01',
    title: '选择开始日期',
    ariaLabel: '开始日期',
    onChange: v => { picked = v },
  }))

  const proxy = container.querySelector('input[type="date"]')
  assert.ok(proxy)
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
  setter.call(proxy, '2026-12-24')
  proxy.dispatchEvent(new Event('change', { bubbles: true }))
  assert.equal(picked, '2026-12-24')
})
