import { useEffect, useMemo, useRef, useState } from 'react'
import { db } from './db'
import { applyServerSnapshot, saveBudgetsLocally, saveTransactionLocally, syncTransactionBatch } from './transactionStore'
import { applyFontSize, readFontSize, type FontSize } from './fontPreferences'
import { applyTheme, readTheme, type ThemeMode } from './themePreferences'
import {
  allowedCreateMembers,
  clearUserSession,
  partnerOf,
  readUserSession,
  resolveEditPermission,
  txInvolvesJoint,
} from './authPreferences'
import { FontSettings } from './FontSettings'
import { DateWheelPicker } from './DateWheelPicker'
import { DeleteTransactionButton } from './DeleteTransactionButton'
import { BudgetEditor } from './BudgetEditor'
import { AuthSheet } from './AuthSheet'
import { ApprovalsSheet } from './ApprovalsSheet'
import { filterBills } from './billFilters'
import { accountBalancesMap, balancesAfterTransactions } from './accountBalances'
import { orderHomeAccounts } from './accountLayout'
import { computeBudgetDashboard, type BudgetHealth, type BudgetRowItem } from './budgetInsights'
import {
  computeCumulativeBalanceSeries,
  computeMonthlyPersonalCompare,
  computeMonthlyTrend,
  computePayerBeneficiaryMatrix,
  computePeriodInsights,
  computeTopExpenses,
  groupIncomeByCategory,
  type MonthlyPersonalCompareRow,
} from './statsInsights'
import * as api from './api'
import type { ApprovalRequest, AuthMember, Budget, Category, Member, Transaction, TxType } from './types'
import { centsToInputString, nowIso, monthRange, parseYuanToCents, signedYuan, today, uid, yuan } from './utils'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

const defaultTx = (): Partial<Transaction> => ({
  id: uid(),
  project: '',
  date: today(),
  member: '',
  to_member: null,
  type: 'expense',
  category1: '',
  category2: '',
  amount_cents: 0,
  note: '',
  created_at: nowIso(),
  updated_at: nowIso(),
  device_id: api.deviceId(),
  is_deleted: false,
})

const PIE_COLORS = ['#007AFF', '#34C759', '#FF9500', '#FF3B30', '#5AC8FA', '#AF52DE', '#30B0C7', '#FF6482', '#A2845E', '#32ADE6']
const PIE_COLORS_DARK = ['#0A84FF', '#30D158', '#FF9F0A', '#FF453A', '#64D2FF', '#BF5AF2', '#40CBE0', '#FF6482', '#AC8E68', '#5E5CE6']

const amountClass = (cents: number, kind: 'expense' | 'income' | 'balance' | 'transfer') =>
  cents === 0 ? 'is-zero' : kind

const categoryMonogram = (name: string): { label: string; tone: string } => {
  if (name.includes('伙食') || name.includes('餐') || name.includes('吃')) return { label: '食', tone: 'food' }
  if (name.includes('生活') || name.includes('日用') || name.includes('房')) return { label: '居', tone: 'life' }
  if (name.includes('水电') || name.includes('话费')) return { label: '账', tone: 'util' }
  if (name.includes('娱乐')) return { label: '乐', tone: 'fun' }
  if (name.includes('教育')) return { label: '学', tone: 'edu' }
  if (name.includes('服装')) return { label: '衣', tone: 'wear' }
  return { label: '支', tone: 'expense' }
}

const txMonogram = (tx: Transaction): { label: string; tone: string } => {
  if (tx.type === 'transfer') return { label: '转', tone: 'transfer' }
  if (tx.type === 'income') {
    const c = tx.category1 || ''
    if (c.includes('工资')) return { label: '薪', tone: 'income' }
    if (c.includes('奖')) return { label: '奖', tone: 'income' }
    if (c.includes('投资')) return { label: '投', tone: 'income' }
    if (c.includes('报销')) return { label: '报', tone: 'income' }
    if (c.includes('红包')) return { label: '礼', tone: 'income' }
    return { label: '收', tone: 'income' }
  }
  return categoryMonogram(tx.category1 || '')
}

const accountTone = (name: string) => name.toLowerCase().startsWith('f') ? 'flora' : 'jerry'
const budgetStatusLabel = (status: BudgetHealth) =>
  status === 'over' ? '已超支' : status === 'warn' ? '注意节奏' : '充裕'

const compactAxisYuan = (value: number) => {
  const n = Number(value)
  const sign = n < 0 ? '-' : ''
  const abs = Math.abs(n)
  if (abs >= 100000000) return `${sign}¥${(abs / 100000000).toFixed(1).replace(/\.0$/, '')}亿`
  if (abs >= 10000) return `${sign}¥${(abs / 10000).toFixed(abs >= 100000 ? 0 : 1).replace(/\.0$/, '')}万`
  return `${sign}¥${Math.round(abs).toLocaleString('zh-CN')}`
}

const compactPieYuan = (value: number) => {
  const abs = Math.abs(value)
  if (abs >= 100000000) return `¥${(abs / 100000000).toFixed(1).replace(/\.0$/, '')}亿`
  if (abs >= 10000) return `¥${(abs / 10000).toFixed(1).replace(/\.0$/, '')}万`
  return `¥${Math.round(abs).toLocaleString('zh-CN')}`
}

const formatDelta = (pct: number | null) => pct === null ? '无上期对比' : `较上期 ${pct > 0 ? '+' : ''}${pct}%`
const deltaTone = (pct: number | null, invertGood = false) => {
  if (pct === null || pct === 0) return 'flat'
  const good = invertGood ? pct < 0 : pct > 0
  return good ? 'good' : 'warn'
}
const moneyLabel = (value: number) => `¥${Math.round(Number(value)).toLocaleString('zh-CN')}`
const sum = (xs: Transaction[]) => xs.reduce((s, t) => s + t.amount_cents, 0)

const MONTH_NOTES_CACHE_KEY = 'expense-month-notes-cache'

