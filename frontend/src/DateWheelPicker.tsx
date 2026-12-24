import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { today } from './utils'

const ITEM_H = 44
const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']

export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate()
}

export function parseIsoDate(value: string): { year: number; month: number; day: number } {
  const fallback = today()
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '') || /^(\d{4})-(\d{2})-(\d{2})$/.exec(fallback)
  if (!match) return { year: 2026, month: 1, day: 1 }
  const year = Number(match[1])
  const month = Math.min(12, Math.max(1, Number(match[2])))
  const day = Math.min(daysInMonth(year, month), Math.max(1, Number(match[3])))
  return { year, month, day }
}

export function formatIsoDate(year: number, month: number, day: number): string {
  const safeDay = Math.min(day, daysInMonth(year, month))
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`
}

function scrollColumn(el: HTMLDivElement, top: number, smooth: boolean) {
  if (typeof el.scrollTo === 'function') {
    el.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' })
  } else {
    el.scrollTop = top
  }
}

function WheelColumn({
  values,
  selected,
  formatLabel,
  onSelect,
  label,
}: {
  values: number[]
  selected: number
  formatLabel: (v: number) => string
  onSelect: (v: number) => void
  label: string
}) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const scrollTimerRef = useRef<number | null>(null)
  const dragRef = useRef<{ active: boolean; startY: number; startScroll: number; moved: boolean }>({
    active: false,
    startY: 0,
    startScroll: 0,
    moved: false,
  })
  const skipSmoothRef = useRef(true)

  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const idx = Math.max(0, values.indexOf(selected))
    const target = idx * ITEM_H
    if (Math.abs(el.scrollTop - target) > 1) {
      scrollColumn(el, target, !skipSmoothRef.current)
    }
    skipSmoothRef.current = false
  }, [selected, values])

  useEffect(() => () => {
    if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current)
  }, [])

  const commitFromScroll = () => {
    const el = scrollerRef.current
    if (!el) return
    const idx = Math.min(values.length - 1, Math.max(0, Math.round(el.scrollTop / ITEM_H)))
    const next = values[idx]
    if (next !== selected) onSelect(next)
  }

  const handleScroll = () => {
    if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current)
    scrollTimerRef.current = window.setTimeout(commitFromScroll, 65)
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return
    const el = scrollerRef.current
    if (!el) return
    dragRef.current = { active: true, startY: e.clientY, startScroll: el.scrollTop, moved: false }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return
    const el = scrollerRef.current
    if (!el) return
    const delta = e.clientY - dragRef.current.startY
    if (Math.abs(delta) > 4) dragRef.current.moved = true
    el.scrollTop = dragRef.current.startScroll - delta
  }

  const handlePointerUp = () => {
    if (!dragRef.current.active) return
    const wasMoved = dragRef.current.moved
    dragRef.current.active = false
    if (wasMoved) {
      const el = scrollerRef.current
      if (el) {
        const idx = Math.min(values.length - 1, Math.max(0, Math.round(el.scrollTop / ITEM_H)))
        scrollColumn(el, idx * ITEM_H, true)
        const next = values[idx]
        if (next !== selected) onSelect(next)
      }
      window.setTimeout(() => { dragRef.current.moved = false }, 50)
    }
  }

  return (
    <div
      className="wheel-col"
      role="listbox"
      aria-label={label}
      ref={scrollerRef}
      onScroll={handleScroll}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <div className="wheel-pad" aria-hidden="true" />
      {values.map(v => {
        const isSelected = v === selected
        return (
          <button
            key={v}
            type="button"
            role="option"
            aria-selected={isSelected}
            className={`wheel-item${isSelected ? ' is-selected' : ''}`}
            onClick={() => {
              if (dragRef.current.moved) return
              const idx = values.indexOf(v)
              if (scrollerRef.current) scrollColumn(scrollerRef.current, idx * ITEM_H, true)
              onSelect(v)
            }}
          >
            {formatLabel(v)}
          </button>
        )
      })}
      <div className="wheel-pad" aria-hidden="true" />
    </div>
  )
}

export function DateWheelPicker({
  value,
  onChange,
  title = '选择日期',
  ariaLabel,
  className = '',
}: {
  value: string
  onChange: (next: string) => void
  title?: string
  ariaLabel?: string
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const initial = useMemo(() => parseIsoDate(value), [value])
  const [year, setYear] = useState(initial.year)
  const [month, setMonth] = useState(initial.month)
  const [day, setDay] = useState(initial.day)

  const openPicker = () => {
    const parsed = parseIsoDate(value)
    setYear(parsed.year)
    setMonth(parsed.month)
    setDay(parsed.day)
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const years = useMemo(() => {
    const nowYear = new Date().getFullYear()
    const start = Math.min(2015, year - 5, nowYear - 10)
    const end = Math.max(nowYear + 5, year + 5)
    return Array.from({ length: end - start + 1 }, (_, i) => start + i)
  }, [year])

  const months = useMemo(() => Array.from({ length: 12 }, (_, i) => i + 1), [])
  const days = useMemo(() => Array.from({ length: daysInMonth(year, month) }, (_, i) => i + 1), [year, month])

  const handleYear = (y: number) => {
    setYear(y)
    setDay(d => Math.min(d, daysInMonth(y, month)))
  }

  const handleMonth = (m: number) => {
    setMonth(m)
    setDay(d => Math.min(d, daysInMonth(year, m)))
  }

  const handleToday = () => {
    const now = parseIsoDate(today())
    setYear(now.year)
    setMonth(now.month)
    setDay(now.day)
  }

  const confirm = () => {
    onChange(formatIsoDate(year, month, day))
    setOpen(false)
  }

  const safeDay = Math.min(day, daysInMonth(year, month))
  const weekday = WEEKDAYS[new Date(year, month - 1, safeDay).getDay()]
  const displayValue = value || today()

  return (
    <div className={`date-wheel-field${className ? ` ${className}` : ''}`}>
      {/* Visually hidden native proxy keeps statsEnhance.ts quick-range buttons working without modifying it. */}
      <input
        type="date"
        className="date-native-proxy"
        value={displayValue}
        tabIndex={-1}
        aria-hidden="true"
        onChange={e => onChange(e.target.value)}
      />
      <button
        type="button"
        className="date-trigger"
        aria-label={ariaLabel || title}
        onClick={openPicker}
      >
        <span>{displayValue}</span>
        <svg className="date-trigger-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="18" rx="4" />
          <path d="M16 2v4M8 2v4M3 10h18" />
        </svg>
      </button>

      {open && createPortal(
        <div className="wheel-backdrop" onClick={() => setOpen(false)}>
          <div className="wheel-sheet" role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}>
            <div className="wheel-handle" aria-hidden="true" />
            <div className="wheel-toolbar">
              <button type="button" className="wheel-action wheel-cancel" onClick={() => setOpen(false)}>取消</button>
              <div className="wheel-heading">
                <strong>{title}</strong>
                <small>{year}年{month}月{safeDay}日 · {weekday}</small>
              </div>
              <button type="button" className="wheel-action wheel-confirm" onClick={confirm}>确定</button>
            </div>
            <div className="wheel-body">
              <div className="wheel-highlight" aria-hidden="true" />
              <div className="wheel-fade wheel-fade-top" aria-hidden="true" />
              <div className="wheel-fade wheel-fade-bottom" aria-hidden="true" />
              <div className="wheel-columns">
                <WheelColumn values={years} selected={year} formatLabel={v => `${v}年`} onSelect={handleYear} label="选择年份" />
                <WheelColumn values={months} selected={month} formatLabel={v => `${String(v).padStart(2, '0')}月`} onSelect={handleMonth} label="选择月份" />
                <WheelColumn values={days} selected={safeDay} formatLabel={v => `${String(v).padStart(2, '0')}日`} onSelect={setDay} label="选择日期" />
              </div>
            </div>
            <div className="wheel-footer">
              <button type="button" className="wheel-today-btn" onClick={handleToday}>回到今天</button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}
