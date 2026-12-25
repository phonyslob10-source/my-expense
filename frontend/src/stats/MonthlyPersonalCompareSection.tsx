import { useEffect, useState } from 'react'
import type { MonthlyPersonalCompareRow } from '../statsInsights'
import { monthRangeFromYm, yuan } from '../utils'

const moneyInt = (value: number) => `¥${Math.round(Number(value)).toLocaleString('zh-CN')}`

function formatMonthRangeTag(rows: MonthlyPersonalCompareRow[]): string {
  if (!rows.length) return ''
  const newest = rows[0].month
  const oldest = rows[rows.length - 1].month
  if (oldest.slice(0, 4) === newest.slice(0, 4)) return `${oldest} ~ ${newest.slice(5, 7)}`
  return `${oldest} ~ ${newest}`
}

function CompareDiffPill({ diff }: { diff: number }) {
  if (Math.abs(diff) < 20000) {
    const label = diff === 0 ? '已持平' : `几乎持平 · ${diff > 0 ? '+' : '-'}${moneyInt(Math.abs(diff) / 100)}`
    return <span className="pc-diff-pill is-flat">{label}</span>
  }
  if (diff > 0) return <span className="pc-diff-pill is-flora">F 多 {yuan(diff)}</span>
  return <span className="pc-diff-pill is-jerry">J 多 {yuan(Math.abs(diff))}</span>
}

export function MonthlyPersonalCompareSection({
  compare,
  monthNotes,
  adminMode,
  onSaveNote,
  onDrillDown,
}: {
  compare: { rows: MonthlyPersonalCompareRow[]; totalFlora: number; totalJerry: number; totalDiff: number }
  monthNotes: Record<string, string>
  adminMode: boolean
  onSaveNote: (month: string, note: string) => Promise<void>
  onDrillDown: (preset: { type: string; member: string; start: string; end: string; sort: string }) => void
}) {
  const [editingMonth, setEditingMonth] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [savingMonth, setSavingMonth] = useState<string | null>(null)
  const [saveErr, setSaveErr] = useState('')

  useEffect(() => {
    if (!adminMode) {
      setEditingMonth(null)
      setSaveErr('')
    }
  }, [adminMode])

  const startEdit = (month: string) => {
    setEditingMonth(month)
    setDraft(monthNotes[month] || '')
    setSaveErr('')
  }

  const submitEdit = async (month: string) => {
    if (savingMonth) return
    setSavingMonth(month)
    setSaveErr('')
    try {
      await onSaveNote(month, draft.trim())
      setEditingMonth(null)
    } catch (e) {
      setSaveErr(e instanceof Error ? e.message : '保存失败')
    } finally {
      setSavingMonth(null)
    }
  }

  const jumpMemberMonth = (month: string, member: 'Flora' | 'Jerry') => {
    const r = monthRangeFromYm(month)
    onDrillDown({ type: 'expense', member, start: r.start, end: r.end, sort: 'expense-desc' })
  }

  const visibleRows = compare.rows.filter(r => r.flora > 0 || r.jerry > 0 || Boolean(monthNotes[r.month]))

  return (
    <section className="panel chart pc-section" aria-label="月度个人支出对比">
      <div className="panel-head pc-head">
        <div>
          <div className="panel-title">月度个人支出对比</div>
          <small className="pc-subtitle">
            点击金额看该月明细 · 差额 = Flora − Jerry{!adminMode ? ' · 原因仅管理员可改' : ''}
          </small>
        </div>
        {visibleRows.length > 0 && <span className="pc-range-tag">{formatMonthRangeTag(visibleRows)}</span>}
      </div>

      {visibleRows.length > 0 ? (
        <>
          <div className="pc-summary-strip">
            <div className="pc-summary-totals">
              <span><i className="pc-dot is-flora" />F {yuan(compare.totalFlora)}</span>
              <span><i className="pc-dot is-jerry" />J {yuan(compare.totalJerry)}</span>
            </div>
            <CompareDiffPill diff={compare.totalDiff} />
          </div>

          <div className="pc-list">
            {visibleRows.map(r => {
              const total = r.flora + r.jerry
              const fPct = total > 0 ? Math.round((r.flora / total) * 100) : 50
              const jPct = 100 - fPct
              const note = monthNotes[r.month] || ''
              const isEditing = editingMonth === r.month && adminMode
              return (
                <div className="pc-item" key={r.month}>
                  <div className="pc-item-top">
                    <strong className="pc-month">{r.month}</strong>
                    <CompareDiffPill diff={r.diff} />
                  </div>
                  <div className="pc-bar-track" aria-hidden="true">
                    {total > 0 ? (
                      <>
                        {r.flora > 0 && <i className="pc-bar-flora" style={{ width: `${fPct}%` }} />}
                        {r.jerry > 0 && <i className="pc-bar-jerry" style={{ width: `${jPct}%` }} />}
                      </>
                    ) : <i className="pc-bar-empty" />}
                  </div>
                  <div className="pc-amounts">
                    <button type="button" className="pc-amt-link" onClick={() => jumpMemberMonth(r.month, 'Flora')}>
                      Flora <strong>{yuan(r.flora)}</strong> ›
                    </button>
                    <button type="button" className="pc-amt-link" onClick={() => jumpMemberMonth(r.month, 'Jerry')}>
                      ‹ <strong>{yuan(r.jerry)}</strong> Jerry
                    </button>
                  </div>

                  {isEditing ? (
                    <div className="pc-note-editor">
                      <input
                        type="text"
                        aria-label={`${r.month}主要原因`}
                        value={draft}
                        maxLength={200}
                        placeholder="写下本月差额的主要原因（留空则清空）"
                        onChange={e => setDraft(e.target.value)}
                      />
                      {saveErr && <div className="pc-note-err">{saveErr}</div>}
                      <div className="pc-note-actions">
                        <button type="button" className="secondary" disabled={Boolean(savingMonth)} onClick={() => setEditingMonth(null)}>取消</button>
                        <button type="button" className="primary" disabled={Boolean(savingMonth)} onClick={() => void submitEdit(r.month)}>
                          {savingMonth === r.month ? '保存中…' : '保存'}
                        </button>
                      </div>
                    </div>
                  ) : adminMode ? (
                    <button type="button" className="pc-note-box is-editable" onClick={() => startEdit(r.month)}>
                      <span className={note ? '' : 'is-placeholder'}>{note || '点击补充本月主要原因…'}</span>
                      <span className="pc-edit-link">编辑</span>
                    </button>
                  ) : note ? (
                    <div className="pc-note-box">
                      <span>{note}</span>
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        </>
      ) : (
        <div className="empty"><i className="empty-icon" aria-hidden="true">▤</i><span>近 6 个月暂无个人支出记录</span></div>
      )}
    </section>
  )
}
