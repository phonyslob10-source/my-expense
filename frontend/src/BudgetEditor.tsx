import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { accountCategoryKey, activeBudgetMap, computeRecentAverages } from './budgetInsights'
import type { Budget, BudgetScopeType, Category, Member, Transaction } from './types'
import { centsToInputString, nowIso, parseYuanToCents, today, uid, yuan } from './utils'

const scopeKeyId = (scopeType: BudgetScopeType, scopeKey: string) => `${scopeType}::${scopeKey}`

export function BudgetEditor({
  open,
  initialAccount = 'Jerry',
  budgets,
  categories,
  members,
  transactions,
  onClose,
  onSave,
}: {
  open: boolean
  initialAccount?: string
  budgets: Budget[]
  categories: Category[]
  members: Member[]
  transactions: Transaction[]
  onClose: () => void
  onSave: (items: Budget[]) => Promise<void>
}) {
  const activeMembers = useMemo(() => members.filter(m => m.is_active).map(m => m.name), [members])
  const [selectedAccount, setSelectedAccount] = useState<string>(initialAccount || 'ALL')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)

  const expenseCategories = useMemo(() => {
    const names = new Set<string>()
    for (const c of categories) {
      if (c.type === 'expense_category1' && c.is_active) names.add(c.name)
    }
    return Array.from(names)
  }, [categories])

  const accountTabs = useMemo(() => [...activeMembers], [activeMembers])

  useEffect(() => {
    if (!open) return
    const nextTab = initialAccount && activeMembers.includes(initialAccount)
      ? initialAccount
      : (activeMembers[0] || '')
    setSelectedAccount(nextTab)
    setError('')
    const map = activeBudgetMap(budgets)
    const next: Record<string, string> = {}
    for (const m of activeMembers) {
      next[scopeKeyId('member', m)] = centsToInputString(map.get(scopeKeyId('member', m)))
      for (const cat of expenseCategories) {
        const ck = accountCategoryKey(m, cat)
        next[scopeKeyId('category1', ck)] = centsToInputString(map.get(scopeKeyId('category1', ck)))
      }
    }
    setDrafts(next)
  }, [open, initialAccount, budgets, activeMembers, expenseCategories])

  useEffect(() => {
    if (!open) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !savingRef.current) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onClose])

  const averages = useMemo(
    () => computeRecentAverages(transactions, today(), 3, selectedAccount),
    [transactions, selectedAccount]
  )

  if (!open) return null

  const setDraft = (key: string, value: string) => {
    setError('')
    setDrafts(prev => ({ ...prev, [key]: value }))
  }

  const parseDraftSafe = (key: string): number => {
    const raw = (drafts[key] ?? '').trim()
    if (!raw) return 0
    const parsed = parseYuanToCents(raw)
    return parsed && parsed > 0 ? parsed : 0
  }

  const activeAccountTotal = parseDraftSafe(scopeKeyId('member', selectedAccount))
  const activeAccountCatSum = expenseCategories.reduce(
    (s, cat) => s + parseDraftSafe(scopeKeyId('category1', accountCategoryKey(selectedAccount, cat))),
    0
  )
  const diffCents = activeAccountTotal > 0 && activeAccountCatSum > 0 ? activeAccountCatSum - activeAccountTotal : 0
  const avgHint = averages.monthsUsed > 0 ? `近${averages.monthsUsed}月均` : ''

  const fillAccountCategoryAverages = () => {
    if (!selectedAccount) return
    setError('')
    setDrafts(prev => {
      const next = { ...prev }
      for (const cat of expenseCategories) {
        const avg = averages.byCategory[cat]
        if (avg && avg > 0) {
          next[scopeKeyId('category1', accountCategoryKey(selectedAccount, cat))] = centsToInputString(avg)
        }
      }
      return next
    })
  }

  const handleSave = async () => {
    if (savingRef.current) return
    const existingByScope = new Map(budgets.map(b => [scopeKeyId(b.scope_type, b.scope_key), b]))
    const entries: { scope_type: BudgetScopeType; scope_key: string; account: string; label: string }[] = []

    for (const m of activeMembers) {
      entries.push({ scope_type: 'member', scope_key: m, account: m, label: `${m} 账户总预算` })
      for (const cat of expenseCategories) {
        entries.push({
          scope_type: 'category1',
          scope_key: accountCategoryKey(m, cat),
          account: m,
          label: `${m} · ${cat}`,
        })
      }
    }

    const stamp = nowIso()
    const changes: Budget[] = []
    for (const entry of entries) {
      const k = scopeKeyId(entry.scope_type, entry.scope_key)
      const raw = (drafts[k] ?? '').trim()
      let cents = 0
      if (raw !== '') {
        const parsed = parseYuanToCents(raw)
        if (parsed === null) {
          setError(`${entry.label} 金额格式无效，请输入非负数字（最多两位小数）`)
          setSelectedAccount(entry.account)
          return
        }
        cents = parsed
      }
      const prev = existingByScope.get(k)
      const prevCents = prev?.amount_cents ?? 0
      if (cents !== prevCents) {
        changes.push({
          id: prev?.id ?? uid(),
          scope_type: entry.scope_type,
          scope_key: entry.scope_key,
          amount_cents: cents,
          updated_at: stamp,
        })
      }
    }

    savingRef.current = true
    setSaving(true)
    try {
      await onSave(changes)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存预算失败')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return createPortal(
    <div className="wheel-backdrop budget-backdrop" onClick={() => !saving && onClose()}>
      <div
        className="wheel-sheet budget-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="编辑月度预算"
        onClick={e => e.stopPropagation()}
      >
        <div className="wheel-handle" aria-hidden="true" />
        <div className="wheel-toolbar">
          <button type="button" className="wheel-action wheel-cancel" onClick={onClose} disabled={saving}>取消</button>
          <div className="wheel-heading">
            <strong>按账户设置预算</strong>
            <small>每个账户独立设置总预算与分类预算 · 管理员专用</small>
          </div>
          <button type="button" className="wheel-action wheel-confirm" onClick={() => void handleSave()} disabled={saving}>
            {saving ? '保存中' : '保存'}
          </button>
        </div>

        <div className="budget-editor-account-tabs" role="tablist" aria-label="选择预算账户">
          {accountTabs.map(acc => (
            <button
              key={acc}
              type="button"
              role="tab"
              aria-selected={selectedAccount === acc}
              className={selectedAccount === acc ? 'selected' : ''}
              onClick={() => setSelectedAccount(acc)}
            >
              {acc}
            </button>
          ))}
        </div>

        {error && <div className="budget-error" role="alert">{error}</div>}

        <div className="budget-editor-body">
          <div className="budget-editor-pane">
              <div className="budget-field-card">
                <div className="budget-field-head">
                  <strong>{selectedAccount} 月度总预算</strong>
                  {averages.totalCents > 0 && (
                    <button
                      type="button"
                      className="avg-fill-chip"
                      onClick={() => setDraft(scopeKeyId('member', selectedAccount), centsToInputString(averages.totalCents))}
                    >
                      参考{avgHint} {yuan(averages.totalCents)}
                    </button>
                  )}
                </div>
                <div className="budget-input-wrap">
                  <span>¥</span>
                  <input
                    aria-label={`${selectedAccount}总预算`}
                    inputMode="decimal"
                    type="text"
                    placeholder="例如：3500"
                    value={drafts[scopeKeyId('member', selectedAccount)] ?? ''}
                    onChange={e => setDraft(scopeKeyId('member', selectedAccount), e.target.value)}
                  />
                  {drafts[scopeKeyId('member', selectedAccount)] && (
                    <button type="button" className="budget-clear-btn" onClick={() => setDraft(scopeKeyId('member', selectedAccount), '')}>清空</button>
                  )}
                </div>
              </div>

              <div className="budget-group">
                <div className="budget-pane-bar">
                  <span className="hint" style={{ margin: 0 }}>
                    {selectedAccount} 分类合计 <strong>{yuan(activeAccountCatSum)}</strong>
                    {activeAccountTotal > 0 ? ` / ${yuan(activeAccountTotal)}` : ''}
                  </span>
                  {averages.monthsUsed > 0 && Object.keys(averages.byCategory).length > 0 && (
                    <button type="button" className="avg-fill-chip" onClick={fillAccountCategoryAverages}>
                      按{avgHint}填充
                    </button>
                  )}
                </div>
                {activeAccountTotal > 0 && activeAccountCatSum > 0 && diffCents !== 0 && (
                  <div className={`budget-recon-banner${diffCents > 0 ? ' is-warn' : ' is-info'}`} style={{ marginBottom: 10 }}>
                    <span>{diffCents > 0 ? `分类预算合计高于 ${selectedAccount} 总预算 ${yuan(diffCents)}` : `仍有 ${yuan(Math.abs(diffCents))} 未分配到分类`}</span>
                  </div>
                )}
                <div className="budget-editor-list">
                  {expenseCategories.map(cat => {
                    const key = scopeKeyId('category1', accountCategoryKey(selectedAccount, cat))
                    const avg = averages.byCategory[cat] ?? 0
                    return (
                      <div className="budget-editor-row" key={key}>
                        <div className="budget-editor-row-meta">
                          <strong>{cat}</strong>
                          {avg > 0 && (
                            <button type="button" className="avg-fill-link" onClick={() => setDraft(key, centsToInputString(avg))}>
                              {avgHint} {yuan(avg)}
                            </button>
                          )}
                        </div>
                        <div className="budget-input-wrap is-compact">
                          <span>¥</span>
                          <input
                            aria-label={`${selectedAccount}${cat}预算`}
                            inputMode="decimal"
                            type="text"
                            placeholder="未设置"
                            value={drafts[key] ?? ''}
                            onChange={e => setDraft(key, e.target.value)}
                          />
                          {drafts[key] && (
                            <button type="button" className="budget-clear-btn" aria-label={`清空${selectedAccount}${cat}预算`} onClick={() => setDraft(key, '')}>×</button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                  {!expenseCategories.length && <div className="empty">暂无支出分类1，请先在设置 → 管理员中添加。</div>}
                </div>
              </div>
            </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