function readMonthNotesCache(): Record<string, string> {
  try {
    const raw = localStorage.getItem(MONTH_NOTES_CACHE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeMonthNotesCache(notes: Record<string, string>) {
  try {
    localStorage.setItem(MONTH_NOTES_CACHE_KEY, JSON.stringify(notes))
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

const periodRange = (kind: 'prevMonth' | 'month' | 'year') => {
  const d = new Date()
  const y = d.getFullYear()
  const m = d.getMonth()
  const iso = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
  if (kind === 'year') return { start: `${y}-01-01`, end: `${y}-12-31` }
  if (kind === 'prevMonth') {
    return {
      start: iso(new Date(y, m - 1, 1)),
      end: iso(new Date(y, m, 0)),
    }
  }
  return {
    start: iso(new Date(y, m, 1)),
    end: iso(new Date(y, m + 1, 0)),
  }
}

interface BillPreset {
  type?: string
  member?: string
  category1?: string
  category2?: string
  start?: string
  end?: string
  key: number
}

function useIsDark(theme: ThemeMode): boolean {
  const [systemDark, setSystemDark] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  })
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    setSystemDark(mq.matches)
    mq.addEventListener?.('change', onChange)
    return () => mq.removeEventListener?.('change', onChange)
  }, [])
  return theme === 'dark' || (theme === 'system' && systemDark)
}

export default function App() {
  const [page, setPage] = useState<'home' | 'add' | 'list' | 'stats' | 'settings'>('home')
  const [fontSize, setFontSize] = useState<FontSize>(readFontSize)
  const [theme, setTheme] = useState<ThemeMode>(readTheme)
  const isDark = useIsDark(theme)
  const syncInFlight = useRef(false)

  useEffect(() => applyFontSize(fontSize), [fontSize])
  useEffect(() => applyTheme(theme), [theme])

  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [members, setMembers] = useState<Member[]>([])
  const [budgets, setBudgets] = useState<Budget[]>([])
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([])
  const [monthNotes, setMonthNotes] = useState<Record<string, string>>(readMonthNotesCache)
  const [authEnabled, setAuthEnabled] = useState(false)
  const [currentUser, setCurrentUser] = useState<AuthMember | null>(() => readUserSession()?.member ?? null)
  const [authSheetOpen, setAuthSheetOpen] = useState(false)
  const [approvalsSheetOpen, setApprovalsSheetOpen] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [online, setOnline] = useState(navigator.onLine)
  const [editing, setEditing] = useState<Transaction | null>(null)
  const [toast, setToast] = useState('')
  const [adminMode, setAdminMode] = useState(Boolean(api.adminToken()))
  const [pendingCount, setPendingCount] = useState(0)
  const [billPreset, setBillPreset] = useState<BillPreset>({ key: 0 })
  const [budgetEditorState, setBudgetEditorState] = useState<{ open: boolean; account: string }>({ open: false, account: 'Jerry' })

  const openBudgetEditor = (account?: string) => {
    if (!adminMode) {
      setToast('所有人的预算仅限管理员修改，请先在设置中进入管理员模式')
      return
    }
    const target = account && account !== 'ALL' ? account : (currentUser || 'Jerry')
    setBudgetEditorState({ open: true, account: target })
  }

  const reloadLocal = async () => {
    const [tx, cats, mem, bgs, apps, outCount, bOutCount] = await Promise.all([
      db.transactions.filter(t => !t.is_deleted).toArray(),
      db.categories.toArray(),
      db.members.toArray(),
      db.budgets.toArray(),
      db.approvals.toArray(),
      db.outbox.count(),
      db.budgetOutbox.count(),
    ])
    tx.sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at))
    mem.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'zh-CN'))
    apps.sort((a, b) => (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1) || b.created_at.localeCompare(a.created_at))
    setTransactions(tx)
    setCategories(cats)
    setMembers(mem)
    setBudgets(bgs)
    setApprovals(apps)
    setPendingCount(outCount + bOutCount)
  }

  const sync = async () => {
    if (!navigator.onLine || syncInFlight.current) return
    syncInFlight.current = true
    setSyncing(true)
    try {
      let count = 0
      let queued = 0
      let rejectedCount = 0
      do {
        const batchRes = await new Promise<{ total: number }>((resolve, reject) => {
          void syncTransactionBatch(async (changes, budgetChanges) => {
            const res = await api.syncTransactions(changes, budgetChanges)
            if (typeof res.auth_enabled === 'boolean') setAuthEnabled(res.auth_enabled)
            if (res.queued_approvals?.length) queued += res.queued_approvals.length
            if (res.rejected?.length) rejectedCount += res.rejected.length
            return res
          }).then(total => resolve({ total })).catch(reject)
        })
        count += batchRes.total
        await reloadLocal()
      } while (navigator.onLine && (await db.outbox.count() + await db.budgetOutbox.count()) > 0)
      if (queued > 0) setToast(`已提交 ${queued} 笔审批`)
      else if (rejectedCount > 0) setToast(`有 ${rejectedCount} 笔无权修改的改动已拦截`)
      else setToast(count ? `已同步 ${count} 项` : '数据已同步')
      try {
        const notesList = await api.getMonthNotes()
        const map: Record<string, string> = {}
        for (const item of notesList) map[item.month] = item.note
        setMonthNotes(map)
        writeMonthNotesCache(map)
      } catch {}
    } catch (e) {
      setToast(e instanceof Error ? e.message : '同步失败')
    } finally {
      syncInFlight.current = false
      setSyncing(false)
    }
  }

  useEffect(() => {
    const boot = async () => {
      await reloadLocal()
      if (navigator.onLine) {
        try {
          const status = await api.getAuthStatus()
          setAuthEnabled(Boolean(status.auth_enabled))
          if (readUserSession()) {
            try {
              const me = await api.getAuthMe()
              setCurrentUser(me.member)
            } catch {
              setCurrentUser(null)
            }
          }
        } catch {}
        await sync()
      }
    }
    void boot()
    const onOnline = () => { setOnline(true); void sync() }
    const onOffline = () => setOnline(false)
    const onVisible = () => { if (document.visibilityState === 'visible' && navigator.onLine) void sync() }
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('focus', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => setToast(''), 2200)
      return () => clearTimeout(t)
    }
  }, [toast])

  const saveLocalTransaction = async (tx: Transaction) => {
    await saveTransactionLocally(tx)
    await reloadLocal()
    if (navigator.onLine) void sync()
  }

  const saveMonthNote = async (month: string, note: string) => {
    if (!adminMode) {
      setToast('月度对比原因仅限管理员修改，请先在设置中进入管理员模式')
      throw new Error('仅限管理员修改')
    }
    const saved = await api.saveMonthNote(month, note)
    setMonthNotes(prev => {
      const next = { ...prev }
      if (saved.note) next[saved.month] = saved.note
      else delete next[saved.month]
      writeMonthNotesCache(next)
      return next
    })
    setToast(saved.note ? '已保存原因备注' : '已清空原因备注')
  }

  const saveBudgets = async (items: Budget[]) => {
    if (!adminMode) {
      setToast('所有人的预算仅限管理员修改')
      return
    }
    if (!items.length) {
      setToast('预算无变动')
      return
    }
    await saveBudgetsLocally(items)
    await reloadLocal()
    setToast(navigator.onLine ? '预算已保存，正在同步' : '预算已保存在本机，联网后同步')
    if (navigator.onLine) void sync()
  }

  const handleUserLogin = async (member: AuthMember, password: string) => {
    const res = await api.loginUser(member, password)
    setCurrentUser(res.member)
    setToast(`已登录 ${res.member}`)
    await sync()
  }

  const handleUserLogout = () => {
    clearUserSession()
    setCurrentUser(null)
    setToast('已退出登录')
  }

  const submitForApproval = async (tx: Transaction, actionText: string) => {
    if (!navigator.onLine) {
      setToast('共同账户变更需联网提交给对方审批')
      return undefined
    }
    const res = await api.syncTransactions([tx], [])
    await applyServerSnapshot(res)
    await reloadLocal()
    const targetPartner = currentUser ? partnerOf(currentUser) : '对方'
    setToast(`已提交${actionText}给 ${targetPartner} 审批，通过后计入`)
    return tx
  }

  const handleApprove = async (id: string, note?: string) => {
    try {
      await api.approveRequest(id, note)
      await sync()
      setToast('已通过并正式计入')
    } catch (e) {
      setToast(e instanceof Error ? e.message : '审批失败')
    }
  }

  const handleReject = async (id: string, note?: string) => {
    try {
      await api.rejectRequest(id, note)
      await sync()
      setToast('已驳回该申请')
    } catch (e) {
      setToast(e instanceof Error ? e.message : '驳回失败')
    }
  }

  const handleCancelRequest = async (id: string) => {
    try {
      await api.cancelRequest(id)
      await sync()
      setToast('已撤回申请')
    } catch (e) {
      setToast(e instanceof Error ? e.message : '撤回失败')
    }
  }

  const handleBatchDecide = async (ids: string[], decision: 'approve' | 'reject', note?: string) => {
    try {
      const res = await api.batchDecideApprovals(ids, decision, note)
      await sync()
      const label = decision === 'approve' ? '已批量通过' : '已批量驳回'
      setToast(res.skipped.length ? `${label} ${res.processed.length} 笔，跳过 ${res.skipped.length} 笔` : `${label} ${res.processed.length} 笔`)
    } catch (e) {
      setToast(e instanceof Error ? e.message : '批量审批失败')
    }
  }

  const submitTx = async (draft: Partial<Transaction>, keepForm = false) => {
    const typ = (draft.type || 'expense') as TxType
    if (!draft.project?.trim() || !draft.member || !draft.amount_cents || draft.amount_cents <= 0) {
      setToast('请填写项目、账户和有效金额')
      return
    }
    if (typ === 'transfer') {
      if (!draft.to_member) {
        setToast('请选择转入账户')
        return
      }
      if (draft.to_member === draft.member) {
        setToast('转出账户和转入账户不能相同')
        return
      }
    }
    const tx: Transaction = {
      id: draft.id || uid(),
      project: draft.project.trim(),
      date: draft.date || today(),
      member: draft.member,
      to_member: typ === 'transfer' ? (draft.to_member || null) : null,
      type: typ,
      category1: typ === 'transfer' ? null : (draft.category1 || null),
      category2: typ === 'expense' ? (draft.category2 || null) : null,
      amount_cents: Math.round(Number(draft.amount_cents)),
      note: draft.note || null,
      created_at: draft.created_at || nowIso(),
      updated_at: nowIso(),
      device_id: draft.device_id || api.deviceId(),
      is_deleted: false,
    }

    const perm = resolveEditPermission(tx, currentUser, adminMode, authEnabled)
    const existingRow = editing
    const existingPerm = existingRow ? resolveEditPermission(existingRow, currentUser, adminMode, authEnabled) : perm

    if (perm === 'login_required' || existingPerm === 'login_required') {
      setAuthSheetOpen(true)
      setToast('请先登录 Jerry 或 Flora 账户')
      return
    }
    if (perm === 'locked' || existingPerm === 'locked') {
      setToast(`当前登录为 ${currentUser}，只能改动本人或共同账户`)
      return
    }
    if (perm === 'approval' || existingPerm === 'approval') {
      try {
        const res = await submitForApproval(tx, existingRow ? '修改' : '新增')
        if (res && !keepForm) setPage('home')
        return res
      } catch (e) {
        setToast(e instanceof Error ? e.message : '提交审批失败')
        return
      }
    }

    await saveLocalTransaction(tx)
    setToast('已保存')
    if (!keepForm) setPage('home')
    return tx
  }

  const doDelete = async (tx: Transaction): Promise<boolean> => {
    const perm = resolveEditPermission(tx, currentUser, adminMode, authEnabled)
    if (perm === 'login_required') {
      setAuthSheetOpen(true)
      setToast('请先登录 Jerry 或 Flora 账户')
      return false
    }
    if (perm === 'locked') {
      setToast(`当前登录为 ${currentUser}，只能删除本人或共同账户记录`)
      return false
    }
    const kindLabel = tx.type === 'expense' ? '支出' : tx.type === 'income' ? '收入' : '转账'
    const memberLabel = tx.type === 'transfer' && tx.to_member ? `${tx.member} → ${tx.to_member}` : tx.member
    if (perm === 'approval') {
      const targetPartner = currentUser ? partnerOf(currentUser) : '对方'
      if (!window.confirm(`共同账户变更需对方审批。\n提交删除申请给 ${targetPartner}？\n${tx.project}\n${tx.date} · ${memberLabel}\n${kindLabel} ${yuan(tx.amount_cents)}`)) return false
      try {
        const ok = await submitForApproval({ ...tx, is_deleted: true, updated_at: nowIso() }, '删除')
        return Boolean(ok)
      } catch (e) {
        setToast(`提交失败：${e instanceof Error ? e.message : '请稍后重试'}`)
        return false
      }
    }
    if (!window.confirm(`确定删除这笔记录？\n${tx.project}\n${tx.date} · ${memberLabel}\n${kindLabel} ${yuan(tx.amount_cents)}`)) return false
    try {
      await saveLocalTransaction({ ...tx, is_deleted: true, updated_at: nowIso() })
      setToast(navigator.onLine ? '已删除，正在同步' : '已在本机删除，联网后同步')
      return true
    } catch (e) {
      setToast(`删除失败：${e instanceof Error ? e.message : '请稍后重试'}`)
      return false
    }
  }

  const txBalances = useMemo(() => balancesAfterTransactions(transactions), [transactions])
  const accountBalances = useMemo(() => accountBalancesMap(transactions), [transactions])
  const month = monthRange()
  const monthTx = useMemo(() => transactions.filter(t => t.date >= month.start && t.date <= month.end), [transactions, month.start, month.end])
  const monthExpense = sum(monthTx.filter(t => t.type === 'expense'))
  const monthIncome = sum(monthTx.filter(t => t.type === 'income'))
  const totalBalance = useMemo(
    () => sum(transactions.filter(t => t.type === 'income')) - sum(transactions.filter(t => t.type === 'expense')),
    [transactions]
  )
  const homeBudgetScope = currentUser ?? 'ALL'
  const homeBudget = useMemo(
    () => computeBudgetDashboard(transactions, budgets, categories, members, today(), today(), homeBudgetScope),
    [transactions, budgets, categories, members, homeBudgetScope]
  )
  const cat1 = categories.filter(c => c.type === 'expense_category1' && c.is_active)
  const cat2 = categories.filter(c => c.type === 'expense_category2' && c.is_active)
  const incomeCats = categories.filter(c => c.type === 'income_category' && c.is_active)

  const pendingForMe = useMemo(
    () => approvals.filter(a => a.status === 'pending' && (adminMode || (currentUser && a.approver === currentUser))).length,
    [approvals, currentUser, adminMode]
  )
  const myPending = useMemo(
    () => approvals.filter(a => a.status === 'pending' && currentUser && a.requested_by === currentUser).length,
    [approvals, currentUser]
  )
  const pendingTxIds = useMemo(
    () => new Set(approvals.filter(a => a.status === 'pending').map(a => a.target_tx_id)),
    [approvals]
  )

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div>
            <strong>我的记账</strong>
            <small className="status-line">
              <i className={`status-dot ${online ? (syncing ? 'syncing' : 'online') : 'offline'}`} />
              {online ? (syncing ? '同步中…' : '已连接') : '离线模式'}
              {pendingCount ? ` · 待同步 ${pendingCount}` : ''}
            </small>
          </div>
          <div className="topbar-actions">
            {(authEnabled || approvals.length > 0 || currentUser) && (
              <button
                type="button"
                className={`topbar-chip${pendingForMe > 0 ? ' has-badge' : ''}`}
                onClick={() => setApprovalsSheetOpen(true)}
                aria-label="审批中心"
              >
                审批{pendingForMe > 0 ? <em className="chip-badge">{pendingForMe}</em> : null}
              </button>
            )}
            {(authEnabled || currentUser) && (
              <button
                type="button"
                className={`topbar-user-btn${currentUser ? ` is-${currentUser.toLowerCase()}` : ''}`}
                onClick={() => setAuthSheetOpen(true)}
                aria-label={currentUser ? `当前账户 ${currentUser}` : '登录账户'}
              >
                {currentUser ? (
                  <>
                    <i className={`acc-avatar ${currentUser === 'Flora' ? 'flora' : 'jerry'}`} aria-hidden="true">{currentUser[0]}</i>
                    <span>{currentUser}</span>
                  </>
                ) : (
                  <span>登录</span>
                )}
              </button>
            )}
            <button className="icon-btn" onClick={sync} disabled={!online || syncing} aria-label="同步数据">↻</button>
          </div>
        </div>
      </header>

      <main className="content">
        <div className="page-enter" key={page}>
          {page === 'home' && (
            <HomePage
              txBalances={txBalances}
              accountBalances={accountBalances}
              totalBalance={totalBalance}
              monthExpense={monthExpense}
              monthIncome={monthIncome}
              budgetDashboard={homeBudget}
              transactions={transactions}
              members={members}
              pendingForMe={pendingForMe}
              myPending={myPending}
              currentUser={currentUser}
              onOpenApprovals={() => setApprovalsSheetOpen(true)}
              onOpenTx={t => { setEditing(t); setPage('add') }}
              onOpenList={() => setPage('list')}
              onOpenStats={() => setPage('stats')}
              adminMode={adminMode}
              onOpenBudget={openBudgetEditor}
            />
          )}
          {page === 'add' && (
            <AddPage
              editing={editing}
              members={members}
              cat1={cat1}
              cat2={cat2}
              incomeCats={incomeCats}
              currentUser={currentUser}
              adminMode={adminMode}
              authEnabled={authEnabled}
              onRequestLogin={() => setAuthSheetOpen(true)}
              onCancel={() => { setEditing(null); setPage('home') }}
              onSubmit={submitTx}
              onDelete={doDelete}
            />
          )}
          {page === 'list' && (
            <ListPage
              txBalances={txBalances}
              transactions={transactions}
              onEdit={t => { setEditing(t); setPage('add') }}
              onDelete={doDelete}
              members={members}
              categories={categories}
              preset={billPreset}
              currentUser={currentUser}
              adminMode={adminMode}
              authEnabled={authEnabled}
              pendingTxIds={pendingTxIds}
            />
          )}
          {page === 'stats' && (
            <StatsPage
              transactions={transactions}
              categories={categories}
              members={members}
              budgets={budgets}
              monthNotes={monthNotes}
              currentUser={currentUser}
              adminMode={adminMode}
              isDark={isDark}
              onOpenTx={t => { setEditing(t); setPage('add') }}
              onOpenBudget={openBudgetEditor}
              onSaveMonthNote={saveMonthNote}
              onJumpBills={p => { setBillPreset({ ...p, key: Date.now() }); setPage('list') }}
            />
          )}
          {page === 'settings' && (
            <SettingsPage
              categories={categories}
              members={members}
              adminMode={adminMode}
              setAdminMode={setAdminMode}
              currentUser={currentUser}
              authEnabled={authEnabled}
              pendingForMe={pendingForMe}
              onOpenAuth={() => setAuthSheetOpen(true)}
              onLogoutUser={handleUserLogout}
              onOpenApprovals={() => setApprovalsSheetOpen(true)}
              onOpenBudget={openBudgetEditor}
              onSync={sync}
              onToast={setToast}
              fontSize={fontSize}
              onFontSizeChange={setFontSize}
              theme={theme}
              onThemeChange={setTheme}
            />
          )}
        </div>
      </main>

      <nav className="tabbar">
        <Tab active={page === 'home'} label="首页" icon="⌂" onClick={() => setPage('home')} />
        <Tab active={page === 'list'} label="账单" icon="▤" onClick={() => setPage('list')} />
        <button className="fab" onClick={() => { setEditing(null); setPage('add') }}>＋<span>记一笔</span></button>
        <Tab active={page === 'stats'} label="统计" icon="◒" onClick={() => setPage('stats')} />
        <Tab active={page === 'settings'} label="设置" icon="⚙" onClick={() => setPage('settings')} />
      </nav>

      <BudgetEditor
        open={budgetEditorState.open}
        initialAccount={budgetEditorState.account}
        budgets={budgets}
        categories={categories}
        members={members}
        transactions={transactions}
        onClose={() => setBudgetEditorState(s => ({ ...s, open: false }))}
        onSave={saveBudgets}
      />

      <AuthSheet
        open={authSheetOpen}
        currentUser={currentUser}
        authEnabled={authEnabled}
        onClose={() => setAuthSheetOpen(false)}
        onLogin={handleUserLogin}
        onLogout={handleUserLogout}
      />

      <ApprovalsSheet
        open={approvalsSheetOpen}
        approvals={approvals}
        currentUser={currentUser}
        adminMode={adminMode}
        onClose={() => setApprovalsSheetOpen(false)}
        onApprove={handleApprove}
        onReject={handleReject}
        onBatchDecide={handleBatchDecide}
        onCancelRequest={handleCancelRequest}
      />

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}

function Tab({ active, label, icon, onClick }: { active: boolean; label: string; icon: string; onClick: () => void }) {
  return <button className={`tab ${active ? 'active' : ''}`} onClick={onClick}><span>{icon}</span><small>{label}</small></button>
}

function PaceBar({ barPct, pacePct, status, showMarker = true }: { barPct: number; pacePct: number; status: BudgetHealth; showMarker?: boolean }) {
  const clampedPace = Math.min(100, Math.max(0, pacePct))
  return (
    <div className="budget-track" aria-hidden="true">
      <i className={`budget-fill is-${status}`} style={{ width: `${Math.max(barPct > 0 ? 2 : 0, Math.min(100, barPct))}%` }} />
      {showMarker && clampedPace > 0 && clampedPace < 100 && (
        <span className="budget-pace-marker" style={{ left: `${clampedPace}%` }} title={`时间进度 ${clampedPace.toFixed(0)}%`} />
      )}
    </div>
  )
}

