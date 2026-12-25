import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ApprovalRequest, AuthMember, Transaction } from './types'
import { signedYuan, yuan } from './utils'

const actionLabel = (action: ApprovalRequest['action']) =>
  action === 'create' ? '新增' : action === 'update' ? '修改' : '删除'

const statusLabel = (status: ApprovalRequest['status']) =>
  status === 'pending' ? '待审批' : status === 'approved' ? '已通过' : status === 'rejected' ? '已驳回' : '已撤回'

const txLabel = (tx: Transaction | null) => {
  if (!tx) return ''
  if (tx.type === 'transfer') return `${tx.member} → ${tx.to_member || ''}`
  return `${tx.member}${tx.category1 ? ` · ${tx.category1}` : ''}`
}

const formatDiffs = (before: Transaction | null, after: Transaction | null): string[] => {
  if (!before || !after) return []
  const diffs: string[] = []
  if (before.amount_cents !== after.amount_cents) {
    diffs.push(`金额 ${yuan(before.amount_cents)} → ${yuan(after.amount_cents)}`)
  }
  if (before.project !== after.project) {
    diffs.push(`项目「${before.project}」→「${after.project}」`)
  }
  if (before.date !== after.date) {
    diffs.push(`日期 ${before.date} → ${after.date}`)
  }
  if (before.member !== after.member || (before.to_member || '') !== (after.to_member || '')) {
    diffs.push(`账户 ${txLabel(before)} → ${txLabel(after)}`)
  }
  if ((before.category1 || '') !== (after.category1 || '')) {
    diffs.push(`分类 ${before.category1 || '无'} → ${after.category1 || '无'}`)
  }
  return diffs
}

