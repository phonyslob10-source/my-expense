import { useMemo, useState } from 'react'
import type { AppSettings, AssetEntry, AssetEntryKind, Transaction } from '../types'
import { accountBalancesMap } from '../accountBalances'
import { computePeriodInsights } from '../statsInsights'
import { formatSplitRatio, splitWeightsFromSettings } from '../appSettings'
import { centsToInputString, parseYuanToCents, yuan } from '../utils'

export function AssetsDistributionPage({
  transactions,
  assets,
  settings,
  start,
  end,
  todayStr,
  adminMode,
  onSaveSettings,
  onCreateAsset,
  onUpdateAsset,
  onDeleteAsset,
  onToast,
}: {
  transactions: Transaction[]
  assets: AssetEntry[]
  settings: AppSettings
  start: string
  end: string
  todayStr: string
  adminMode: boolean
  onSaveSettings: (next: AppSettings) => Promise<void>
  onCreateAsset: (body: Omit<AssetEntry, 'id' | 'updated_at'>) => Promise<void>
  onUpdateAsset: (id: string, body: Partial<Pick<AssetEntry, 'member' | 'name' | 'amount_cents' | 'include_in_savings'>>) => Promise<void>
  onDeleteAsset: (id: string) => Promise<void>
  onToast: (msg: string) => void
}) {
  const [includeAssetsInSavings, setIncludeAssetsInSavings] = useState(true)
  const [savingsScope, setSavingsScope] = useState<'year' | 'range'>('year')
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null)
  const [editAmount, setEditAmount] = useState('')
  const [editSaving, setEditSaving] = useState(false)

  // Add custom asset form
  const [showAdd, setShowAdd] = useState(false)
  const [newMember, setNewMember] = useState<'Jerry' | 'Flora' | 'Jerry&Flora'>('Jerry')
  const [newKind, setNewKind] = useState<Exclude<AssetEntryKind, 'provident_fund'>>('asset')
  const [newName, setNewName] = useState('')
  const [newAmount, setNewAmount] = useState('')
  const [newIncSavings, setNewIncSavings] = useState(false)
  const [adding, setAdding] = useState(false)

  // Admin PF monthly defaults inline editor
  const [showPfConfig, setShowPfConfig] = useState(false)
  const [pfJerryInput, setPfJerryInput] = useState(() => centsToInputString(settings.pf_monthly_jerry_cents) || '0')
  const [pfFloraInput, setPfFloraInput] = useState(() => centsToInputString(settings.pf_monthly_flora_cents) || '0')
  const [savingPfConfig, setSavingPfConfig] = useState(false)

  const weights = useMemo(() => splitWeightsFromSettings(settings), [settings])
  const splitLabel = formatSplitRatio(weights)

  const cashMap = useMemo(() => accountBalancesMap(transactions), [transactions])
  const curYear = todayStr.slice(0, 4)
  const effStart = savingsScope === 'year' ? `${curYear}-01-01` : start
  const effEnd = savingsScope === 'year' ? `${curYear}-12-31` : end
  const startYm = effStart.slice(0, 7)
  const endYm = effEnd.slice(0, 7)

  const summary = useMemo(() => {
    const accounts = ['Jerry', 'Flora', 'Jerry&Flora'] as const
    const byAcc: Record<string, { cash: number; pf: number; other: number; total: number }> = {}
    for (const a of accounts) {
      const cash = cashMap.get(a) ?? 0
      const accAssets = assets.filter(e => e.member === a)
      const pf = accAssets.filter(e => e.kind === 'provident_fund').reduce((s, e) => s + e.amount_cents, 0)
      const other = accAssets.filter(e => e.kind !== 'provident_fund').reduce((s, e) => s + e.amount_cents, 0)
      byAcc[a] = { cash, pf, other, total: cash + pf + other }
    }
    const totalCash = accounts.reduce((s, a) => s + byAcc[a].cash, 0)
    const totalPf = accounts.reduce((s, a) => s + byAcc[a].pf, 0)
    const totalOther = accounts.reduce((s, a) => s + byAcc[a].other, 0)
    const totalNetAssets = totalCash + totalPf + totalOther
    return { byAcc, totalCash, totalPf, totalOther, totalNetAssets }
  }, [cashMap, assets])

  const savingsComparison = useMemo(() => {
    const extraInRange = (member: 'Jerry' | 'Flora' | 'ALL') =>
      assets
        .filter(e => e.include_in_savings)
        .filter(e => member === 'ALL' || e.member === member)
        .filter(e => !e.month || (e.month >= startYm && e.month <= endYm))
        .reduce((s, e) => s + e.amount_cents, 0)

    const buildRow = (label: 'Jerry' | 'Flora' | 'ALL', display: string, tone: string) => {
      const ins = computePeriodInsights(transactions, effStart, effEnd, todayStr, label, weights)
      const baseNet = label === 'ALL' ? ins.net : ins.savingsAttributedNet
      const extra = extraInRange(label)
      const baseRate = ins.income > 0 ? Math.round((baseNet / ins.income) * 1000) / 10 : null
      const adjInc = ins.income + extra
      const adjNet = baseNet + extra
      const adjRate = adjInc > 0 ? Math.round((adjNet / adjInc) * 1000) / 10 : null
      return { label, display, tone, baseNet, adjNet, extra, baseRate, adjRate, income: ins.income }
    }
    return [
      buildRow('Jerry', 'Jerry', 'jerry'),
      buildRow('Flora', 'Flora', 'flora'),
      buildRow('ALL', '全部账户', 'cash'),
    ]
  }, [assets, transactions, effStart, effEnd, startYm, endYm, todayStr, weights])

  const pfEntries = useMemo(
    () => assets.filter(e => e.kind === 'provident_fund').sort((a, b) => (b.month || '').localeCompare(a.month || '') || a.member.localeCompare(b.member)),
    [assets]
  )
  const customEntries = useMemo(
    () => assets.filter(e => e.kind !== 'provident_fund').sort((a, b) => a.member.localeCompare(b.member) || a.name.localeCompare(b.name, 'zh-CN')),
    [assets]
  )

  const positiveTotal = Math.max(1, Math.max(0, summary.totalCash) + Math.max(0, summary.totalPf) + Math.max(0, summary.totalOther))
  const cashPct = Math.max(0, Math.round((Math.max(0, summary.totalCash) / positiveTotal) * 100))
  const pfPct = Math.max(0, Math.round((Math.max(0, summary.totalPf) / positiveTotal) * 100))
  const otherPct = Math.max(0, 100 - cashPct - pfPct)

  const handleSaveEntryAmount = async (entry: AssetEntry) => {
    const raw = editAmount.trim()
    const cents = raw === '0' || raw === '0.00' ? 0 : parseYuanToCents(raw.replace(/^-/, ''))
    if (cents === null) {
      onToast('请输入有效金额')
      return
    }
    const signedCents = entry.kind === 'liability' || raw.startsWith('-') ? -Math.abs(cents) : cents
    setEditSaving(true)
    try {
      await onUpdateAsset(entry.id, { amount_cents: signedCents })
      setEditingEntryId(null)
    } finally {
      setEditSaving(false)
    }
  }

  const handleCreateCustom = async () => {
    const name = newName.trim()
    const cents = parseYuanToCents(newAmount)
    if (!name || cents === null) {
      onToast('请填写名称和有效金额')
      return
    }
    setAdding(true)
    try {
      await onCreateAsset({
        member: newMember,
        kind: newKind,
        name,
        month: null,
        amount_cents: newKind === 'liability' ? -Math.abs(cents) : cents,
        include_in_savings: newKind === 'liability' ? false : newIncSavings,
      })
      setNewName('')
      setNewAmount('')
      setNewIncSavings(false)
      setShowAdd(false)
    } finally {
      setAdding(false)
    }
  }

  const handleSavePfDefaults = async () => {
    const jCents = pfJerryInput.trim() === '0' ? 0 : parseYuanToCents(pfJerryInput)
    const fCents = pfFloraInput.trim() === '0' ? 0 : parseYuanToCents(pfFloraInput)
    if (jCents === null || fCents === null) {
      onToast('请输入有效的月公积金金额')
      return
    }
    setSavingPfConfig(true)
    try {
      await onSaveSettings({
        ...settings,
        pf_monthly_jerry_cents: jCents,
        pf_monthly_flora_cents: fCents,
      })
      setShowPfConfig(false)
    } finally {
      setSavingPfConfig(false)
    }
  }

  return (
    <div className="asset-page">
      <section className="panel chart asset-hero-panel">
        <div className="panel-head">
          <div>
            <div className="panel-title">全家庭总净资产</div>
            <small className="pc-subtitle">账面现金 + 公积金 + 定期资产 − 负债（不混入日常账单）</small>
          </div>
          <span className="budget-month-badge">{summary.totalNetAssets >= 0 ? '实时汇总' : '净负债'}</span>
        </div>

        <div className="asset-hero-value">{yuan(summary.totalNetAssets)}</div>

        <div className="asset-stack-bar" aria-hidden="true">
          {summary.totalCash > 0 && <i className="is-cash" style={{ width: `${cashPct}%` }} />}
          {summary.totalPf > 0 && <i className="is-pf" style={{ width: `${pfPct}%` }} />}
          {summary.totalOther > 0 && <i className="is-other" style={{ width: `${otherPct}%` }} />}
        </div>

        <div className="asset-legend-row">
          <span><i className="pc-dot is-cash" />现金 {yuan(summary.totalCash)}</span>
          <span><i className="pc-dot is-pf" />公积金 {yuan(summary.totalPf)}</span>
          {summary.totalOther !== 0 && <span><i className="pc-dot is-other" />其他 {yuan(summary.totalOther)}</span>}
        </div>
      </section>

      <section className="panel chart">
        <div className="panel-title">分账户资产明细</div>
        <div className="asset-acc-list">
          {(['Jerry', 'Flora', 'Jerry&Flora'] as const).map(acc => {
            const d = summary.byAcc[acc]
            const parts = [`现金 ${yuan(d.cash)}`]
            if (d.pf !== 0) parts.push(`公积金 ${yuan(d.pf)}`)
            if (d.other !== 0) parts.push(`其他 ${yuan(d.other)}`)
            const dotCls = acc === 'Jerry' ? 'is-jerry' : acc === 'Flora' ? 'is-flora' : 'is-jf'
            return (
              <div className="asset-acc-row" key={acc}>
                <div>
                  <strong><i className={`pc-dot ${dotCls}`} />{acc}</strong>
                  <small>{parts.join(' + ')}</small>
                </div>
                <strong className="asset-acc-total">{yuan(d.total)}</strong>
              </div>
            )
          })}
        </div>
      </section>

      <section className="panel chart">
        <div className="chart-head">
          <div>
            <div className="panel-title">储蓄率对照</div>
            <small className="pc-subtitle">{savingsScope === 'year' ? `${curYear}年累计` : `${startYm} ~ ${endYm}`}（按 {splitLabel} 分摊共同支出）</small>
          </div>
          <label className="asset-switch-label">
            <input
              type="checkbox"
              checked={includeAssetsInSavings}
              onChange={e => setIncludeAssetsInSavings(e.target.checked)}
            />
            含公积金
          </label>
        </div>
        <div className="mini-toggle" style={{ marginTop: 10, width: 'fit-content' }} role="group" aria-label="储蓄率对照周期">
          <button type="button" className={savingsScope === 'year' ? 'selected' : ''} onClick={() => setSavingsScope('year')}>今年累计</button>
          <button type="button" className={savingsScope === 'range' ? 'selected' : ''} onClick={() => setSavingsScope('range')}>跟随日期</button>
        </div>
        <div className="asset-savings-list">
          {savingsComparison.map(row => {
            const rate = includeAssetsInSavings ? row.adjRate : row.baseRate
            const net = includeAssetsInSavings ? row.adjNet : row.baseNet
            const abnormalRate = rate !== null && (rate < -100 || rate > 100)
            const barW = rate === null || abnormalRate ? 0 : Math.max(0, Math.min(100, rate))
            const diff =
              includeAssetsInSavings &&
              row.baseRate !== null &&
              row.adjRate !== null &&
              row.baseRate >= -100 &&
              row.adjRate >= -100 &&
              Math.abs(row.adjRate - row.baseRate) <= 100
                ? Math.round((row.adjRate - row.baseRate) * 10) / 10
                : null
            return (
              <div className="asset-savings-item" key={row.label}>
                <div className="asset-savings-top">
                  <span><i className={`pc-dot is-${row.tone}`} />{row.display}</span>
                  <span className="asset-savings-num">
                    净储蓄 {yuan(net)} · <strong>{rate === null ? '—' : abnormalRate ? '收支未齐' : `${rate.toFixed(1)}%`}</strong>
                    {diff !== null && diff !== 0 && (
                      <em className={diff > 0 ? 'is-up' : 'is-down'}>{diff > 0 ? `+${diff.toFixed(1)}%` : `${diff.toFixed(1)}%`}</em>
                    )}
                  </span>
                </div>
                <div className="asset-savings-track"><i className={`is-${row.tone}`} style={{ width: `${barW}%` }} /></div>
              </div>
            )
          })}
        </div>
      </section>

      <section className="panel chart">
        <div className="chart-head">
          <div>
            <div className="panel-title">公积金自动记账</div>
            <small className="pc-subtitle">
              Jerry {yuan(settings.pf_monthly_jerry_cents)}/月 · Flora {yuan(settings.pf_monthly_flora_cents)}/月 · 每月自动入账
            </small>
          </div>
          {adminMode ? (
            <button
              type="button"
              className="budget-edit-btn"
              onClick={() => {
                setPfJerryInput(centsToInputString(settings.pf_monthly_jerry_cents) || '0')
                setPfFloraInput(centsToInputString(settings.pf_monthly_flora_cents) || '0')
                setShowPfConfig(v => !v)
              }}
            >
              改月额
            </button>
          ) : (
            <span className="budget-readonly-pill">仅管理员可改</span>
          )}
        </div>

        {showPfConfig && adminMode && (
          <div className="asset-inline-form">
            <div className="two-cards" style={{ margin: 0 }}>
              <label>Jerry 月公积金 (元)<input type="text" inputMode="decimal" value={pfJerryInput} onChange={e => setPfJerryInput(e.target.value)} /></label>
              <label>Flora 月公积金 (元)<input type="text" inputMode="decimal" value={pfFloraInput} onChange={e => setPfFloraInput(e.target.value)} /></label>
            </div>
            <div className="pc-note-actions">
              <button type="button" className="secondary" onClick={() => setShowPfConfig(false)}>取消</button>
              <button type="button" className="primary" disabled={savingPfConfig} onClick={() => void handleSavePfDefaults()}>
                {savingPfConfig ? '保存中…' : '保存默认月额'}
              </button>
            </div>
          </div>
        )}

        <div className="asset-entry-list">
          {pfEntries.slice(0, 14).map(entry => {
            const isEditing = editingEntryId === entry.id && adminMode
            return (
              <div className="asset-entry-row" key={entry.id}>
                <div>
                  <strong>{entry.month} · {entry.member}</strong>
                  <small>{entry.include_in_savings ? '计入储蓄率' : '仅计净资产'}</small>
                </div>
                {isEditing ? (
                  <div className="asset-row-editor">
                    <input type="text" inputMode="decimal" value={editAmount} onChange={e => setEditAmount(e.target.value)} />
                    <button type="button" className="primary" disabled={editSaving} onClick={() => void handleSaveEntryAmount(entry)}>存</button>
                    <button type="button" className="secondary" onClick={() => setEditingEntryId(null)}>消</button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className={`asset-amt-btn${adminMode ? ' is-editable' : ''}`}
                    disabled={!adminMode}
                    onClick={() => {
                      setEditingEntryId(entry.id)
                      setEditAmount(centsToInputString(Math.abs(entry.amount_cents)) || '0')
                    }}
                  >
                    {yuan(entry.amount_cents)}
                    {adminMode && <span className="pc-edit-link">改</span>}
                  </button>
                )}
              </div>
            )
          })}
          {!pfEntries.length && <div className="empty"><span>暂无公积金记录</span></div>}
        </div>
      </section>

      <section className="panel chart">
        <div className="chart-head">
          <div className="panel-title">其他资产 / 负债</div>
          {adminMode ? (
            <button type="button" className="budget-edit-btn" onClick={() => setShowAdd(v => !v)}>
              {showAdd ? '收起' : '＋ 新增'}
            </button>
          ) : (
            <span className="budget-readonly-pill">仅管理员可改</span>
          )}
        </div>

        {showAdd && adminMode && (
          <div className="asset-inline-form">
            <div className="two-cards" style={{ margin: 0 }}>
              <label>
                归属
                <select value={newMember} onChange={e => setNewMember(e.target.value as 'Jerry' | 'Flora' | 'Jerry&Flora')}>
                  <option value="Jerry">Jerry</option>
                  <option value="Flora">Flora</option>
                  <option value="Jerry&Flora">Jerry&amp;Flora</option>
                </select>
              </label>
              <label>
                类型
                <select value={newKind} onChange={e => setNewKind(e.target.value as 'asset' | 'liability')}>
                  <option value="asset">资产（定期/理财）</option>
                  <option value="liability">负债（借款/待还）</option>
                </select>
              </label>
            </div>
            <div className="two-cards" style={{ margin: 0 }}>
              <label>名称<input type="text" placeholder="如：定期存款" value={newName} onChange={e => setNewName(e.target.value)} /></label>
              <label>金额 (元)<input type="text" inputMode="decimal" placeholder="10000" value={newAmount} onChange={e => setNewAmount(e.target.value)} /></label>
            </div>
            {newKind === 'asset' && (
              <label className="asset-switch-label" style={{ justifyContent: 'flex-start' }}>
                <input type="checkbox" checked={newIncSavings} onChange={e => setNewIncSavings(e.target.checked)} />
                计入总储蓄率（历史老存款请勿勾选）
              </label>
            )}
            <div className="pc-note-actions">
              <button type="button" className="secondary" onClick={() => setShowAdd(false)}>取消</button>
              <button type="button" className="primary" disabled={adding} onClick={() => void handleCreateCustom()}>
                {adding ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        )}

        <div className="asset-entry-list">
          {customEntries.map(entry => (
            <div className="asset-entry-row" key={entry.id}>
              <div>
                <strong>{entry.name}</strong>
                <small>{entry.member} · {entry.kind === 'liability' ? '负债' : entry.include_in_savings ? '计入储蓄率' : '仅计净资产'}</small>
              </div>
              <div className="asset-row-trailing">
                <strong className={entry.amount_cents < 0 ? 'expense' : ''}>{yuan(entry.amount_cents)}</strong>
                {adminMode && (
                  <button type="button" className="delete-link" onClick={() => void onDeleteAsset(entry.id)}>删除</button>
                )}
              </div>
            </div>
          ))}
          {!customEntries.length && <div className="hint" style={{ margin: '8px 0 0' }}>暂无额外资产或负债，可按需添加定期存款、理财或借款。</div>}
        </div>
      </section>
    </div>
  )
}