function HomeBudgetCard({
  dashboard,
  adminMode,
  onManage,
  onOpenStats,
}: {
  dashboard: ReturnType<typeof computeBudgetDashboard>
  adminMode: boolean
  onManage: (account?: string) => void
  onOpenStats: () => void
}) {
  const isScoped = dashboard.accountScope !== 'ALL'
  const titleText = isScoped ? `${dashboard.monthLabel}预算 · ${dashboard.accountScope}` : `${dashboard.monthLabel}预算`
  if (!dashboard.hasAnyBudget) {
    return (
      <section className="panel budget-home-card is-empty">
        <div className="budget-home-empty">
          <div>
            <strong>{isScoped ? `${dashboard.accountScope} 本月预算` : '各账户本月预算'}</strong>
            <small>{adminMode ? '按各账户配置总预算与分类上限，实时盯紧节奏' : '暂未设置预算，由管理员统一配置'}</small>
          </div>
          {adminMode
            ? <button type="button" className="budget-cta-btn" onClick={() => onManage(dashboard.accountScope)}>配置预算 ›</button>
            : <span className="budget-readonly-pill">管理员管理</span>}
        </div>
      </section>
    )
  }

  // When not logged in (ALL scope), show compact per-account progress rows (NO combined household budget).
  if (!isScoped) {
    return (
      <section className="panel budget-home-card">
        <div className="panel-head">
          <div className="panel-title">{dashboard.monthLabel}各账户预算</div>
          {adminMode
            ? <button type="button" className="panel-link" onClick={() => onManage('Jerry')}>管理 ›</button>
            : <button type="button" className="panel-link" onClick={onOpenStats}>详情 ›</button>}
        </div>
        <div className="budget-row-list">
          {dashboard.memberRows.map(row => (
            row.metrics ? (
              <BudgetProgressRow
                key={row.scopeKey}
                item={row}
                kind="member"
                showPaceMarker={dashboard.isCurrentMonth}
                onClick={onOpenStats}
              />
            ) : (
              <div className="budget-row-card is-unset" key={row.scopeKey}>
                <div className="budget-row-top">
                  <div className="budget-row-id">
                    <i className={`acc-avatar ${accountTone(row.label)}`} aria-hidden="true">{row.label.slice(0, 1).toUpperCase()}</i>
                    <div><strong>{row.label}</strong><small>本月已支出 {yuan(row.spentCents)}</small></div>
                  </div>
                  <span className="budget-readonly-pill">未设预算</span>
                </div>
              </div>
            )
          ))}
        </div>
      </section>
    )
  }

  const m = dashboard.totalMetrics
  const alertParts: string[] = []
  if (dashboard.overCount > 0) alertParts.push(`${dashboard.overCount}项超支`)
  if (dashboard.warnCount > 0) alertParts.push(`${dashboard.warnCount}项预警`)

  return (
    <section className="panel budget-home-card">
      <div className="panel-head">
        <div className="budget-title-group">
          <div className="panel-title">{titleText}</div>
          {m && <span className={`budget-pill is-${m.status}`}>{budgetStatusLabel(m.status)}</span>}
        </div>
        {adminMode
          ? <button type="button" className="panel-link" onClick={() => onManage(dashboard.accountScope)}>管理 ›</button>
          : <button type="button" className="panel-link" onClick={onOpenStats}>详情 ›</button>}
      </div>

      {m ? (
        <>
          <div className="budget-home-numbers">
            <div className="budget-home-main">
              <strong className={m.remainingCents < 0 ? 'budget-text-over' : ''}>
                {m.remainingCents < 0 ? `超支 ${yuan(Math.abs(m.remainingCents))}` : `剩余 ${yuan(m.remainingCents)}`}
              </strong>
              <span>已花 {yuan(m.spentCents)} / {yuan(m.budgetCents)}（{m.pct.toFixed(0)}%）</span>
            </div>
          </div>
          <PaceBar barPct={m.barPct} pacePct={m.pacePct} status={m.status} showMarker={dashboard.isCurrentMonth} />
          <div className="budget-home-meta">
            <span>日均可用 <strong>{yuan(m.dailyRemainingCents)}</strong></span>
            <span>预计月底 <strong className={m.projectedOverCents > 0 ? 'budget-text-over' : ''}>{yuan(m.projectedCents)}</strong></span>
            <span>
              {alertParts.length
                ? <strong className={dashboard.overCount > 0 ? 'budget-text-over' : 'budget-text-warn'}>{alertParts.join(' · ')}</strong>
                : `时间进度 ${m.pacePct.toFixed(0)}%`}
            </span>
          </div>
        </>
      ) : (
        <div className="budget-home-subonly">
          <span>已设置 {dashboard.categoryRows.length} 个分类预算 · {dashboard.memberRows.length} 个账户预算</span>
          <strong>{alertParts.length ? alertParts.join(' · ') : '当前节奏正常'}</strong>
        </div>
      )}
    </section>
  )
}

function AccountCard({
  account,
  balance,
  transactions,
  month,
  fullWidth = false,
}: {
  account: Member
  balance: number
  transactions: Transaction[]
  month: { start: string; end: string }
  fullWidth?: boolean
}) {
  const e = sum(transactions.filter(t => t.member === account.name && t.type === 'expense' && t.date >= month.start && t.date <= month.end))
  const i = sum(transactions.filter(t => t.member === account.name && t.type === 'income' && t.date >= month.start && t.date <= month.end))
  const balText = signedYuan(balance, 'balance')
  const expText = signedYuan(e, 'expense')
  const incText = signedYuan(i, 'income')
  return (
    <div className={`account-card${fullWidth ? ' account-card-full' : ''}`} data-account={account.name}>
      <div className="account-name">
        <span className="account-identity">
          {fullWidth
            ? <span className="avatar-stack" aria-hidden="true"><i className="acc-avatar jerry">J</i><i className="acc-avatar flora">F</i></span>
            : <i className={`acc-avatar ${accountTone(account.name)}`} aria-hidden="true">{account.name.slice(0, 1).toUpperCase()}</i>}
          <span>{account.name}</span>
        </span>
        {fullWidth && <span className="account-tag">共同账户</span>}
      </div>
      {fullWidth
        ? <div className="account-metrics">
            <div><small>余额</small><strong className={amountClass(balance, 'balance')}>{balText}</strong></div>
            <div><small>本月支出</small><strong className={amountClass(e, 'expense')}>{expText}</strong></div>
            <div><small>本月收入</small><strong className={amountClass(i, 'income')}>{incText}</strong></div>
          </div>
        : <>
            <div className="account-primary-balance"><small>余额</small><strong className={amountClass(balance, 'balance')}>{balText}</strong></div>
            <div className="account-sub-metrics">
              <div><small>本月支出</small><strong className={amountClass(e, 'expense')}>{expText}</strong></div>
              <div><small>本月收入</small><strong className={amountClass(i, 'income')}>{incText}</strong></div>
            </div>
          </>}
    </div>
  )
}

function HomePage({
  txBalances,
  accountBalances,
  totalBalance,
  monthExpense,
  monthIncome,
  budgetDashboard,
  transactions,
  members,
  pendingForMe,
  myPending,
  currentUser,
  adminMode,
  onOpenApprovals,
  onOpenTx,
  onOpenList,
  onOpenStats,
  onOpenBudget,
}: {
  txBalances: Map<string, number>
  accountBalances: Map<string, number>
  totalBalance: number
  monthExpense: number
  monthIncome: number
  budgetDashboard: ReturnType<typeof computeBudgetDashboard>
  transactions: Transaction[]
  members: Member[]
  pendingForMe: number
  myPending: number
  currentUser: AuthMember | null
  adminMode: boolean
  onOpenApprovals: () => void
  onOpenTx: (t: Transaction) => void
  onOpenList: () => void
  onOpenStats: () => void
  onOpenBudget: (account?: string) => void
}) {
  const { primary, joint } = orderHomeAccounts(members)
  const month = monthRange()
  const monthNet = monthIncome - monthExpense
  return (
    <>
      <section className="hero-card">
        <div className="hero-head">
          <div className="account-name">全部账户</div>
          <span className={`hero-tag${monthNet < 0 ? ' is-negative' : monthNet === 0 ? ' is-zero' : ''}`}>本月结余 {signedYuan(monthNet, 'balance')}</span>
        </div>
        <div className="hero-metrics">
          <div className="is-primary"><small>总余额</small><strong className={amountClass(totalBalance, 'balance')}>{signedYuan(totalBalance, 'balance')}</strong></div>
          <div><small>本月支出</small><strong className={amountClass(monthExpense, 'expense')}>{signedYuan(monthExpense, 'expense')}</strong></div>
          <div><small>本月收入</small><strong className={amountClass(monthIncome, 'income')}>{signedYuan(monthIncome, 'income')}</strong></div>
        </div>
      </section>
      {(pendingForMe > 0 || myPending > 0) && (
        <button type="button" className={`approval-banner${pendingForMe > 0 ? ' is-action' : ''}`} onClick={onOpenApprovals}>
          <div>
            <strong>
              {pendingForMe > 0 ? `有 ${pendingForMe} 笔共同账户变更待你审批` : `你有 ${myPending} 笔共同账户提交待对方审批`}
            </strong>
            <small>{pendingForMe > 0 ? '通过前暂不计入余额、统计与预算' : `等待 ${currentUser ? partnerOf(currentUser) : '对方'} 确认后正式计入`}</small>
          </div>
          <span>查看 ›</span>
        </button>
      )}
      <section className="account-grid">
        {primary.map(a => <AccountCard key={a.id} account={a} balance={accountBalances.get(a.name) ?? 0} transactions={transactions} month={month} />)}
        {joint.map(a => <AccountCard key={a.id} account={a} balance={accountBalances.get(a.name) ?? 0} transactions={transactions} month={month} fullWidth />)}
      </section>
      <HomeBudgetCard dashboard={budgetDashboard} adminMode={adminMode} onManage={onOpenBudget} onOpenStats={onOpenStats} />
      <section className="panel tx-panel">
        <div className="panel-head">
          <div className="panel-title">最近 5 笔</div>
          {transactions.length > 0 && <button type="button" className="panel-link" onClick={onOpenList}>查看全部 ›</button>}
        </div>
        {transactions.slice(0, 5).map(t => <TxRow key={t.id} tx={t} balanceAfter={txBalances.get(t.id) ?? 0} onClick={() => onOpenTx(t)} />)}
        {!transactions.length && <div className="empty">还没有记录，点击底部 ＋ 记一笔。</div>}
      </section>
    </>
  )
}