export function ApprovalsSheet({
  open,
  approvals,
  currentUser,
  adminMode,
  onClose,
  onApprove,
  onReject,
  onBatchDecide,
  onCancelRequest,
}: {
  open: boolean
  approvals: ApprovalRequest[]
  currentUser: AuthMember | null
  adminMode: boolean
  onClose: () => void
  onApprove: (id: string, note?: string) => Promise<void>
  onReject: (id: string, note?: string) => Promise<void>
  onBatchDecide: (ids: string[], decision: 'approve' | 'reject', note?: string) => Promise<void>
  onCancelRequest: (id: string) => Promise<void>
}) {
  const [tab, setTab] = useState<'inbox' | 'all'>('inbox')
  const [busyId, setBusyId] = useState('')
  const [batchBusy, setBatchBusy] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [batchNote, setBatchNote] = useState('')
  const [notes, setNotes] = useState<Record<string, string>>({})

  const pendingForMe = approvals.filter(a => a.status === 'pending' && (adminMode || (currentUser && a.approver === currentUser)))

  useEffect(() => {
    if (!open) return
    setSelectedIds(prev => prev.filter(id => pendingForMe.some(p => p.id === id)))
  }, [open, approvals.length])

  useEffect(() => {
    if (!open) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busyId && !batchBusy) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, busyId, batchBusy, onClose])

  if (!open) return null

  const list = tab === 'inbox' ? pendingForMe : approvals
  const allSelected = pendingForMe.length > 0 && selectedIds.length === pendingForMe.length

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]))
  }

  const toggleSelectAll = () => {
    setSelectedIds(allSelected ? [] : pendingForMe.map(p => p.id))
  }

  const act = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id)
    try {
      await fn()
      setSelectedIds(prev => prev.filter(x => x !== id))
    } finally {
      setBusyId('')
    }
  }

  const runBatch = async (decision: 'approve' | 'reject') => {
    if (!selectedIds.length || batchBusy) return
    setBatchBusy(true)
    try {
      await onBatchDecide(selectedIds, decision, batchNote)
      setSelectedIds([])
      setBatchNote('')
    } finally {
      setBatchBusy(false)
    }
  }

  return createPortal(
    <div className="wheel-backdrop" onClick={() => !busyId && !batchBusy && onClose()}>
      <div
        className="wheel-sheet budget-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="共同账户审批中心"
        onClick={e => e.stopPropagation()}
      >
        <div className="wheel-handle" aria-hidden="true" />
        <div className="wheel-toolbar">
          <button type="button" className="wheel-action wheel-cancel" onClick={onClose} disabled={Boolean(busyId) || batchBusy}>关闭</button>
          <div className="wheel-heading">
            <strong>共同账户审批</strong>
            <small>审批通过后才会正式计入余额、统计与预算</small>
          </div>
          <span style={{ width: 52 }} aria-hidden="true" />
        </div>

        <div className="budget-editor-tabs approval-tabs" role="tablist" aria-label="审批视图">
          <button type="button" role="tab" aria-selected={tab === 'inbox'} className={tab === 'inbox' ? 'selected' : ''} onClick={() => setTab('inbox')}>
            待我审批{pendingForMe.length ? ` (${pendingForMe.length})` : ''}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'all'} className={tab === 'all' ? 'selected' : ''} onClick={() => setTab('all')}>
            全部 / 历史 ({approvals.length})
          </button>
        </div>

        {tab === 'inbox' && pendingForMe.length > 1 && (
          <div className="approval-batch-bar">
            <label className="approval-check-label">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={toggleSelectAll}
                disabled={batchBusy}
              />
              <span>{allSelected ? '取消全选' : `全选 (${pendingForMe.length})`}</span>
            </label>
            <div className="approval-batch-btns">
              <button
                type="button"
                className="danger"
                disabled={!selectedIds.length || batchBusy}
                onClick={() => void runBatch('reject')}
              >
                批量驳回{selectedIds.length ? ` (${selectedIds.length})` : ''}
              </button>
              <button
                type="button"
                className="primary"
                disabled={!selectedIds.length || batchBusy}
                onClick={() => void runBatch('approve')}
              >
                {batchBusy ? '处理中…' : `批量通过${selectedIds.length ? ` (${selectedIds.length})` : ''}`}
              </button>
            </div>
            {selectedIds.length > 0 && (
              <input
                type="text"
                className="approval-reply-input"
                placeholder="批量审批统一备注（可选）"
                value={batchNote}
                onChange={e => setBatchNote(e.target.value)}
                disabled={batchBusy}
              />
            )}
          </div>
        )}

        <div className="budget-editor-body">
          {!list.length ? (
            <div className="empty">
              <i className="empty-icon" aria-hidden="true">✓</i>
              <span>{tab === 'inbox' ? '暂时没有需要你审批的共同账户变更' : '还没有审批记录'}</span>
            </div>
          ) : (
            <div className="approval-list">
              {list.map(req => {
                const displayTx = req.payload || req.before
                const diffs = req.action === 'update' ? formatDiffs(req.before, req.payload) : []
                const canDecide = req.status === 'pending' && (adminMode || currentUser === req.approver)
                const canCancel = req.status === 'pending' && (adminMode || currentUser === req.requested_by)
                const isBusy = busyId === req.id || batchBusy
                const isChecked = selectedIds.includes(req.id)
                return (
                  <div className={`approval-card is-${req.status}${isChecked ? ' is-selected' : ''}`} key={req.id}>
                    <div className="approval-card-head">
                      <div className="approval-badges">
                        {tab === 'inbox' && canDecide && pendingForMe.length > 1 && (
                          <input
                            type="checkbox"
                            className="approval-checkbox"
                            aria-label={`选择 ${displayTx?.project || req.id}`}
                            checked={isChecked}
                            onChange={() => toggleSelect(req.id)}
                            disabled={isBusy}
                          />
                        )}
                        <span className={`approval-action-tag is-${req.action}`}>{actionLabel(req.action)}</span>
                        <span className={`approval-status-tag is-${req.status}`}>{statusLabel(req.status)}</span>
                      </div>
                      <small>{req.status === 'pending' ? `${req.requested_by} 发起 · 待 ${req.approver} 审` : `${req.requested_by} 发起`}</small>
                    </div>

                    {displayTx && (
                      <div className="approval-tx-main">
                        <div>
                          <strong>{displayTx.project}</strong>
                          <small>{displayTx.date} · {txLabel(displayTx)}</small>
                        </div>
                        <strong className={displayTx.type === 'transfer' ? 'transfer' : displayTx.type === 'income' ? 'income' : 'expense'}>
                          {signedYuan(displayTx.amount_cents, displayTx.type)}
                        </strong>
                      </div>
                    )}

                    {diffs.length > 0 && (
                      <div className="approval-diffs">
                        {diffs.map(d => <span key={d}>{d}</span>)}
                      </div>
                    )}

                    {req.reason && <div className="approval-note">备注：{req.reason}</div>}
                    {req.decision_note && <div className="approval-note is-decision">{req.decided_by || req.approver} 意见：{req.decision_note}</div>}
                    {req.status !== 'pending' && req.decided_at && (
                      <div className="approval-meta">处理人：{req.decided_by || req.approver} · {req.decided_at.slice(0, 16).replace('T', ' ')}</div>
                    )}

                    {canDecide && (
                      <div className="approval-actions-wrap">
                        <input
                          type="text"
                          className="approval-reply-input"
                          placeholder="审批意见（可选）"
                          value={notes[req.id] ?? ''}
                          onChange={e => setNotes(prev => ({ ...prev, [req.id]: e.target.value }))}
                          disabled={isBusy}
                        />
                        <div className="approval-action-row">
                          <button type="button" className="danger" disabled={isBusy} onClick={() => void act(req.id, () => onReject(req.id, notes[req.id]))}>
                            驳回
                          </button>
                          <button type="button" className="primary" disabled={isBusy} onClick={() => void act(req.id, () => onApprove(req.id, notes[req.id]))}>
                            {busyId === req.id ? '处理中…' : '通过并计入'}
                          </button>
                        </div>
                      </div>
                    )}

                    {!canDecide && canCancel && (
                      <div className="approval-action-row is-single">
                        <button type="button" className="secondary" disabled={isBusy} onClick={() => void act(req.id, () => onCancelRequest(req.id))}>
                          {busyId === req.id ? '撤回中…' : '撤回申请'}
                        </button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