function AddPage({
  editing,
  members,
  cat1,
  cat2,
  incomeCats,
  currentUser,
  adminMode,
  authEnabled,
  onRequestLogin,
  onCancel,
  onSubmit,
  onDelete,
}: {
  editing: Transaction | null
  members: Member[]
  cat1: Category[]
  cat2: Category[]
  incomeCats: Category[]
  currentUser: AuthMember | null
  adminMode: boolean
  authEnabled: boolean
  onRequestLogin: () => void
  onCancel: () => void
  onSubmit: (d: Partial<Transaction>, keep?: boolean) => Promise<Transaction | undefined>
  onDelete: (tx: Transaction) => Promise<boolean>
}) {
  const activeMembers = useMemo(() => members.filter(m => m.is_active), [members])
  const allowedNames = useMemo(
    () => allowedCreateMembers(activeMembers.map(m => m.name), currentUser, adminMode),
    [activeMembers, currentUser, adminMode]
  )
  const editableMembers = useMemo(
    () => activeMembers.filter(m => allowedNames.includes(m.name)),
    [activeMembers, allowedNames]
  )
  const [form, setForm] = useState<Partial<Transaction>>(editing ? { ...editing } : defaultTx())
  const [amountInput, setAmountInput] = useState(() => centsToInputString(editing?.amount_cents))
  const [deleting, setDeleting] = useState(false)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)

  const editPerm = editing
    ? resolveEditPermission(editing, currentUser, adminMode, authEnabled)
    : (authEnabled && !adminMode && !currentUser ? 'login_required' : 'direct')
  const isLocked = editPerm === 'locked'
  const needsLogin = editPerm === 'login_required'

  useEffect(() => {
    if (editing) return
    if (!form.member || !allowedNames.includes(form.member)) {
      const preferred = (currentUser && allowedNames.includes(currentUser))
        ? currentUser
        : (editableMembers[0]?.name || activeMembers[0]?.name || '')
      if (preferred && form.member !== preferred) {
        setForm(f => ({ ...f, member: preferred }))
      }
    }
  }, [editing, editableMembers, activeMembers, allowedNames, currentUser, form.member])

  const pickDifferentMember = (from: string) =>
    activeMembers.find(m => m.name !== from)?.name || ''

  const switchType = (nextType: TxType) => {
    if (isLocked) return
    setForm(f => {
      if (f.type === nextType) return f
      const from = f.member || editableMembers[0]?.name || activeMembers[0]?.name || ''
      if (nextType === 'transfer') {
        const nextTo = f.to_member && f.to_member !== from ? f.to_member : pickDifferentMember(from)
        return { ...f, type: 'transfer', category1: '', category2: '', to_member: nextTo }
      }
      if (nextType === 'income') {
        const validIncome = incomeCats.some(c => c.name === f.category1) ? f.category1 : ''
        return { ...f, type: 'income', category1: validIncome, category2: '', to_member: null }
      }
      const validExp1 = cat1.some(c => c.name === f.category1) ? f.category1 : ''
      const validExp2 = cat2.some(c => c.name === f.category2) ? f.category2 : ''
      return { ...f, type: 'expense', category1: validExp1, category2: validExp2, to_member: null }
    })
  }

  const set = (k: keyof Transaction, v: unknown) => setForm(f => ({ ...f, [k]: v }))

  const swapAccounts = () => {
    if (isLocked) return
    setForm(f => ({ ...f, member: f.to_member || f.member, to_member: f.member || f.to_member }))
  }

  const submit = async (keep = false) => {
    if (deleting || savingRef.current || isLocked) return
    if (needsLogin) { onRequestLogin(); return }
    const parsedCents = parseYuanToCents(amountInput)
    savingRef.current = true
    setSaving(true)
    try {
      const payload: Partial<Transaction> = { ...form, amount_cents: parsedCents ?? 0 }
      const saved = await onSubmit(payload, keep)
      if (keep && saved) {
        setAmountInput('')
        setForm(f => ({
          ...defaultTx(),
          type: f.type,
          member: f.member,
          to_member: f.type === 'transfer' ? f.to_member : null,
          date: f.date,
          category1: f.type === 'transfer' ? '' : f.category1,
          category2: f.type === 'expense' ? f.category2 : '',
        }))
      }
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const remove = async () => {
    if (!editing || deleting || savingRef.current || isLocked) return
    if (needsLogin) { onRequestLogin(); return }
    setDeleting(true)
    try {
      if (await onDelete(editing)) onCancel()
    } finally {
      setDeleting(false)
    }
  }

  const txType = (form.type || 'expense') as TxType
  const income = txType === 'income'
  const transfer = txType === 'transfer'
  const busy = deleting || saving
  const willRequireApproval = !adminMode && Boolean(currentUser) && (
    editPerm === 'approval' || txInvolvesJoint(form.member, transfer ? form.to_member : null)
  )
  const partnerName = currentUser ? partnerOf(currentUser) : '对方'
  const accountOptionsList = editing && isLocked ? activeMembers : editableMembers

  return (
    <>
      <div className="page-head">
        <button className="back" onClick={onCancel} disabled={busy} aria-label="返回">‹</button>
        <h2>{editing ? (isLocked ? '查看记录' : '编辑记录') : '记一笔'}</h2>
      </div>
      <div className="form panel form-card" aria-busy={busy}>
        {needsLogin && (
          <div className="perm-banner is-warn">
            <span>请先登录 Jerry 或 Flora 账户后再记账或修改</span>
            <button type="button" className="avg-fill-chip" onClick={onRequestLogin}>去登录</button>
          </div>
        )}
        {isLocked && editing && (
          <div className="perm-banner is-lock">
            <span>这是 {editing.member} 的个人账户记录，当前登录为 {currentUser}，仅可查看。</span>
          </div>
        )}
        {!isLocked && !needsLogin && willRequireApproval && (
          <div className="perm-banner is-approval">
            <span>涉及共同账户 Jerry&Flora，提交后将发给 {partnerName} 审批，通过后才正式计入。</span>
          </div>
        )}

        <div className="segmented segmented-pill segmented-3">
          <button type="button" disabled={isLocked} className={txType === 'expense' ? 'selected is-expense' : ''} onClick={() => switchType('expense')}>支出</button>
          <button type="button" disabled={isLocked} className={txType === 'income' ? 'selected is-income' : ''} onClick={() => switchType('income')}>收入</button>
          <button type="button" disabled={isLocked} className={txType === 'transfer' ? 'selected is-transfer' : ''} onClick={() => switchType('transfer')}>转账</button>
        </div>

        <label className={`amount-hero is-${txType}`}>
          <span className="amount-hero-label">金额</span>
          <div className="amount-hero-input">
            <span className="amount-currency">¥</span>
            <input
              aria-label="金额"
              inputMode="decimal"
              type="text"
              disabled={isLocked}
              value={amountInput}
              onChange={e => {
                const next = e.target.value
                setAmountInput(next)
                set('amount_cents', parseYuanToCents(next) ?? 0)
              }}
              placeholder="0.00"
            />
          </div>
        </label>

        <label>
          {transfer ? '转账说明' : '项目 / 用途'}
          <input
            autoFocus={!isLocked}
            disabled={isLocked}
            value={form.project || ''}
            onChange={e => set('project', e.target.value)}
            placeholder={transfer ? '例如：每月共同账户储蓄、代付报销' : '例如：买菜、工资'}
          />
        </label>

        {transfer ? (
          <>
            <label>日期<DateWheelPicker value={form.date || today()} onChange={v => !isLocked && set('date', v)} title="选择记账日期" ariaLabel="日期" /></label>
            <div className="transfer-account-row">
              <label>
                转出账户
                <select
                  aria-label="转出账户"
                  disabled={isLocked}
                  value={form.member || ''}
                  onChange={e => {
                    const nextFrom = e.target.value
                    setForm(f => ({
                      ...f,
                      member: nextFrom,
                      to_member: f.to_member === nextFrom ? pickDifferentMember(nextFrom) : f.to_member,
                    }))
                  }}
                >
                  {accountOptionsList.map(m => <option key={m.id}>{m.name}</option>)}
                </select>
              </label>
              <button type="button" className="transfer-swap-btn" disabled={isLocked || (Boolean(currentUser) && !adminMode && !allowedNames.includes(form.to_member || ''))} onClick={swapAccounts} aria-label="互换转出和转入账户" title="互换账户">⇄</button>
              <label>
                转入账户
                <select
                  aria-label="转入账户"
                  disabled={isLocked}
                  value={form.to_member || ''}
                  onChange={e => set('to_member', e.target.value)}
                >
                  <option value="">请选择</option>
                  {activeMembers.map(m => <option key={m.id}>{m.name}</option>)}
                </select>
              </label>
            </div>
            <p className="hint transfer-hint">内部转账只调整各账户余额，不计入家庭支出、收入和预算。</p>
          </>
        ) : (
          <>
            <div className="form-grid-2">
              <label>日期<DateWheelPicker value={form.date || today()} onChange={v => !isLocked && set('date', v)} title="选择记账日期" ariaLabel="日期" /></label>
              <label>账户<select disabled={isLocked} value={form.member || ''} onChange={e => set('member', e.target.value)}>{accountOptionsList.map(m => <option key={m.id}>{m.name}</option>)}</select></label>
            </div>
            <div className={income ? '' : 'form-grid-2'}>
              <label>
                {income ? '收入分类' : '分类1'}
                <select disabled={isLocked} value={form.category1 || ''} onChange={e => set('category1', e.target.value)}>
                  <option value="">请选择</option>
                  {(income ? incomeCats : cat1).map(c => <option key={c.id}>{c.name}</option>)}
                </select>
              </label>
              {!income && (
                <label>
                  分类2
                  <select disabled={isLocked} value={form.category2 || ''} onChange={e => set('category2', e.target.value)}>
                    <option value="">请选择</option>
                    {cat2.map(c => <option key={c.id}>{c.name}</option>)}
                  </select>
                </label>
              )}
            </div>
          </>
        )}

        <label>备注<textarea disabled={isLocked} value={form.note || ''} onChange={e => set('note', e.target.value)} placeholder="可选" rows={2} /></label>

        <div className="form-actions add-sticky-bar">
          {!editing ? (
            <div className="add-primary-row">
              <button className="secondary wide" onClick={() => void submit(true)} disabled={busy}>保存并继续</button>
              <button className="primary wide" onClick={() => void submit(false)} disabled={busy}>
                {saving ? '处理中…' : willRequireApproval ? '提交审批' : '保存'}
              </button>
            </div>
          ) : (
            <>
              <button className="primary wide" onClick={() => void submit(false)} disabled={busy || isLocked}>
                {isLocked ? '仅限本人修改' : saving ? '处理中…' : willRequireApproval ? '提交修改审批' : '保存'}
              </button>
              {isLocked ? (
                <button className="secondary wide" onClick={onCancel} disabled={busy}>返回</button>
              ) : (
                <div className="edit-secondary-row">
                  <button className="secondary wide" onClick={onCancel} disabled={busy}>返回</button>
                  <button type="button" className="danger wide" onClick={() => void remove()} disabled={busy}>
                    {deleting ? '处理中…' : willRequireApproval ? '申请删除' : '删除这笔记录'}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  )
}

function TxRow({ tx, balanceAfter, onClick }: { tx: Transaction; balanceAfter: number; onClick?: () => void }) {
  const badge = txMonogram(tx)
  const subtitle = tx.type === 'transfer'
    ? `${tx.date} · ${tx.member} → ${tx.to_member || '未指定'}`
    : `${tx.date} · ${tx.member}${tx.category1 ? ` · ${tx.category1}` : ''}${tx.category2 ? ` · ${tx.category2}` : ''}`
  return (
    <button className="tx-row" onClick={onClick}>
      <span className={`tx-avatar tone-${badge.tone}`} aria-hidden="true">{badge.label}</span>
      <div className="tx-main">
        <strong>{tx.project}</strong>
        <small>{subtitle}</small>
      </div>
      <div className="tx-right">
        <strong className={amountClass(tx.amount_cents, tx.type)}>{signedYuan(tx.amount_cents, tx.type)}</strong>
        <small className="tx-balance">本笔后余额 {yuan(balanceAfter)}</small>
      </div>
    </button>
  )
}

function ListPage({
  txBalances,
  transactions,
  onEdit,
  onDelete,
  members,
  categories,
  preset,
  currentUser,
  adminMode,
  authEnabled,
  pendingTxIds,
}: {
  txBalances: Map<string, number>
  transactions: Transaction[]
  onEdit: (t: Transaction) => void
  onDelete: (t: Transaction) => Promise<boolean>
  members: Member[]
  categories: Category[]
  preset?: BillPreset
  currentUser: AuthMember | null
  adminMode: boolean
  authEnabled: boolean
  pendingTxIds: Set<string>
}) {
  const [q, setQ] = useState('')
  const [type, setType] = useState('')
  const [member, setMember] = useState('')
  const [category1, setCategory1] = useState('')
  const [category2, setCategory2] = useState('')
  const [sort, setSort] = useState('date')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [showMoreFilters, setShowMoreFilters] = useState(false)

  useEffect(() => {
    if (!preset || !preset.key) return
    setQ('')
    setType(preset.type ?? '')
    setMember(preset.member ?? '')
    setCategory1(preset.category1 ?? '')
    setCategory2(preset.category2 ?? '')
    setStart(preset.start ?? '')
    setEnd(preset.end ?? '')
    setSort('date')
    if (preset.member || preset.category1 || preset.category2) setShowMoreFilters(true)
  }, [preset?.key])

  const categoryOptions = (field: 'category1' | 'category2') => Array.from(new Set([
    ...categories.filter(c => c.is_active && (field === 'category2' ? c.type === 'expense_category2' : c.type === 'expense_category1' || c.type === 'income_category')).map(c => c.name),
    ...transactions.map(t => t[field]).filter((name): name is string => Boolean(name)),
  ])).sort((a, b) => a.localeCompare(b, 'zh-CN'))

  const filtered = filterBills(transactions, { q, type, member, category1, category2, sort, start, end })
  const filteredExpense = sum(filtered.filter(t => t.type === 'expense'))
  const filteredIncome = sum(filtered.filter(t => t.type === 'income'))
  const filteredTransfer = sum(filtered.filter(t => t.type === 'transfer'))
  const filteredNet = filteredIncome - filteredExpense
  const hasDateChip = Boolean(start || end)
  const extraCount = (member ? 1 : 0) + (category1 ? 1 : 0) + (category2 ? 1 : 0)

  const clearExtraFilters = () => {
    setMember('')
    setCategory1('')
    setCategory2('')
  }

  return (
    <>
      <div className="page-head page-head-split">
        <h2>账单</h2>
        <span className="count-pill">共 {filtered.length} 笔</span>
      </div>
      <section className="panel filter-panel compact-filter-panel">
        <div className="bill-search-row">
          <input className="search-input" aria-label="搜索项目、备注" value={q} onChange={e => setQ(e.target.value)} placeholder="搜索项目、备注…" />
          <button
            type="button"
            className={`filter-toggle-btn${showMoreFilters || extraCount > 0 ? ' is-active' : ''}`}
            aria-expanded={showMoreFilters}
            onClick={() => setShowMoreFilters(v => !v)}
          >
            筛选{extraCount > 0 ? ` · ${extraCount}` : ''}
          </button>
        </div>

        <div className="bill-quick-row">
          <div className="bill-type-chips" role="group" aria-label="类型筛选">
            {[
              { value: '', label: '全部' },
              { value: 'expense', label: '支出' },
              { value: 'income', label: '收入' },
              { value: 'transfer', label: '转账' },
            ].map(opt => (
              <button
                key={opt.value || 'all'}
                type="button"
                className={type === opt.value ? 'selected' : ''}
                onClick={() => {
                  setType(opt.value)
                  if (opt.value === 'income' || opt.value === 'transfer') setSort('date')
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <select
            className="bill-sort-pill"
            aria-label="账单排序"
            value={sort}
            onChange={e => { setSort(e.target.value); if (e.target.value === 'expense-desc') setType('expense') }}
          >
            <option value="date">最新 ↓</option>
            <option value="expense-desc">支出最高 ↓</option>
          </select>
        </div>

        {showMoreFilters && (
          <div className="bill-more-drawer">
            <div className="bill-more-grid">
              <select aria-label="账户筛选" value={member} onChange={e => setMember(e.target.value)}>
                <option value="">全部账户</option>
                {members.filter(m => m.is_active).map(m => <option key={m.id}>{m.name}</option>)}
              </select>
              <select aria-label="分类1筛选" value={category1} onChange={e => setCategory1(e.target.value)}>
                <option value="">全部分类1</option>
                {categoryOptions('category1').map(name => <option key={name} value={name}>{name}</option>)}
              </select>
              <select aria-label="分类2筛选" value={category2} onChange={e => setCategory2(e.target.value)}>
                <option value="">全部分类2</option>
                {categoryOptions('category2').map(name => <option key={name} value={name}>{name}</option>)}
              </select>
            </div>
            {extraCount > 0 && (
              <div className="bill-more-actions">
                <button type="button" className="avg-fill-link" onClick={clearExtraFilters}>清空更多筛选</button>
              </div>
            )}
          </div>
        )}

        {hasDateChip && (
          <div className="filter-chip-row">
            <button type="button" className="filter-chip" onClick={() => { setStart(''); setEnd('') }} aria-label="清除日期筛选">
              <span>{start || '不限'} ~ {end || '不限'}</span>
              <i aria-hidden="true">×</i>
            </button>
          </div>
        )}

        {filtered.length > 0 && (
          <div className="filter-summary">
            <span>支出 <strong className={amountClass(filteredExpense, 'expense')}>{signedYuan(filteredExpense, 'expense')}</strong></span>
            <span>收入 <strong className={amountClass(filteredIncome, 'income')}>{signedYuan(filteredIncome, 'income')}</strong></span>
            <span>净额 <strong className={amountClass(filteredNet, 'balance')}>{signedYuan(filteredNet, 'balance')}</strong></span>
            {filteredTransfer > 0 && <span>转账 <strong className="transfer">{yuan(filteredTransfer)}</strong></span>}
          </div>
        )}
      </section>
      <section className="panel list-panel">
        {filtered.map(t => {
          const perm = resolveEditPermission(t, currentUser, adminMode, authEnabled)
          const hasPending = pendingTxIds.has(t.id)
          return (
            <div key={t.id} className="tx-wrap">
              <TxRow tx={t} balanceAfter={txBalances.get(t.id) ?? 0} onClick={() => onEdit(t)} />
              <div className="tx-row-trailing">
                {hasPending && <span className="tx-status-chip is-pending">待审</span>}
                {perm === 'locked'
                  ? <span className="tx-status-chip is-locked" title={`仅 ${t.member} 可修改`}>只读</span>
                  : <DeleteTransactionButton tx={t} onDelete={onDelete} />}
              </div>
            </div>
          )
        })}
        {!filtered.length && <div className="empty"><i className="empty-icon" aria-hidden="true">▤</i><span>没有匹配的账单记录</span></div>}
      </section>
    </>
  )
}

function BudgetProgressRow({
  item,
  kind,
  showPaceMarker,
  onClick,
}: {
  item: BudgetRowItem
  kind: 'category1' | 'member'
  showPaceMarker: boolean
  onClick: () => void
}) {
  const m = item.metrics!
  const mono = kind === 'category1'
    ? categoryMonogram(item.label)
    : { label: item.label.slice(0, 1).toUpperCase(), tone: accountTone(item.label) }
  return (
    <button type="button" className="budget-row-card" onClick={onClick}>
      <div className="budget-row-top">
        <div className="budget-row-id">
          {kind === 'category1'
            ? <span className={`tx-avatar budget-avatar tone-${mono.tone}`} aria-hidden="true">{mono.label}</span>
            : <i className={`acc-avatar ${mono.tone}`} aria-hidden="true">{mono.label}</i>}
          <div>
            <strong>{item.label}</strong>
            <small>{yuan(item.spentCents)} / {yuan(item.budgetCents)}</small>
          </div>
        </div>
        <div className="budget-row-right">
          <span className={`budget-pill is-${m.status}`}>{m.pct.toFixed(0)}%</span>
          <small className={m.remainingCents < 0 ? 'budget-text-over' : ''}>
            {m.remainingCents < 0 ? `超 ${yuan(Math.abs(m.remainingCents))}` : `余 ${yuan(m.remainingCents)}`}
          </small>
        </div>
      </div>
      <PaceBar barPct={m.barPct} pacePct={m.pacePct} status={m.status} showMarker={showPaceMarker} />
      <div className="budget-row-foot">
        <span>{m.remainingDays > 0 ? `日均可用 ${yuan(m.dailyRemainingCents)}` : '预算周期已结束'}</span>
        <span>预计月底 {yuan(m.projectedCents)} ›</span>
      </div>
    </button>
  )
}

function BudgetCenterSection({
  dashboard,
  adminMode,
  onEdit,
  onSelectAccount,
  onDrillDown,
}: {
  dashboard: ReturnType<typeof computeBudgetDashboard>
  adminMode: boolean
  onEdit: (account?: string) => void
  onSelectAccount: (account: string) => void
  onDrillDown: (preset: Omit<BillPreset, 'key'>) => void
}) {
  const m = dashboard.totalMetrics
  const isScoped = dashboard.accountScope !== 'ALL'
  const scopedMemberParam = isScoped ? dashboard.accountScope : undefined
  // Leave headroom above max bar so percentages >= 100% clearly poke past the dashed 100% line.
  const maxHistoryPct = Math.max(120, ...dashboard.history.map(h => h.pct))
  const lineBottomPct = (100 / maxHistoryPct) * 100
  // Combined "ALL" view has NO household-level budget — show only each account's own budget card.
  if (!isScoped) {
    return (
      <section className="panel chart budget-center">
        <div className="chart-head">
          <div className="budget-title-group">
            <div className="panel-title">各账户月度预算</div>
            <span className="budget-month-badge">{dashboard.monthLabel}</span>
          </div>
          {adminMode
            ? <button type="button" className="budget-edit-btn" onClick={() => onEdit('Jerry')}>编辑预算</button>
            : <span className="budget-readonly-pill">仅管理员可改</span>}
        </div>
        <div className="budget-row-list" style={{ marginTop: 10 }}>
          {dashboard.memberRows.map(row => (
            row.metrics ? (
              <BudgetProgressRow
                key={row.scopeKey}
                item={row}
                kind="member"
                showPaceMarker={dashboard.isCurrentMonth}
                onClick={() => onSelectAccount(row.scopeKey)}
              />
            ) : (
              <button type="button" className="budget-row-card is-unset" key={row.scopeKey} onClick={() => onSelectAccount(row.scopeKey)}>
                <div className="budget-row-top">
                  <div className="budget-row-id">
                    <i className={`acc-avatar ${accountTone(row.label)}`} aria-hidden="true">{row.label.slice(0, 1).toUpperCase()}</i>
                    <div><strong>{row.label}</strong><small>本月已支出 {yuan(row.spentCents)}</small></div>
                  </div>
                  <span className="budget-readonly-pill">未设预算 ›</span>
                </div>
              </button>
            )
          ))}
        </div>
        <p className="hint" style={{ margin: '10px 2px 0' }}>
          点击任意账户查看其分类预算与近 6 个月达成率。
        </p>
      </section>
    )
  }

  return (
    <section className="panel chart budget-center">
      <div className="chart-head">
        <div className="budget-title-group">
          <div className="panel-title">{dashboard.accountScope} 月度预算中心</div>
          <span className="budget-month-badge">{dashboard.monthLabel}</span>
        </div>
        {adminMode
          ? (
            <button type="button" className="budget-edit-btn" onClick={() => onEdit(dashboard.accountScope)}>
              {dashboard.hasAnyBudget ? '编辑预算' : '设置预算'}
            </button>
          )
          : <span className="budget-readonly-pill">仅管理员可改</span>}
      </div>

      {!dashboard.hasAnyBudget ? (
        <div className="budget-center-empty">
          <strong>{isScoped ? `暂未设置 ${dashboard.accountScope} 的月度预算` : '还没有设置月度预算'}</strong>
          <p className="hint" style={{ margin: '4px 0 12px' }}>
            {adminMode
              ? '按每个账户配置总预算与分类预算，家庭总览自动汇总并追踪 6 个月达成率。'
              : '所有人的预算由管理员在「设置 → 管理员」中按账户统一配置。'}
          </p>
          {adminMode && (
            <button type="button" className="primary" onClick={() => onEdit(dashboard.accountScope)}>
              立即配置预算
            </button>
          )}
        </div>
      ) : (
        <>
          {m && (
            <div className="budget-overview-box">
              <div className="budget-overview-head">
                <div>
                  <small>{isScoped ? `${dashboard.accountScope} 月度预算 · ${dashboard.monthLabel}` : `家庭总预算（自动汇总） · ${dashboard.monthLabel}`}</small>
                  <strong className={m.remainingCents < 0 ? 'budget-text-over' : ''}>
                    {m.remainingCents < 0 ? `超支 ${yuan(Math.abs(m.remainingCents))}` : `剩余 ${yuan(m.remainingCents)}`}
                  </strong>
                </div>
                <span className={`budget-pill is-${m.status}`}>{budgetStatusLabel(m.status)} · {m.pct.toFixed(0)}%</span>
              </div>
              <PaceBar barPct={m.barPct} pacePct={m.pacePct} status={m.status} showMarker={dashboard.isCurrentMonth} />
              <div className="budget-pace-caption">
                <span>已用 {m.pct.toFixed(1)}%</span>
                {dashboard.isCurrentMonth && (
                  <span>时间进度 {m.pacePct.toFixed(1)}%（第 {dashboard.elapsedDays}/{dashboard.totalDays} 天）</span>
                )}
              </div>
              <div className="budget-overview-tiles">
                <div><small>已花 / 预算</small><strong>{yuan(m.spentCents)} / {compactAxisYuan(m.budgetCents / 100)}</strong></div>
                <div><small>日均可用</small><strong>{yuan(m.dailyRemainingCents)}</strong></div>
                <div><small>预计月底</small><strong className={m.projectedOverCents > 0 ? 'budget-text-over' : ''}>{yuan(m.projectedCents)}</strong></div>
              </div>
            </div>
          )}

          {dashboard.categorySumCents > 0 && dashboard.totalBudgetCents > 0 && dashboard.diffFromTotalCents !== 0 && (
            <div className={`budget-recon-banner${dashboard.diffFromTotalCents > 0 ? ' is-warn' : ' is-info'}`}>
              <span>{isScoped ? `${dashboard.accountScope} 分类合计` : '各分类汇总合计'} {yuan(dashboard.categorySumCents)}</span>
              <strong>
                {dashboard.diffFromTotalCents > 0
                  ? `比总预算多出 ${yuan(dashboard.diffFromTotalCents)}`
                  : `比总预算少 ${yuan(Math.abs(dashboard.diffFromTotalCents))}`}
              </strong>
            </div>
          )}

          {dashboard.categoryRows.length > 0 && (
            <div className="budget-group">
              <div className="budget-group-head">
                <strong>{isScoped ? `${dashboard.accountScope} 分类预算` : '分类预算（全账户汇总）'}</strong>
                {adminMode && <button type="button" className="panel-link" onClick={() => onEdit(dashboard.accountScope)}>调整 ›</button>}
              </div>
              <div className="budget-row-list">
                {dashboard.categoryRows.map(row => (
                  <BudgetProgressRow
                    key={row.scopeKey}
                    item={row}
                    kind="category1"
                    showPaceMarker={dashboard.isCurrentMonth}
                    onClick={() => onDrillDown({
                      type: 'expense',
                      member: scopedMemberParam,
                      category1: row.scopeKey === '未分类' ? '' : row.scopeKey,
                      start: dashboard.start,
                      end: dashboard.end,
                    })}
                  />
                ))}
              </div>
            </div>
          )}

          {dashboard.unbudgetedCategoryRows.length > 0 && (
            <div className="budget-unbudgeted">
              <div className="budget-unbudgeted-head">
                <span>未设预算分类本月已支出 <strong>{yuan(dashboard.unbudgetedSpentCents)}</strong></span>
                {adminMode && <button type="button" className="avg-fill-link" onClick={() => onEdit(dashboard.accountScope)}>去设置</button>}
              </div>
              <div className="budget-unbudgeted-chips">
                {dashboard.unbudgetedCategoryRows.map(row => (
                  <button
                    key={row.scopeKey}
                    type="button"
                    onClick={() => onDrillDown({
                      type: 'expense',
                      member: scopedMemberParam,
                      category1: row.scopeKey === '未分类' ? '' : row.scopeKey,
                      start: dashboard.start,
                      end: dashboard.end,
                    })}
                  >
                    {row.label} {yuan(row.spentCents)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {dashboard.memberRows.length > 0 && (
            <div className="budget-group">
              <div className="budget-group-head">
                <strong>各账户预算拆分</strong>
                <span className="hint" style={{ margin: 0 }}>点击切换查看详情</span>
              </div>
              <div className="budget-row-list">
                {dashboard.memberRows.map(row => (
                  <BudgetProgressRow
                    key={row.scopeKey}
                    item={row}
                    kind="member"
                    showPaceMarker={dashboard.isCurrentMonth}
                    onClick={() => onSelectAccount(row.scopeKey)}
                  />
                ))}
              </div>
            </div>
          )}

          {dashboard.totalBudgetCents > 0 && (
            <div className="budget-group">
              <div className="budget-group-head">
                <strong>{isScoped ? `近 6 个月 ${dashboard.accountScope} 预算达成率` : '近 6 个月总预算达成率'}</strong>
                <span className="hint" style={{ margin: 0 }}>虚线 = 100% 上限</span>
              </div>
              <div className="budget-history-chart">
                <div className="budget-history-bars-area">
                  <div className="budget-history-line" style={{ bottom: `${lineBottomPct}%` }} aria-hidden="true" />
                  {dashboard.history.map(point => {
                    const barHeightPct = point.spentCents > 0
                      ? Math.max(4, Math.min(100, (point.pct / maxHistoryPct) * 100))
                      : 2
                    return (
                      <div className="budget-history-bar-slot" key={point.month}>
                        <div
                          className={`budget-history-bar is-${point.status}`}
                          style={{ height: `${barHeightPct}%` }}
                          title={`${point.month}: ${yuan(point.spentCents)} / ${yuan(point.budgetCents)}`}
                        >
                          <span className={`budget-history-pct is-${point.status}`}>{point.pct}%</span>
                        </div>
                      </div>
                    )
                  })}
                </div>
                <div className="budget-history-labels">
                  {dashboard.history.map(point => (
                    <span className="budget-history-label" key={point.month}>{point.label}</span>
                  ))}
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  )
}

function StatsPage({
  transactions,
  categories,
  members,
  budgets,
  monthNotes,
  currentUser,
  adminMode,
  isDark,
  onOpenTx,
  onOpenBudget,
  onSaveMonthNote,
  onJumpBills,
}: {
  transactions: Transaction[]
  categories: Category[]
  members: Member[]
  budgets: Budget[]
  monthNotes: Record<string, string>
  currentUser: AuthMember | null
  adminMode: boolean
  isDark: boolean
  onOpenTx: (t: Transaction) => void
  onOpenBudget: (account?: string) => void
  onSaveMonthNote: (month: string, note: string) => Promise<void>
  onJumpBills: (preset: Omit<BillPreset, 'key'>) => void
}) {
  type StatsSubView = 'overview' | 'trend' | 'structure' | 'compare'
  const [statsView, setStatsView] = useState<StatsSubView>('overview')
  const [start, setStart] = useState(monthRange().start)
  const [end, setEnd] = useState(monthRange().end)
  const [statsAccount, setStatsAccount] = useState<string>(() => currentUser ?? 'ALL')
  const [account1, setAccount1] = useState<string>(() => currentUser ?? 'ALL')
  const [account2, setAccount2] = useState<string>(() => currentUser ?? 'ALL')
  const [incomeAccount, setIncomeAccount] = useState<string>(() => currentUser ?? 'ALL')
  const [trendMonths, setTrendMonths] = useState<6 | 12>(6)
  const [balanceAccount, setBalanceAccount] = useState<string>(() => currentUser ?? 'ALL')

  useEffect(() => {
    const next = currentUser ?? 'ALL'
    setStatsAccount(next)
    setAccount1(next)
    setAccount2(next)
    setIncomeAccount(next)
    setBalanceAccount(next)
  }, [currentUser])

  const selectGlobalAccount = (next: string) => {
    setStatsAccount(next)
    setAccount1(next)
    setAccount2(next)
    setIncomeAccount(next)
    setBalanceAccount(next)
  }

  const activeMembers = useMemo(() => members.filter(m => m.is_active), [members])
  const tx = useMemo(() => transactions.filter(t => t.date >= start && t.date <= end), [transactions, start, end])
  const scopedTx = useMemo(
    () => (statsAccount === 'ALL' ? tx : tx.filter(t => t.member === statsAccount)),
    [tx, statsAccount]
  )
  const nonTransferCount = useMemo(() => scopedTx.filter(t => t.type !== 'transfer').length, [scopedTx])
  const transferOutTotal = useMemo(
    () => sum(tx.filter(t => t.type === 'transfer' && (statsAccount === 'ALL' || t.member === statsAccount))),
    [tx, statsAccount]
  )
  const transferInTotal = useMemo(
    () => (statsAccount === 'ALL' ? 0 : sum(tx.filter(t => t.type === 'transfer' && t.to_member === statsAccount))),
    [tx, statsAccount]
  )
  const insights = useMemo(() => computePeriodInsights(transactions, start, end, today(), statsAccount), [transactions, start, end, statsAccount])
  const trend = useMemo(() => computeMonthlyTrend(transactions, end, trendMonths, statsAccount), [transactions, end, trendMonths, statsAccount])
  const balanceSeries = useMemo(() => computeCumulativeBalanceSeries(transactions, balanceAccount, end, trendMonths), [transactions, balanceAccount, end, trendMonths])
  const topExpenses = useMemo(() => computeTopExpenses(scopedTx, 5), [scopedTx])
  const matrix = useMemo(() => computePayerBeneficiaryMatrix(tx, activeMembers.map(m => m.name)), [tx, activeMembers])
  const personalCompare = useMemo(() => computeMonthlyPersonalCompare(transactions, end, 6), [transactions, end])
  const budgetDashboard = useMemo(
    () => computeBudgetDashboard(transactions, budgets, categories, members, end, today(), statsAccount),
    [transactions, budgets, categories, members, end, statsAccount]
  )

  const filtered1 = account1 === 'ALL' ? tx : tx.filter(t => t.member === account1)
  const filtered2 = account2 === 'ALL' ? tx : tx.filter(t => t.member === account2)
  const filteredIncome = incomeAccount === 'ALL' ? tx : tx.filter(t => t.member === incomeAccount)
  const displayNet = insights.savingsShareLabel ? insights.savingsAttributedNet : insights.net
  const savingsBarPct = insights.savingsRatePct === null ? 0 : Math.max(0, Math.min(100, insights.savingsRatePct))

  const prevMonthR = periodRange('prevMonth')
  const monthR = periodRange('month')
  const yearR = periodRange('year')
  const activeQuick =
    start === prevMonthR.start && end === prevMonthR.end ? 'prevMonth'
      : start === monthR.start && end === monthR.end ? 'month'
        : start === yearR.start && end === yearR.end ? 'year'
          : ''

  const axisTickColor = isDark ? '#94a3b8' : '#64748b'
  const gridStroke = isDark ? 'rgba(148,163,184,.16)' : 'rgba(15,23,42,.08)'
  const [focusRestore, setFocusRestore] = useState(false)
  const savedOverviewScroll = useRef(0)

  const openDeepSection = (view: StatsSubView) => {
    savedOverviewScroll.current = typeof window !== 'undefined' ? (window.scrollY || 0) : 0
    setStatsView(view)
    window.scrollTo?.({ top: 0, behavior: 'auto' })
  }

  const returnToOverview = () => {
    setFocusRestore(true)
    setStatsView('overview')
  }

  useEffect(() => {
    if (statsView !== 'overview' || !focusRestore) return
    const targetY = savedOverviewScroll.current
    const run = () => {
      window.scrollTo?.({ top: targetY, behavior: 'auto' })
      setFocusRestore(false)
    }
    if (typeof window.requestAnimationFrame === 'function') {
      const raf = window.requestAnimationFrame(run)
      return () => window.cancelAnimationFrame?.(raf)
    }
    const timer = window.setTimeout(run, 0)
    return () => window.clearTimeout(timer)
  }, [statsView, focusRestore])

  const renderDateControls = (label: string) => (
    <>
      <div className="period-cards">
        <div className="quick-range" role="group" aria-label={label}>
          <span className="quick-range-title">快速设置</span>
          <button type="button" className={activeQuick === 'prevMonth' ? 'selected' : ''} onClick={() => { setStart(prevMonthR.start); setEnd(prevMonthR.end) }}>上月</button>
          <button type="button" className={activeQuick === 'month' ? 'selected' : ''} onClick={() => { setStart(monthR.start); setEnd(monthR.end) }}>本月</button>
          <button type="button" className={activeQuick === 'year' ? 'selected' : ''} onClick={() => { setStart(yearR.start); setEnd(yearR.end) }}>今年</button>
        </div>
      </div>
      <div className="panel date-range-panel">
        <div className="date-range">
          <DateWheelPicker value={start} onChange={setStart} title="选择开始日期" ariaLabel="开始日期" />
          <span className="date-sep">至</span>
          <DateWheelPicker value={end} onChange={setEnd} title="选择结束日期" ariaLabel="结束日期" />
        </div>
      </div>
    </>
  )

  const netStroke = isDark ? '#0A84FF' : '#007AFF'
  const tooltipStyle = {
    borderRadius: 12,
    backgroundColor: isDark ? '#1e293b' : '#ffffff',
    border: isDark ? '1px solid rgba(148,163,184,.24)' : '1px solid rgba(15,23,42,.08)',
    color: isDark ? '#f8fafc' : '#0f172a',
    boxShadow: isDark ? '0 10px 28px -8px rgba(0,0,0,.55)' : '0 10px 28px -8px rgba(15,23,42,.18)',
  }

  if (statsView === 'overview') {
    return (
      <>
        <div className="page-head"><h2>统计</h2></div>

        {renderDateControls('快速设置时间范围')}

        <div className="stats-account-bar" role="group" aria-label="统计账户筛选">
          <button type="button" className={statsAccount === 'ALL' ? 'selected' : ''} onClick={() => selectGlobalAccount('ALL')}>全部账户</button>
          {activeMembers.map(m => (
            <button
              key={m.id}
              type="button"
              className={statsAccount === m.name ? 'selected' : ''}
              onClick={() => selectGlobalAccount(m.name)}
            >
              {m.name}
            </button>
          ))}
        </div>

        <div className="two-cards stats-kpi-grid">
          <div className="stat-card kpi-expense">
            <small><i className="kpi-dot" />总支出</small>
            <strong className={amountClass(insights.expense, 'expense')}>{signedYuan(insights.expense, 'expense')}</strong>
            <span className={`kpi-delta is-${deltaTone(insights.expenseDeltaPct, true)}`}>{formatDelta(insights.expenseDeltaPct)}</span>
          </div>
          <div className="stat-card kpi-income">
            <small><i className="kpi-dot" />总收入</small>
            <strong className={amountClass(insights.income, 'income')}>{signedYuan(insights.income, 'income')}</strong>
            <span className={`kpi-delta is-${deltaTone(insights.incomeDeltaPct, false)}`}>{formatDelta(insights.incomeDeltaPct)}</span>
          </div>
        </div>

        <div className="two-cards stats-kpi-grid">
          <div className="stat-card kpi-balance">
            <small><i className="kpi-dot" />净结余</small>
            <strong className={amountClass(displayNet, 'balance')}>{signedYuan(displayNet, 'balance')}</strong>
            <span className={`kpi-delta is-${deltaTone(insights.netDeltaPct, false)}`}>{formatDelta(insights.netDeltaPct)}</span>
            {insights.savingsShareLabel && insights.savingsAttributedJointExpense > 0 && (
              <span className="health-sub">含共同 {insights.savingsShareLabel} · {compactAxisYuan(insights.savingsAttributedJointExpense / 100)}</span>
            )}
            {insights.isJointAccount && insights.income === 0 && (
              <span className="health-sub">共同账户无收入</span>
            )}
          </div>
          <div className="stat-card kpi-count">
            <small><i className="kpi-dot" />收支笔数</small>
            <strong>{nonTransferCount}<span className="unit"> 笔</span></strong>
            <span className="kpi-delta is-flat">
              {statsAccount === 'ALL'
                ? (transferOutTotal > 0 ? `另有转账 ${compactAxisYuan(transferOutTotal / 100)}` : `共统计 ${insights.elapsedDays} 天`)
                : (transferOutTotal > 0 || transferInTotal > 0
                    ? `转出 ${compactAxisYuan(transferOutTotal / 100)} · 转入 ${compactAxisYuan(transferInTotal / 100)}`
                    : `共统计 ${insights.elapsedDays} 天`)}
            </span>
          </div>
        </div>

        <div className="two-cards stats-health-grid">
          <div className="stat-card health-card">
            <small>储蓄率</small>
            <strong className={insights.savingsRatePct === null ? 'is-zero' : insights.savingsRatePct < 0 ? 'expense' : 'balance'}>
              {insights.savingsRatePct === null ? '—' : `${insights.savingsRatePct.toFixed(1)}%`}
            </strong>
            <div className="health-bar-track"><i style={{ width: `${savingsBarPct}%` }} /></div>
            <span className="health-sub">
              {insights.isJointAccount && insights.income === 0
                ? '已按 5:4 归入个人'
                : insights.income <= 0
                  ? '当前区间暂无收入'
                  : '净结余 ÷ 总收入'}
            </span>
          </div>
          <div className="stat-card health-card">
            <small>日均支出</small>
            <strong className={amountClass(insights.dailyAvgExpense, 'expense')}>{yuan(insights.dailyAvgExpense)}</strong>
            <span className="health-sub">{insights.projectedExpense !== null ? `照此节奏预计 ${yuan(insights.projectedExpense)}` : `区间共 ${insights.totalDays} 天`}</span>
          </div>
        </div>

        <BudgetCenterSection
          dashboard={budgetDashboard}
          adminMode={adminMode}
          onEdit={onOpenBudget}
          onSelectAccount={selectGlobalAccount}
          onDrillDown={onJumpBills}
        />

        <section className="stats-cards-section" aria-label="深度分析入口">
          <div className="stats-section-title">深度分析</div>
          <div className="stats-entry-list">
            <button type="button" className="stats-entry-row" onClick={() => openDeepSection('trend')}>
              <i className="entry-icon is-indigo" aria-hidden="true">↗</i>
              <div className="stats-entry-copy">
                <strong>趋势与资产</strong>
                <small>月度收支趋势 · 累计余额曲线 · 月度明细表</small>
                <span className="stats-entry-meta">
                  {trend.avgExpense > 0 ? `月均支出 ${compactAxisYuan(trend.avgExpense)}` : '近 6 / 12 月变化'}
                  {balanceSeries.length ? ` · 期末 ${compactAxisYuan(balanceSeries[balanceSeries.length - 1].balance)}` : ''}
                </span>
              </div>
              <span className="stats-entry-chevron" aria-hidden="true">›</span>
            </button>

            <button type="button" className="stats-entry-row" onClick={() => openDeepSection('structure')}>
              <i className="entry-icon is-rose" aria-hidden="true">◒</i>
              <div className="stats-entry-copy">
                <strong>结构与榜单</strong>
                <small>支出分类 1/2 · 收入构成 · 大额支出 Top 5</small>
                <span className="stats-entry-meta">
                  {topExpenses.length ? `最高单笔 ${compactAxisYuan(topExpenses[0].amount_cents / 100)}` : '当前区间无支出'}
                </span>
              </div>
              <span className="stats-entry-chevron" aria-hidden="true">›</span>
            </button>

            <button type="button" className="stats-entry-row" onClick={() => openDeepSection('compare')}>
              <i className="entry-icon is-emerald" aria-hidden="true">▦</i>
              <div className="stats-entry-copy">
                <strong>对比与分担</strong>
                <small>按账户对比 · 谁付钱 × 给谁花 · 垫付差额</small>
                <span className="stats-entry-meta">
                  {matrix.grandTotal > 0 ? `交叉合计 ${compactAxisYuan(matrix.grandTotal / 100)}` : `${activeMembers.length} 个账户横评`}
                </span>
              </div>
              <span className="stats-entry-chevron" aria-hidden="true">›</span>
            </button>
          </div>
        </section>
      </>
    )
  }

  const subTitleMap: Record<Exclude<StatsSubView, 'overview'>, string> = {
    trend: '趋势与资产',
    structure: '结构与榜单',
    compare: '对比与分担',
  }

  const nonZeroTrend = trend.points.filter(p => p.expense > 0)
  const highestExpMonth = nonZeroTrend.length
    ? nonZeroTrend.reduce((best, p) => (p.expense > best.expense ? p : best), nonZeroTrend[0])
    : null
  const lowestExpMonth = nonZeroTrend.length
    ? nonZeroTrend.reduce((best, p) => (p.expense < best.expense ? p : best), nonZeroTrend[0])
    : null

  const jerryForFlora = matrix.cells['Jerry']?.['FOR Flora'] || 0
  const floraForJerry = matrix.cells['Flora']?.['FOR Jerry'] || 0
  const proxyDiff = jerryForFlora - floraForJerry

  return (
    <div className="page-enter" key={`stats-${statsView}`}>
      <div className="page-head page-head-split">
        <div className="stats-detail-head">
          <button type="button" className="back" onClick={returnToOverview} aria-label="返回统计概览">‹</button>
          <h2>{subTitleMap[statsView]}</h2>
        </div>
        <span className="budget-month-badge">{start} ~ {end}</span>
      </div>

      {renderDateControls('深度分析时间范围')}

      {statsView !== 'compare' && (
        <div className="stats-account-bar" role="group" aria-label="深度分析账户筛选">
          <button type="button" className={statsAccount === 'ALL' ? 'selected' : ''} onClick={() => selectGlobalAccount('ALL')}>全部账户</button>
          {activeMembers.map(m => (
            <button
              key={m.id}
              type="button"
              className={statsAccount === m.name ? 'selected' : ''}
              onClick={() => selectGlobalAccount(m.name)}
            >
              {m.name}
            </button>
          ))}
        </div>
      )}

      {statsView === 'trend' && <>
        <section id="sec-trend" className="panel chart">
        <div className="chart-head">
          <div className="panel-title-wrap">
            <div className="panel-title">月度收支趋势</div>
            {insights.savingsShareLabel && <span className="hint" style={{ margin: 0 }}>含共同 {insights.savingsShareLabel}</span>}
            {insights.isJointAccount && <span className="hint" style={{ margin: 0 }}>共同支出按 5:4 归入个人</span>}
          </div>
          <div className="mini-toggle" role="group" aria-label="趋势时间范围">
            <button type="button" className={trendMonths === 6 ? 'selected' : ''} onClick={() => setTrendMonths(6)}>近6月</button>
            <button type="button" className={trendMonths === 12 ? 'selected' : ''} onClick={() => setTrendMonths(12)}>近12月</button>
          </div>
        </div>
        {trend.points.some(p => p.expense > 0 || p.income > 0) ? (
          <>
            <div className="trend-wrap">
              <ResponsiveContainer width="100%" height={220}>
                <ComposedChart data={trend.points} margin={{ top: 12, right: 8, left: -12, bottom: 0 }}>
                  <defs>
                    <linearGradient id="trendExpGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#10b981" /><stop offset="100%" stopColor="#059669" />
                    </linearGradient>
                    <linearGradient id="trendIncGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#f87171" /><stop offset="100%" stopColor="#dc2626" />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={gridStroke} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: axisTickColor }} axisLine={false} tickLine={false} />
                  <YAxis tickFormatter={compactAxisYuan} tick={{ fontSize: 10, fill: axisTickColor }} axisLine={false} tickLine={false} width={56} />
                  <Tooltip contentStyle={tooltipStyle} formatter={(v, name) => [moneyLabel(Number(v)), String(name)]} />
                  {trend.avgExpense > 0 && (
                    <ReferenceLine
                      y={trend.avgExpense}
                      stroke={isDark ? '#34d399' : '#059669'}
                      strokeDasharray="4 4"
                      strokeOpacity={0.75}
                    />
                  )}
                  <Bar dataKey="expense" name="支出" fill="url(#trendExpGrad)" radius={[5, 5, 2, 2]} maxBarSize={18} />
                  <Bar dataKey="income" name="收入" fill="url(#trendIncGrad)" radius={[5, 5, 2, 2]} maxBarSize={18} />
                  <Line type="monotone" dataKey="net" name="净结余" stroke={netStroke} strokeWidth={2.2} dot={{ r: 3, fill: netStroke, stroke: isDark ? '#0f172a' : '#fff', strokeWidth: 1.5 }} activeDot={{ r: 5 }} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <div className="chart-legend">
              <span><i className="legend-square expense-square" />支出</span>
              <span><i className="legend-square income-square" />收入</span>
              <span><i className="legend-line net-line" />净结余</span>
              {trend.avgExpense > 0 && <span className="legend-avg"><i className="legend-line avg-line" />月均支出 {compactAxisYuan(trend.avgExpense)}</span>}
            </div>
          </>
        ) : <div className="empty"><i className="empty-icon" aria-hidden="true">▤</i><span>暂无月度收支数据</span></div>}
        </section>

        {highestExpMonth && lowestExpMonth && (
          <div className="two-cards stats-kpi-grid">
            <div className="stat-card">
              <small>最高支出月 · {highestExpMonth.label}</small>
              <strong className="expense">{moneyLabel(highestExpMonth.expense)}</strong>
            </div>
            <div className="stat-card">
              <small>最省支出月 · {lowestExpMonth.label}</small>
              <strong className="balance">{moneyLabel(lowestExpMonth.expense)}</strong>
            </div>
          </div>
        )}

        <section id="sec-balance" className="panel chart">
        <div className="chart-head">
          <div className="panel-title">累计总余额曲线</div>
          <select aria-label="余额曲线账户" value={balanceAccount} onChange={e => setBalanceAccount(e.target.value)}>
            <option value="ALL">全部账户</option>
            {activeMembers.map(m => <option key={m.id} value={m.name}>{m.name}</option>)}
          </select>
        </div>
        {balanceSeries.length ? (
          <>
            <div className="trend-wrap">
              <ResponsiveContainer width="100%" height={200}>
                <AreaChart data={balanceSeries} margin={{ top: 12, right: 10, left: -10, bottom: 0 }}>
                  <defs>
                    <linearGradient id="balAreaGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={netStroke} stopOpacity={isDark ? 0.28 : 0.2} />
                      <stop offset="100%" stopColor={netStroke} stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={gridStroke} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: axisTickColor }} axisLine={false} tickLine={false} />
                  <YAxis tickFormatter={compactAxisYuan} tick={{ fontSize: 10, fill: axisTickColor }} axisLine={false} tickLine={false} width={58} />
                  <Tooltip contentStyle={tooltipStyle} formatter={(v) => [moneyLabel(Number(v)), '累计余额']} />
                  <Area type="monotone" dataKey="balance" stroke={netStroke} strokeWidth={2.4} fill="url(#balAreaGrad)" dot={{ r: 3, fill: netStroke, stroke: isDark ? '#0f172a' : '#fff', strokeWidth: 1.5 }} activeDot={{ r: 5 }} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <div className="curve-footnote">期末累计余额 <strong>{yuan((balanceSeries[balanceSeries.length - 1]?.balance || 0) * 100)}</strong></div>
          </>
        ) : <div className="empty">暂无余额数据。</div>}
        </section>

        {trend.points.some(p => p.expense > 0 || p.income > 0) && (
          <section className="panel chart">
            <div className="panel-head">
              <div className="panel-title">月度收支明细</div>
              {insights.savingsShareLabel && (
                <span className="hint" style={{ margin: 0 }}>含共同 {insights.savingsShareLabel}</span>
              )}
              {insights.isJointAccount && (
                <span className="hint" style={{ margin: 0 }}>共同支出按 5:4 归入个人</span>
              )}
            </div>
            <div className="matrix-wrap">
              <table className="cross-table">
                <thead>
                  <tr><th>月份</th><th>支出</th><th>收入</th><th>净结余</th><th>储蓄率</th></tr>
                </thead>
                <tbody>
                  {[...trend.points].reverse().map(p => {
                    const sr = p.savingsRatePct === null ? '—' : `${Math.round(p.savingsRatePct)}%`
                    return (
                      <tr key={p.month}>
                        <th>{p.month}</th>
                        <td className="expense">{p.expense ? moneyLabel(p.expense) : '—'}</td>
                        <td className="income">{p.income ? moneyLabel(p.income) : '—'}</td>
                        <td className={p.net < 0 ? 'expense' : ''}>{moneyLabel(p.net)}</td>
                        <td>{sr}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </>}

      {statsView === 'structure' && <>
        <section id="sec-top5" className="panel chart">
        <div className="panel-head"><div className="panel-title">大额支出 Top 5</div><span className="hint" style={{ margin: 0 }}>点击可编辑</span></div>
        {topExpenses.length ? (
          <div className="top-list">
            {topExpenses.map((t, idx) => {
              const badge = txMonogram(t)
              return (
                <button type="button" className="tx-row top-row" key={t.id} onClick={() => onOpenTx(t)}>
                  <span className={`rank-badge rank-${idx + 1}`}>{idx + 1}</span>
                  <span className={`tx-avatar tone-${badge.tone}`} aria-hidden="true">{badge.label}</span>
                  <div className="tx-main"><strong>{t.project}</strong><small>{t.date} · {t.member}{t.category1 ? ` · ${t.category1}` : ''}</small></div>
                  <div className="tx-right"><strong className="expense">{signedYuan(t.amount_cents, 'expense')}</strong></div>
                </button>
              )
            })}
          </div>
        ) : <div className="empty"><i className="empty-icon" aria-hidden="true">¥</i><span>当前区间没有支出记录</span></div>}
        </section>

        <div id="sec-pies">
      <PieSection
        title="支出分类1"
        centerLabel="总支出"
        isDark={isDark}
        tooltipStyle={tooltipStyle}
        data={groupBy(filtered1, 'category1')}
        account={account1}
        setAccount={setAccount1}
        members={members}
        onSelectSlice={name => onJumpBills({ type: 'expense', member: account1 === 'ALL' ? '' : account1, category1: name === '未分类' ? '' : name, start, end })}
      />
      <PieSection
        title="支出分类2"
        centerLabel="总支出"
        isDark={isDark}
        tooltipStyle={tooltipStyle}
        data={groupBy(filtered2, 'category2')}
        account={account2}
        setAccount={setAccount2}
        members={members}
        onSelectSlice={name => onJumpBills({ type: 'expense', member: account2 === 'ALL' ? '' : account2, category2: name === '未分类' ? '' : name, start, end })}
      />
      <PieSection
        title="收入构成"
        centerLabel="总收入"
        emptyText="当前区间没有收入"
        isDark={isDark}
        tooltipStyle={tooltipStyle}
        data={groupIncomeByCategory(filteredIncome)}
        account={incomeAccount}
        setAccount={setIncomeAccount}
        members={members}
        onSelectSlice={name => onJumpBills({ type: 'income', member: incomeAccount === 'ALL' ? '' : incomeAccount, category1: name === '未分类' ? '' : name, start, end })}
      />
        </div>
      </>}

      {statsView === 'compare' && <>
        <section id="sec-compare" className="panel chart">
          <div className="panel-head"><div className="panel-title">按账户对比</div><span className="hint" style={{ margin: 0 }}>全账户横评</span></div>
          <AccountBarChart
            isDark={isDark}
            tooltipStyle={tooltipStyle}
            data={activeMembers.map(m => ({
              name: m.name,
              支出: Math.round(sum(tx.filter(t => t.member === m.name && t.type === 'expense')) / 100),
              收入: Math.round(sum(tx.filter(t => t.member === m.name && t.type === 'income')) / 100),
            }))}
          />
        </section>

        {(jerryForFlora > 0 || floraForJerry > 0) && (
          <section className="panel chart">
            <div className="panel-title">垫付往来小结</div>
            <div className="proxy-summary-grid">
              <div><small>Jerry 为 Flora 垫付</small><strong>{yuan(jerryForFlora)}</strong></div>
              <div><small>Flora 为 Jerry 垫付</small><strong>{yuan(floraForJerry)}</strong></div>
              <div className="is-net">
                <small>净差额</small>
                <strong>
                  {proxyDiff === 0
                    ? '已两清'
                    : proxyDiff > 0
                      ? `Flora → Jerry ${yuan(proxyDiff)}`
                      : `Jerry → Flora ${yuan(Math.abs(proxyDiff))}`}
                </strong>
              </div>
            </div>
          </section>
        )}

        <section id="sec-matrix" className="panel chart">
        <div className="panel-head"><div className="panel-title">谁付钱 × 给谁花</div><span className="hint" style={{ margin: 0 }}>{statsAccount === 'ALL' ? '支出交叉明细' : '全账户对比'}</span></div>
        {matrix.grandTotal > 0 && matrix.beneficiaries.length ? (
          <div className="matrix-wrap">
            <table className="cross-table">
              <thead>
                <tr>
                  <th>付款账户 \ 对象</th>
                  {matrix.beneficiaries.map(b => <th key={b}>{b.replace(/^FOR\s*/, '')}</th>)}
                  <th>合计</th>
                </tr>
              </thead>
              <tbody>
                {matrix.payers.map(p => (
                  <tr key={p}>
                    <th>{p}</th>
                    {matrix.beneficiaries.map(b => {
                      const val = matrix.cells[p]?.[b] || 0
                      return <td key={b} className={val ? '' : 'is-zero'}>{val ? moneyLabel(Math.round(val / 100)) : '—'}</td>
                    })}
                    <td className="matrix-total">{matrix.rowTotals[p] ? moneyLabel(Math.round(matrix.rowTotals[p] / 100)) : '—'}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th>合计</th>
                  {matrix.beneficiaries.map(b => <td key={b}>{matrix.colTotals[b] ? moneyLabel(Math.round(matrix.colTotals[b] / 100)) : '—'}</td>)}
                  <td className="matrix-total">{moneyLabel(Math.round(matrix.grandTotal / 100))}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        ) : <div className="empty"><i className="empty-icon" aria-hidden="true">▦</i><span>当前区间没有支出交叉数据</span></div>}
        </section>

        <MonthlyPersonalCompareSection
          compare={personalCompare}
          monthNotes={monthNotes}
          adminMode={adminMode}
          onSaveNote={onSaveMonthNote}
        />
      </>}
    </div>
  )
}

function formatMonthRangeTag(rows: MonthlyPersonalCompareRow[]): string {
  if (!rows.length) return ''
  const newest = rows[0].month
  const oldest = rows[rows.length - 1].month
  if (oldest.slice(0, 4) === newest.slice(0, 4)) return `${oldest} ~ ${newest.slice(5, 7)}`
  return `${oldest} ~ ${newest}`
}

function CompareDiffPill({ diff }: { diff: number }) {
  if (Math.abs(diff) < 20000) {
    const label = diff === 0 ? '已持平' : `几乎持平 · ${diff > 0 ? '+' : '-'}${moneyLabel(Math.abs(diff) / 100)}`
    return <span className="pc-diff-pill is-flat">{label}</span>
  }
  if (diff > 0) return <span className="pc-diff-pill is-flora">F 多 {yuan(diff)}</span>
  return <span className="pc-diff-pill is-jerry">J 多 {yuan(Math.abs(diff))}</span>
}

function MonthlyPersonalCompareSection({
  compare,
  monthNotes,
  adminMode,
  onSaveNote,
}: {
  compare: { rows: MonthlyPersonalCompareRow[]; totalFlora: number; totalJerry: number; totalDiff: number }
  monthNotes: Record<string, string>
  adminMode: boolean
  onSaveNote: (month: string, note: string) => Promise<void>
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

  const visibleRows = compare.rows.filter(r => r.flora > 0 || r.jerry > 0 || Boolean(monthNotes[r.month]))

  return (
    <section className="panel chart pc-section" aria-label="月度个人支出对比">
      <div className="panel-head pc-head">
        <div>
          <div className="panel-title">月度个人支出对比</div>
          <small className="pc-subtitle">不含共同账户 · 差额 = Flora − Jerry{!adminMode ? ' · 原因仅管理员可改' : ''}</small>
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
                    <span>Flora <strong>{yuan(r.flora)}</strong></span>
                    <span><strong>{yuan(r.jerry)}</strong> Jerry</span>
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

function groupBy(tx: Transaction[], field: 'category1' | 'category2') {
  const map: Record<string, number> = {}
  tx.filter(t => t.type === 'expense').forEach(t => {
    const k = t[field] || '未分类'
    map[k] = (map[k] || 0) + t.amount_cents
  })
  return Object.entries(map).map(([name, value]) => ({ name, value: value / 100 })).sort((a, b) => b.value - a.value)
}

function PieSection({
  title,
  data,
  account,
  setAccount,
  members,
  centerLabel = '总支出',
  emptyText = '当前区间没有支出',
  isDark,
  tooltipStyle,
  onSelectSlice,
}: {
  title: string
  data: { name: string; value: number }[]
  account: string
  setAccount: (v: string) => void
  members: Member[]
  centerLabel?: string
  emptyText?: string
  isDark: boolean
  tooltipStyle: Record<string, unknown>
  onSelectSlice?: (name: string) => void
}) {
  const total = data.reduce((s, d) => s + d.value, 0)
  const palette = isDark ? PIE_COLORS_DARK : PIE_COLORS
  return (
    <section className="panel chart">
      <div className="chart-head">
        <div className="panel-title">{title}</div>
        <select value={account} onChange={e => setAccount(e.target.value)}>
          <option value="ALL">账户及合计</option>
          {members.filter(m => m.is_active).map(m => <option key={m.id} value={m.name}>{m.name}</option>)}
        </select>
      </div>
      {data.length ? (
        <>
          <div className="pie-wrap">
            <div className="pie-center-label">
              <small>{centerLabel}</small>
              <strong>{moneyLabel(total)}</strong>
            </div>
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie
                  data={data}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  outerRadius={90}
                  innerRadius={54}
                  cornerRadius={6}
                  paddingAngle={3}
                  stroke="none"
                  onClick={(entry: { name?: string }) => {
                    if (onSelectSlice && entry?.name) onSelectSlice(String(entry.name))
                  }}
                  label={(p: { value?: number; percent?: number }) => {
                    const ratio = Number(p.percent ?? 0)
                    if (ratio < 0.08) return ''
                    return compactPieYuan(Number(p.value ?? 0))
                  }}
                  labelLine={false}
                >
                  {data.map((_, i) => (
                    <Cell key={i} fill={palette[i % palette.length]} style={onSelectSlice ? { cursor: 'pointer' } : undefined} />
                  ))}
                </Pie>
                <Tooltip contentStyle={tooltipStyle} formatter={(v) => moneyLabel(Number(v))} />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <div className="pie-legend">
            {data.map((item, i) => {
              const pct = total ? Math.round((item.value / total) * 100) : 0
              const color = palette[i % palette.length]
              return (
                <button type="button" className="pie-legend-item pie-legend-btn" key={item.name} onClick={() => onSelectSlice?.(item.name)}>
                  <div className="pie-legend-row">
                    <span className="legend-dot" style={{ background: color }} />
                    <span className="legend-name">{item.name}</span>
                    <span className="legend-value">{moneyLabel(item.value)} · {pct}%{onSelectSlice ? ' ›' : ''}</span>
                  </div>
                  <div className="pie-bar-track"><i style={{ width: `${Math.max(item.value ? 3 : 0, pct)}%`, background: color }} /></div>
                </button>
              )
            })}
          </div>
        </>
      ) : <div className="empty"><i className="empty-icon" aria-hidden="true">◒</i><span>{emptyText}</span></div>}
    </section>
  )
}

function AccountBarChart({
  data,
  isDark,
  tooltipStyle,
}: {
  data: { name: string; 支出: number; 收入: number }[]
  isDark: boolean
  tooltipStyle: Record<string, unknown>
}) {
  if (!data.length) return <div className="empty">暂无账户数据</div>
  const tickColor = isDark ? '#94a3b8' : '#64748b'
  const nameColor = isDark ? '#e2e8f0' : '#0f172a'
  const gridStroke = isDark ? 'rgba(148,163,184,.16)' : 'rgba(15,23,42,.08)'
  return (
    <div className="account-bar-recharts">
      <div className="trend-wrap">
        <ResponsiveContainer width="100%" height={230}>
          <BarChart data={data} margin={{ top: 14, right: 10, left: -10, bottom: 4 }} barGap={6}>
            <defs>
              <linearGradient id="accExpGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#10b981" /><stop offset="100%" stopColor="#059669" />
              </linearGradient>
              <linearGradient id="accIncGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#f87171" /><stop offset="100%" stopColor="#dc2626" />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={gridStroke} />
            <XAxis dataKey="name" interval={0} tick={{ fontSize: 12, fill: nameColor, fontWeight: 700 }} axisLine={false} tickLine={false} />
            <YAxis tickFormatter={compactAxisYuan} tick={{ fontSize: 10, fill: tickColor }} axisLine={false} tickLine={false} width={56} />
            <Tooltip contentStyle={tooltipStyle} formatter={(v, name) => [moneyLabel(Number(v)), String(name)]} />
            <Bar dataKey="支出" fill="url(#accExpGrad)" radius={[6, 6, 2, 2]} maxBarSize={28} />
            <Bar dataKey="收入" fill="url(#accIncGrad)" radius={[6, 6, 2, 2]} maxBarSize={28} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="chart-legend">
        <span><i className="legend-square expense-square" />支出</span>
        <span><i className="legend-square income-square" />收入</span>
      </div>
    </div>
  )
}

function SettingsPage({
  categories,
  members,
  adminMode,
  setAdminMode,
  currentUser,
  authEnabled,
  pendingForMe,
  onOpenAuth,
  onLogoutUser,
  onOpenApprovals,
  onOpenBudget,
  onSync,
  onToast,
  fontSize,
  onFontSizeChange,
  theme,
  onThemeChange,
}: {
  categories: Category[]
  members: Member[]
  adminMode: boolean
  setAdminMode: (v: boolean) => void
  currentUser: AuthMember | null
  authEnabled: boolean
  pendingForMe: number
  onOpenAuth: () => void
  onLogoutUser: () => void
  onOpenApprovals: () => void
  onOpenBudget: (account?: string) => void
  onSync: () => Promise<void>
  onToast: (s: string) => void
  fontSize: FontSize
  onFontSizeChange: (value: FontSize) => void
  theme: ThemeMode
  onThemeChange: (value: ThemeMode) => void
}) {
  const [password, setPassword] = useState('')
  const doLogin = async () => {
    try {
      await api.loginAdmin(password)
      setAdminMode(true)
      onToast('管理员模式已开启')
    } catch (e) {
      onToast(e instanceof Error ? e.message : '登录失败')
    }
  }
  return (
    <>
      <div className="page-head"><h2>设置</h2></div>
      <section className="panel settings-card">
        <div className="settings-section-head">
          <i className="settings-head-icon is-indigo" aria-hidden="true">◎</i>
          <div className="panel-title">成员账户与审批</div>
        </div>
        <div className="identity-summary-row">
          <div className="account-identity">
            {currentUser
              ? <i className={`acc-avatar ${currentUser === 'Flora' ? 'flora' : 'jerry'}`} aria-hidden="true">{currentUser[0]}</i>
              : <i className="acc-avatar is-guest" aria-hidden="true">?</i>}
            <div>
              <strong>{currentUser ? `当前登录：${currentUser}` : authEnabled ? '尚未登录成员账户' : '免登录兼容模式'}</strong>
              <small className="hint" style={{ display: 'block', margin: '2px 0 0' }}>
                {currentUser
                  ? `可直改 ${currentUser}；涉及 Jerry&Flora 需 ${partnerOf(currentUser)} 审批`
                  : '支持密码 / PIN 登录及手机面容 ID 自动填充'}
              </small>
            </div>
          </div>
        </div>
        <div className="settings-btn-row">
          <button type="button" className="primary" onClick={onOpenAuth}>{currentUser ? '切换账户' : '成员登录'}</button>
          <button type="button" className="secondary" onClick={onOpenApprovals}>
            审批中心{pendingForMe > 0 ? ` (${pendingForMe})` : ''}
          </button>
        </div>
        {currentUser && (
          <button type="button" className="secondary wide" onClick={onLogoutUser}>退出 {currentUser} 登录</button>
        )}
      </section>
      <FontSettings value={fontSize} onChange={onFontSizeChange} theme={theme} onThemeChange={onThemeChange} />
      {!adminMode && (
        <section className="panel settings-card">
          <div className="settings-section-head">
            <i className="settings-head-icon is-amber" aria-hidden="true">⛨</i>
            <div className="panel-title">管理员</div>
          </div>
          <div className="hint">普通用户可以记账和查看；全员预算、分类/成员管理、导入导出需要管理员密码。</div>
          <input className="settings-password" type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="请输入管理员密码" />
          <button className="primary wide" onClick={doLogin}>进入管理员模式</button>
        </section>
      )}
      {adminMode && <AdminPanel categories={categories} members={members} onOpenBudget={onOpenBudget} onSync={onSync} onToast={onToast} />}
      <section className="panel settings-card">
        <div className="settings-section-head">
          <i className="settings-head-icon is-slate" aria-hidden="true">⌘</i>
          <div className="panel-title">设备信息</div>
        </div>
        <div className="device-id-row"><span>设备 ID</span><code>{api.deviceId()}</code></div>
        <button className="secondary wide" onClick={() => { localStorage.removeItem('expense-admin-token'); setAdminMode(false); onToast('已退出管理员模式') }}>退出管理员模式</button>
      </section>
    </>
  )
}

function AdminPanel({
  categories,
  members,
  onOpenBudget,
  onSync,
  onToast,
}: {
  categories: Category[]
  members: Member[]
  onOpenBudget: (account?: string) => void
  onSync: () => Promise<void>
  onToast: (s: string) => void
}) {
  const [newCat, setNewCat] = useState('')
  const [catType, setCatType] = useState<'expense_category1' | 'expense_category2' | 'income_category'>('expense_category1')
  const [newMember, setNewMember] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const addCat = async () => {
    try {
      if (!newCat.trim()) return
      await api.addCategory({ name: newCat.trim(), type: catType, sort_order: 100 })
      setNewCat('')
      await onSync()
      onToast('分类已添加')
    } catch (e) {
      onToast(e instanceof Error ? e.message : '添加失败')
    }
  }
  const addMem = async () => {
    try {
      if (!newMember.trim()) return
      await api.addMember({ name: newMember.trim(), sort_order: 100 })
      setNewMember('')
      await onSync()
      onToast('成员已添加')
    } catch (e) {
      onToast(e instanceof Error ? e.message : '添加失败')
    }
  }
  const doExport = async () => {
    try {
      const blob = await api.exportCsv()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'expense_export.csv'
      a.click()
      URL.revokeObjectURL(url)
      onToast('导出完成')
    } catch (e) {
      onToast(e instanceof Error ? e.message : '导出失败')
    }
  }
  const doImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const result = await api.importCsv(await file.text())
      await onSync()
      onToast(result.errors.length ? `导入 ${result.imported} 笔，${result.errors.length} 行失败` : `已导入 ${result.imported} 笔`)
    } catch (err) {
      onToast(err instanceof Error ? err.message : '导入失败')
    } finally {
      e.target.value = ''
    }
  }
  return (
    <section className="panel admin">
      <div className="panel-title">管理员</div>
      <div className="admin-block" style={{ borderTop: 0, paddingTop: 4, marginTop: 6 }}>
        <strong>全员预算管理</strong>
        <div className="hint">仅管理员可修改家庭总预算、分类预算与 Jerry / Flora / Jerry&Flora 各账户预算。</div>
        <button type="button" className="primary wide" onClick={() => onOpenBudget('Jerry')}>管理全员预算</button>
      </div>
      <div className="admin-block">
        <strong>数据导入导出</strong>
        <div className="import-export">
          <button className="secondary" onClick={doExport}>导出 CSV</button>
          <button className="secondary" onClick={() => fileRef.current?.click()}>导入 CSV</button>
          <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={doImport} />
        </div>
        <div className="hint">格式：项目、分类、分类2、年份函数、日期、月份函数、账户、金额。导出文件可直接再次导入。</div>
      </div>
      <div className="admin-block">
        <strong>新增分类</strong>
        <div className="inline">
          <select value={catType} onChange={e => setCatType(e.target.value as typeof catType)}>
            <option value="expense_category1">支出分类1</option>
            <option value="expense_category2">支出分类2</option>
            <option value="income_category">收入分类</option>
          </select>
          <input value={newCat} onChange={e => setNewCat(e.target.value)} placeholder="分类名称" />
          <button className="secondary" onClick={addCat}>添加</button>
        </div>
      </div>
      <div className="admin-block">
        <strong>新增成员</strong>
        <div className="inline">
          <input value={newMember} onChange={e => setNewMember(e.target.value)} placeholder="姓名（最多 5 人）" />
          <button className="secondary" onClick={addMem}>添加</button>
        </div>
      </div>
      <div className="admin-block">
        <strong>现有分类</strong>
        {categories.map(c => (
          <div className="manage-row" key={c.id}>
            <span className="manage-meta">
              {c.name}
              <span className={`type-badge ${c.type}`}>
                {c.type === 'expense_category1' ? '支出分类1' : c.type === 'expense_category2' ? '支出分类2' : c.type === 'income_category' ? '收入分类' : '旧数据'}
              </span>
            </span>
            <button
              className="delete-link"
              onClick={async () => {
                try {
                  await api.deleteCategory(c.id)
                  await onSync()
                  onToast('已删除')
                } catch (e) {
                  onToast(e instanceof Error ? e.message : '删除失败')
                }
              }}
            >
              删除
            </button>
          </div>
        ))}
      </div>
      <div className="admin-block">
        <strong>成员</strong>
        {members.map(m => (
          <div className="manage-row" key={m.id}>
            <span>{m.name}</span>
            <button
              className="delete-link"
              onClick={async () => {
                try {
                  await api.deleteMember(m.id)
                  await onSync()
                  onToast('已删除')
                } catch (e) {
                  onToast(e instanceof Error ? e.message : '删除失败')
                }
              }}
            >
              删除
            </button>
          </div>
        ))}
      </div>
      <div className="admin-block">
        <strong>数据备份</strong>
        <button
          className="secondary link-btn"
          onClick={async () => {
            try {
              const blob = await api.exportBackup()
              const url = URL.createObjectURL(blob)
              const a = document.createElement('a')
              a.href = url
              a.download = 'expense_backup.json'
              a.click()
              URL.revokeObjectURL(url)
              onToast('备份完成')
            } catch (e) {
              onToast(e instanceof Error ? e.message : '备份失败')
            }
          }}
        >
          下载数据备份
        </button>
      </div>
    </section>
  )
}
