import { useEffect, useMemo, useRef, useState } from 'react'
import { db } from './db'
import { saveTransactionLocally, syncTransactionBatch } from './transactionStore'
import { applyFontSize, readFontSize, type FontSize } from './fontPreferences'
import { FontSettings } from './FontSettings'
import { DateWheelPicker } from './DateWheelPicker'
import { DeleteTransactionButton } from './DeleteTransactionButton'
import { filterBills } from './billFilters'
import { balancesAfterTransactions } from './accountBalances'
import { orderHomeAccounts } from './accountLayout'
import {
  computeCumulativeBalanceSeries,
  computeMonthlyTrend,
  computePayerBeneficiaryMatrix,
  computePeriodInsights,
  computeTopExpenses,
  groupIncomeByCategory,
} from './statsInsights'
import * as api from './api'
import type { Category, Member, Transaction, TxType } from './types'
import { nowIso, monthRange, signedYuan, today, uid, yuan } from './utils'
import {
  Area,
  AreaChart,
  Bar,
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

const defaultTx = (): Partial<Transaction> => ({ id:uid(), project:'', date:today(), member:'', type:'expense', category1:'', category2:'', amount_cents:0, note:'', created_at:nowIso(), updated_at:nowIso(), device_id:api.deviceId(), is_deleted:false })
const PIE_COLORS=['#0f172a','#2563eb','#059669','#d97706','#e11d48','#7c3aed','#0891b2','#0d9488','#65a30d','#9333ea']
const amountClass = (cents: number, kind: 'expense' | 'income' | 'balance') => cents === 0 ? 'is-zero' : kind
const txMonogram = (tx: Transaction): { label: string; tone: string } => {
  if (tx.type === 'income') {
    const c = tx.category1 || ''
    if (c.includes('工资')) return { label: '薪', tone: 'income' }
    if (c.includes('奖')) return { label: '奖', tone: 'income' }
    if (c.includes('投资')) return { label: '投', tone: 'income' }
    if (c.includes('报销')) return { label: '报', tone: 'income' }
    if (c.includes('红包')) return { label: '礼', tone: 'income' }
    return { label: '收', tone: 'income' }
  }
  const c = tx.category1 || ''
  if (c.includes('伙食') || c.includes('餐') || c.includes('吃')) return { label: '食', tone: 'food' }
  if (c.includes('生活') || c.includes('日用') || c.includes('房')) return { label: '居', tone: 'life' }
  if (c.includes('水电') || c.includes('话费')) return { label: '账', tone: 'util' }
  if (c.includes('娱乐')) return { label: '乐', tone: 'fun' }
  if (c.includes('教育')) return { label: '学', tone: 'edu' }
  if (c.includes('服装')) return { label: '衣', tone: 'wear' }
  return { label: '支', tone: 'expense' }
}
const accountTone = (name: string) => name.toLowerCase().startsWith('f') ? 'flora' : 'jerry'
const compactAxisYuan = (value: number) => {
  const n = Number(value)
  const sign = n < 0 ? '-' : ''
  const abs = Math.abs(n)
  if (abs >= 10000) return `${sign}¥${(abs / 10000).toFixed(abs >= 100000 ? 0 : 1).replace(/\.0$/, '')}万`
  return `${sign}¥${Math.round(abs).toLocaleString('zh-CN')}`
}
const formatDelta = (pct: number | null) => pct === null ? '无上期对比' : `较上期 ${pct > 0 ? '+' : ''}${pct}%`
const deltaTone = (pct: number | null, invertGood = false) => {
  if (pct === null || pct === 0) return 'flat'
  const good = invertGood ? pct < 0 : pct > 0
  return good ? 'good' : 'warn'
}
const moneyLabel=(value:number)=>`¥${Math.round(Number(value)).toLocaleString('zh-CN')}`
const sum=(xs:Transaction[])=>xs.reduce((s,t)=>s+t.amount_cents,0)
const periodRange=(kind:'week'|'month'|'year')=>{
  const d=new Date(); const y=d.getFullYear(); const m=d.getMonth(); const day=d.getDate()
  if(kind==='year') return {start:`${y}-01-01`,end:`${y}-12-31`}
  if(kind==='month') { const end=new Date(y,m+1,0); return {start:`${y}-${String(m+1).padStart(2,'0')}-01`,end:`${y}-${String(m+1).padStart(2,'0')}-${String(end.getDate()).padStart(2,'0')}`} }
  const start=new Date(y,m,day-d.getDay()+1); const end=new Date(y,m,day-d.getDay()+7)
  const iso=(x:Date)=>`${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`
  return {start:iso(start),end:iso(end)}
}

export default function App(){
  const [page,setPage]=useState<'home'|'add'|'list'|'stats'|'settings'>('home')
  const [fontSize,setFontSize]=useState<FontSize>(readFontSize)
  const syncInFlight=useRef(false)
  useEffect(()=>applyFontSize(fontSize),[fontSize])
  const [transactions,setTransactions]=useState<Transaction[]>([]); const [categories,setCategories]=useState<Category[]>([]); const [members,setMembers]=useState<Member[]>([])
  const [syncing,setSyncing]=useState(false); const [online,setOnline]=useState(navigator.onLine); const [editing,setEditing]=useState<Transaction|null>(null); const [toast,setToast]=useState(''); const [adminMode,setAdminMode]=useState(Boolean(api.adminToken())); const [pendingCount,setPendingCount]=useState(0)
  const [billPreset,setBillPreset]=useState<{type?:string,member?:string,category1?:string,category2?:string,key:number}>({key:0})
  const reloadLocal=async()=>{const [tx,cats,mem]=await Promise.all([db.transactions.filter(t=>!t.is_deleted).toArray(),db.categories.toArray(),db.members.toArray()]);tx.sort((a,b)=>b.date.localeCompare(a.date)||b.created_at.localeCompare(a.created_at));mem.sort((a,b)=>a.sort_order-b.sort_order||a.name.localeCompare(b.name,'zh-CN'));setTransactions(tx);setCategories(cats);setMembers(mem);setPendingCount(await db.outbox.count())}
  const sync=async()=>{if(!navigator.onLine||syncInFlight.current)return;syncInFlight.current=true;setSyncing(true);try{let count=0;do{count+=await syncTransactionBatch(api.syncTransactions);await reloadLocal()}while(navigator.onLine&&await db.outbox.count()>0);setToast(count?`已同步 ${count} 笔`:'数据已同步')}catch(e){setToast(e instanceof Error?e.message:'同步失败')}finally{syncInFlight.current=false;setSyncing(false)}}
  useEffect(()=>{const boot=async()=>{await reloadLocal();if(navigator.onLine)await sync()};void boot();const onOnline=()=>{setOnline(true);void sync()};const onOffline=()=>setOnline(false);const onVisible=()=>{if(document.visibilityState==='visible'&&navigator.onLine)void sync()};window.addEventListener('online',onOnline);window.addEventListener('offline',onOffline);window.addEventListener('focus',onVisible);document.addEventListener('visibilitychange',onVisible);return()=>{window.removeEventListener('online',onOnline);window.removeEventListener('offline',onOffline);window.removeEventListener('focus',onVisible);document.removeEventListener('visibilitychange',onVisible)}},[])
  useEffect(()=>{if(toast){const t=setTimeout(()=>setToast(''),2200);return()=>clearTimeout(t)}},[toast])
  const saveLocalTransaction=async(tx:Transaction)=>{await saveTransactionLocally(tx);await reloadLocal();if(navigator.onLine)void sync()}
  const submitTx=async(draft:Partial<Transaction>,keepForm=false)=>{if(!draft.project?.trim()||!draft.member||!draft.amount_cents){setToast('请填写项目、成员和金额');return}const tx:Transaction={id:draft.id||uid(),project:draft.project.trim(),date:draft.date||today(),member:draft.member,type:(draft.type||'expense') as TxType,category1:draft.category1||null,category2:draft.category2||null,amount_cents:Number(draft.amount_cents),note:draft.note||null,created_at:draft.created_at||nowIso(),updated_at:nowIso(),device_id:draft.device_id||api.deviceId(),is_deleted:false};await saveLocalTransaction(tx);setToast('已保存');if(!keepForm)setPage('home');return tx}
  const doDelete=async(tx:Transaction):Promise<boolean>=>{
    if(!window.confirm(`确定删除这笔记录？\n${tx.project}\n${tx.date} · ${tx.member}\n${tx.type==='expense'?'支出':'收入'} ${yuan(tx.amount_cents)}`))return false
    try{
      await saveLocalTransaction({...tx,is_deleted:true,updated_at:nowIso()})
      setToast(navigator.onLine?'已删除，正在同步':'已在本机删除，联网后同步')
      return true
    }catch(e){setToast(`删除失败：${e instanceof Error?e.message:'请稍后重试'}`);return false}
  }
  const txBalances=useMemo(()=>balancesAfterTransactions(transactions),[transactions])
  const month=monthRange();const monthTx=useMemo(()=>transactions.filter(t=>t.date>=month.start&&t.date<=month.end),[transactions,month.start,month.end]);const monthExpense=sum(monthTx.filter(t=>t.type==='expense'));const monthIncome=sum(monthTx.filter(t=>t.type==='income'));const totalBalance=useMemo(()=>sum(transactions.filter(t=>t.type==='income'))-sum(transactions.filter(t=>t.type==='expense')),[transactions])
  const cat1=categories.filter(c=>c.type==='expense_category1'&&c.is_active);const cat2=categories.filter(c=>c.type==='expense_category2'&&c.is_active);const incomeCats=categories.filter(c=>c.type==='income_category'&&c.is_active)
  return <div className="app-shell"><header className="topbar"><div className="topbar-inner"><div><strong>我的记账</strong><small className="status-line"><i className={`status-dot ${online?(syncing?'syncing':'online'):'offline'}`}/>{online?(syncing?'同步中…':'已连接'):'离线模式'}{pendingCount?` · 待同步 ${pendingCount}`:''}</small></div><button className="icon-btn" onClick={sync} disabled={!online||syncing} aria-label="同步数据">↻</button></div></header><main className="content">
    {page==='home'&&<HomePage txBalances={txBalances} totalBalance={totalBalance} monthExpense={monthExpense} monthIncome={monthIncome} transactions={transactions} members={members} onOpenTx={t=>{setEditing(t);setPage('add')}} onOpenList={()=>setPage('list')}/>}
    {page==='add'&&<AddPage editing={editing} members={members} cat1={cat1} cat2={cat2} incomeCats={incomeCats} onCancel={()=>{setEditing(null);setPage('home')}} onSubmit={submitTx} onDelete={doDelete}/>}
    {page==='list'&&<ListPage txBalances={txBalances} transactions={transactions} onEdit={t=>{setEditing(t);setPage('add')}} onDelete={doDelete} members={members} categories={categories} preset={billPreset}/>}
    {page==='stats'&&<StatsPage transactions={transactions} members={members} onOpenTx={t=>{setEditing(t);setPage('add')}} onJumpBills={p=>{setBillPreset({...p,key:Date.now()});setPage('list')}}/>} 
    {page==='settings'&&<SettingsPage categories={categories} members={members} adminMode={adminMode} setAdminMode={setAdminMode} onSync={sync} onToast={setToast} fontSize={fontSize} onFontSizeChange={setFontSize}/>}
  </main><nav className="tabbar"><Tab active={page==='home'} label="首页" icon="⌂" onClick={()=>setPage('home')}/><Tab active={page==='list'} label="账单" icon="▤" onClick={()=>setPage('list')}/><button className="fab" onClick={()=>{setEditing(null);setPage('add')}}>＋<span>记一笔</span></button><Tab active={page==='stats'} label="统计" icon="◒" onClick={()=>setPage('stats')}/><Tab active={page==='settings'} label="设置" icon="⚙" onClick={()=>setPage('settings')}/></nav>{toast&&<div className="toast">{toast}</div>}</div>
}
function Tab({active,label,icon,onClick}:{active:boolean,label:string,icon:string,onClick:()=>void}){return <button className={`tab ${active?'active':''}`} onClick={onClick}><span>{icon}</span><small>{label}</small></button>}

function AccountCard({account,transactions,month,fullWidth=false}:{account:Member,transactions:Transaction[],month:{start:string,end:string},fullWidth?:boolean}){const e=sum(transactions.filter(t=>t.member===account.name&&t.type==='expense'&&t.date>=month.start&&t.date<=month.end));const i=sum(transactions.filter(t=>t.member===account.name&&t.type==='income'&&t.date>=month.start&&t.date<=month.end));const te=sum(transactions.filter(t=>t.member===account.name&&t.type==='expense'));const ti=sum(transactions.filter(t=>t.member===account.name&&t.type==='income'));const b=ti-te;const balText=signedYuan(b,'balance');const expText=signedYuan(e,'expense');const incText=signedYuan(i,'income');return <div className={`account-card${fullWidth?' account-card-full':''}`} data-account={account.name}>
  <div className="account-name">
    <span className="account-identity">
      {fullWidth
        ? <span className="avatar-stack" aria-hidden="true"><i className="acc-avatar jerry">J</i><i className="acc-avatar flora">F</i></span>
        : <i className={`acc-avatar ${accountTone(account.name)}`} aria-hidden="true">{account.name.slice(0,1).toUpperCase()}</i>}
      <span>{account.name}</span>
    </span>
    {fullWidth&&<span className="account-tag">共同账户</span>}
  </div>
  {fullWidth
    ? <div className="account-metrics">
        <div><small>余额</small><strong className={amountClass(b,'balance')}>{balText}</strong></div>
        <div><small>本月支出</small><strong className={amountClass(e,'expense')}>{expText}</strong></div>
        <div><small>本月收入</small><strong className={amountClass(i,'income')}>{incText}</strong></div>
      </div>
    : <>
        <div className="account-primary-balance"><small>余额</small><strong className={amountClass(b,'balance')}>{balText}</strong></div>
        <div className="account-sub-metrics">
          <div><small>本月支出</small><strong className={amountClass(e,'expense')}>{expText}</strong></div>
          <div><small>本月收入</small><strong className={amountClass(i,'income')}>{incText}</strong></div>
        </div>
      </>}
</div>}
function HomePage({txBalances,totalBalance,monthExpense,monthIncome,transactions,members,onOpenTx,onOpenList}:{txBalances:Map<string,number>,totalBalance:number,monthExpense:number,monthIncome:number,transactions:Transaction[],members:Member[],onOpenTx:(t:Transaction)=>void,onOpenList:()=>void}){const {primary,joint}=orderHomeAccounts(members);const month=monthRange();const monthNet=monthIncome-monthExpense;return <><section className="hero-card"><div className="hero-head"><div className="account-name">全部账户</div><span className={`hero-tag${monthNet<0?' is-negative':monthNet===0?' is-zero':''}`}>本月结余 {signedYuan(monthNet,'balance')}</span></div><div className="hero-metrics"><div className="is-primary"><small>总余额</small><strong className={amountClass(totalBalance,'balance')}>{signedYuan(totalBalance,'balance')}</strong></div><div><small>本月支出</small><strong className={amountClass(monthExpense,'expense')}>{signedYuan(monthExpense,'expense')}</strong></div><div><small>本月收入</small><strong className={amountClass(monthIncome,'income')}>{signedYuan(monthIncome,'income')}</strong></div></div></section><section className="account-grid">{primary.map(a=><AccountCard key={a.id} account={a} transactions={transactions} month={month}/>)}{joint.map(a=><AccountCard key={a.id} account={a} transactions={transactions} month={month} fullWidth/>)}</section><section className="panel tx-panel"><div className="panel-head"><div className="panel-title">最近 5 笔</div>{transactions.length>0&&<button type="button" className="panel-link" onClick={onOpenList}>查看全部 ›</button>}</div>{transactions.slice(0,5).map(t=><TxRow key={t.id} tx={t} balanceAfter={txBalances.get(t.id)!} onClick={()=>onOpenTx(t)}/>)}{!transactions.length&&<div className="empty">还没有记录，点击底部 ＋ 记一笔。</div>}</section></>}

function AddPage({editing,members,cat1,cat2,incomeCats,onCancel,onSubmit,onDelete}:{
  editing:Transaction|null,members:Member[],cat1:Category[],cat2:Category[],incomeCats:Category[],
  onCancel:()=>void,onSubmit:(d:Partial<Transaction>,keep?:boolean)=>Promise<Transaction|undefined>,
  onDelete:(tx:Transaction)=>Promise<boolean>
}){
  const [form,setForm]=useState<Partial<Transaction>>(editing?{...editing}:defaultTx())
  const [deleting,setDeleting]=useState(false)
  useEffect(()=>{if(!form.member&&members[0])setForm(f=>({...f,member:members[0].name}))},[members,form.member])
  const set=(k:keyof Transaction,v:unknown)=>setForm(f=>({...f,[k]:v}))
  const submit=async(keep=false)=>{
    if(deleting)return
    const saved=await onSubmit(form,keep)
    if(keep&&saved)setForm(f=>({...defaultTx(),member:f.member,date:f.date,category1:f.category1,category2:f.category2}))
  }
  const remove=async()=>{
    if(!editing||deleting)return
    setDeleting(true)
    try{if(await onDelete(editing))onCancel()}finally{setDeleting(false)}
  }
  const income=form.type==='income'
  return <>
    <div className="page-head"><button className="back" onClick={onCancel} disabled={deleting} aria-label="返回">‹</button><h2>{editing?'编辑记录':'记一笔'}</h2></div>
    <div className="form panel form-card" aria-busy={deleting}>
      <div className="segmented segmented-pill">
        <button type="button" className={!income?'selected is-expense':''} onClick={()=>set('type','expense')}>支出</button>
        <button type="button" className={income?'selected is-income':''} onClick={()=>set('type','income')}>收入</button>
      </div>
      <label className={`amount-hero ${income?'is-income':'is-expense'}`}>
        <span className="amount-hero-label">金额</span>
        <div className="amount-hero-input">
          <span className="amount-currency">¥</span>
          <input aria-label="金额" inputMode="decimal" type="number" step="0.01" min="0" value={form.amount_cents?(form.amount_cents/100).toString():''} onChange={e=>set('amount_cents',Math.round(Number(e.target.value||0)*100))} placeholder="0.00"/>
        </div>
      </label>
      <label>项目 / 用途<input autoFocus value={form.project||''} onChange={e=>set('project',e.target.value)} placeholder="例如：买菜、工资"/></label>
      <div className="form-grid-2">
        <label>日期<DateWheelPicker value={form.date||today()} onChange={v=>set('date',v)} title="选择记账日期" ariaLabel="日期"/></label>
        <label>账户<select value={form.member||''} onChange={e=>set('member',e.target.value)}>{members.filter(m=>m.is_active).map(m=><option key={m.id}>{m.name}</option>)}</select></label>
      </div>
      <div className={income?'':'form-grid-2'}>
        <label>{income?'收入分类':'分类1'}<select value={form.category1||''} onChange={e=>set('category1',e.target.value)}><option value="">请选择</option>{(income?incomeCats:cat1).map(c=><option key={c.id}>{c.name}</option>)}</select></label>
        {!income&&<label>分类2<select value={form.category2||''} onChange={e=>set('category2',e.target.value)}><option value="">请选择</option>{cat2.map(c=><option key={c.id}>{c.name}</option>)}</select></label>}
      </div>
      <label>备注<textarea value={form.note||''} onChange={e=>set('note',e.target.value)} placeholder="可选" rows={2}/></label>
      <div className="form-actions">
        <button className="primary wide" onClick={()=>void submit(false)} disabled={deleting}>保存</button>
        {!editing&&<button className="secondary wide" onClick={()=>void submit(true)}>保存并继续</button>}
        {editing&&<>
          <button className="secondary wide" onClick={onCancel} disabled={deleting}>取消</button>
          <button type="button" className="danger wide" onClick={()=>void remove()} disabled={deleting}>{deleting?'删除中…':'删除这笔记录'}</button>
        </>}
      </div>
    </div>
  </>
}

function TxRow({tx,balanceAfter,onClick}:{tx:Transaction,balanceAfter:number,onClick?:()=>void}){const badge=txMonogram(tx);return <button className="tx-row" onClick={onClick}><span className={`tx-avatar tone-${badge.tone}`} aria-hidden="true">{badge.label}</span><div className="tx-main"><strong>{tx.project}</strong><small>{tx.date} · {tx.member}{tx.category1?` · ${tx.category1}`:''}{tx.category2?` · ${tx.category2}`:''}</small></div><div className="tx-right"><strong className={amountClass(tx.amount_cents,tx.type)}>{signedYuan(tx.amount_cents,tx.type)}</strong><small className="tx-balance">本笔后余额 {yuan(balanceAfter)}</small></div></button>}
function ListPage({txBalances,transactions,onEdit,onDelete,members,categories,preset}:{txBalances:Map<string,number>,transactions:Transaction[],onEdit:(t:Transaction)=>void,onDelete:(t:Transaction)=>Promise<boolean>,members:Member[],categories:Category[],preset?:{type?:string,member?:string,category1?:string,category2?:string,key:number}}) {
  const [q,setQ]=useState('')
  const [type,setType]=useState('')
  const [member,setMember]=useState('')
  const [category1,setCategory1]=useState('')
  const [category2,setCategory2]=useState('')
  const [sort,setSort]=useState('date')
  useEffect(()=>{
    if(!preset||!preset.key)return
    setQ('')
    setType(preset.type??'')
    setMember(preset.member??'')
    setCategory1(preset.category1??'')
    setCategory2(preset.category2??'')
    setSort('date')
  },[preset?.key])
  const categoryOptions=(field:'category1'|'category2')=>Array.from(new Set([
    ...categories.filter(c=>c.is_active&&(field==='category2'?c.type==='expense_category2':c.type==='expense_category1'||c.type==='income_category')).map(c=>c.name),
    ...transactions.map(t=>t[field]).filter((name):name is string=>Boolean(name))
  ])).sort((a,b)=>a.localeCompare(b,'zh-CN'))
  const filtered=filterBills(transactions,{q,type,member,category1,category2,sort})
  const filteredExpense=sum(filtered.filter(t=>t.type==='expense'))
  const filteredIncome=sum(filtered.filter(t=>t.type==='income'))
  const filteredNet=filteredIncome-filteredExpense
  return <>
    <div className="page-head page-head-split"><h2>账单</h2><span className="count-pill">共 {filtered.length} 笔</span></div>
    <section className="panel filter-panel">
      <div className="filters bill-filters">
        <input className="search-input" aria-label="搜索项目、备注" value={q} onChange={e=>setQ(e.target.value)} placeholder="搜索项目、备注…"/>
        <select aria-label="类型筛选" value={type} onChange={e=>{setType(e.target.value);if(e.target.value==='income')setSort('date')}}><option value="">全部类型</option><option value="expense">支出</option><option value="income">收入</option></select>
        <select aria-label="账户筛选" value={member} onChange={e=>setMember(e.target.value)}><option value="">全部账户</option>{members.filter(m=>m.is_active).map(m=><option key={m.id}>{m.name}</option>)}</select>
        <select aria-label="分类1筛选" value={category1} onChange={e=>setCategory1(e.target.value)}><option value="">全部分类1</option>{categoryOptions('category1').map(name=><option key={name} value={name}>{name}</option>)}</select>
        <select aria-label="分类2筛选" value={category2} onChange={e=>setCategory2(e.target.value)}><option value="">全部分类2</option>{categoryOptions('category2').map(name=><option key={name} value={name}>{name}</option>)}</select>
        <select aria-label="账单排序" value={sort} onChange={e=>{setSort(e.target.value);if(e.target.value==='expense-desc')setType('expense')}}><option value="date">日期从新到旧</option><option value="expense-desc">支出金额从大到小</option></select>
      </div>
      {filtered.length>0&&<div className="filter-summary">
        <span>支出 <strong className={amountClass(filteredExpense,'expense')}>{signedYuan(filteredExpense,'expense')}</strong></span>
        <span>收入 <strong className={amountClass(filteredIncome,'income')}>{signedYuan(filteredIncome,'income')}</strong></span>
        <span>净额 <strong className={amountClass(filteredNet,'balance')}>{signedYuan(filteredNet,'balance')}</strong></span>
      </div>}
    </section>
    <section className="panel list-panel">{filtered.map(t=><div key={t.id} className="tx-wrap"><TxRow tx={t} balanceAfter={txBalances.get(t.id)!} onClick={()=>onEdit(t)}/><DeleteTransactionButton tx={t} onDelete={onDelete}/></div>)}{!filtered.length&&<div className="empty"><i className="empty-icon" aria-hidden="true">▤</i><span>没有匹配的账单记录</span></div>}</section>
  </>
}

function SummaryCard({label,tx}:{label:string,tx:Transaction[]}){const e=sum(tx.filter(t=>t.type==='expense'));const i=sum(tx.filter(t=>t.type==='income'));return <div className="period-card"><div className="period-title">{label}</div><div><span className={amountClass(e,'expense')}>支出 {signedYuan(e,'expense')}</span></div><div><span className={amountClass(i,'income')}>收入 {signedYuan(i,'income')}</span></div><div><span className={amountClass(i-e,'balance')}>结余 {signedYuan(i-e,'balance')}</span></div></div>}
function StatsPage({transactions,members,onOpenTx,onJumpBills}:{transactions:Transaction[],members:Member[],onOpenTx:(t:Transaction)=>void,onJumpBills:(preset:{type?:string,member?:string,category1?:string,category2?:string})=>void}){
  const [start,setStart]=useState(monthRange().start)
  const [end,setEnd]=useState(monthRange().end)
  const [account1,setAccount1]=useState('ALL')
  const [account2,setAccount2]=useState('ALL')
  const [incomeAccount,setIncomeAccount]=useState('ALL')
  const [trendMonths,setTrendMonths]=useState<6|12>(6)
  const [balanceAccount,setBalanceAccount]=useState('ALL')
  const activeMembers=useMemo(()=>members.filter(m=>m.is_active),[members])
  const tx=useMemo(()=>transactions.filter(t=>t.date>=start&&t.date<=end),[transactions,start,end])
  const insights=useMemo(()=>computePeriodInsights(transactions,start,end,today()),[transactions,start,end])
  const trend=useMemo(()=>computeMonthlyTrend(transactions,end,trendMonths),[transactions,end,trendMonths])
  const balanceSeries=useMemo(()=>computeCumulativeBalanceSeries(transactions,balanceAccount,end,trendMonths),[transactions,balanceAccount,end,trendMonths])
  const topExpenses=useMemo(()=>computeTopExpenses(tx,5),[tx])
  const matrix=useMemo(()=>computePayerBeneficiaryMatrix(tx,activeMembers.map(m=>m.name)),[tx,activeMembers])
  const filtered1=account1==='ALL'?tx:tx.filter(t=>t.member===account1)
  const filtered2=account2==='ALL'?tx:tx.filter(t=>t.member===account2)
  const filteredIncome=incomeAccount==='ALL'?tx:tx.filter(t=>t.member===incomeAccount)
  const savingsBarPct=insights.savingsRatePct===null?0:Math.max(0,Math.min(100,insights.savingsRatePct))
  return <>
    <div className="page-head"><h2>统计</h2></div>
    <div className="period-cards">
      <SummaryCard label="本周" tx={transactions.filter(t=>{const r=periodRange('week');return t.date>=r.start&&t.date<=r.end})}/>
      <SummaryCard label="本月" tx={transactions.filter(t=>t.date>=periodRange('month').start&&t.date<=periodRange('month').end)}/>
      <SummaryCard label="本年" tx={transactions.filter(t=>t.date>=periodRange('year').start&&t.date<=periodRange('year').end)}/>
    </div>
    <div className="panel date-range-panel">
      <div className="date-range">
        <DateWheelPicker value={start} onChange={setStart} title="选择开始日期" ariaLabel="开始日期"/>
        <span className="date-sep">至</span>
        <DateWheelPicker value={end} onChange={setEnd} title="选择结束日期" ariaLabel="结束日期"/>
      </div>
    </div>
    <div className="two-cards stats-kpi-grid">
      <div className="stat-card kpi-expense">
        <small><i className="kpi-dot"/>总支出</small>
        <strong className={amountClass(insights.expense,'expense')}>{signedYuan(insights.expense,'expense')}</strong>
        <span className={`kpi-delta is-${deltaTone(insights.expenseDeltaPct,true)}`}>{formatDelta(insights.expenseDeltaPct)}</span>
      </div>
      <div className="stat-card kpi-income">
        <small><i className="kpi-dot"/>总收入</small>
        <strong className={amountClass(insights.income,'income')}>{signedYuan(insights.income,'income')}</strong>
        <span className={`kpi-delta is-${deltaTone(insights.incomeDeltaPct,false)}`}>{formatDelta(insights.incomeDeltaPct)}</span>
      </div>
    </div>
    <div className="two-cards stats-kpi-grid">
      <div className="stat-card kpi-balance">
        <small><i className="kpi-dot"/>净结余</small>
        <strong className={amountClass(insights.net,'balance')}>{signedYuan(insights.net,'balance')}</strong>
        <span className={`kpi-delta is-${deltaTone(insights.netDeltaPct,false)}`}>{formatDelta(insights.netDeltaPct)}</span>
      </div>
      <div className="stat-card kpi-count">
        <small><i className="kpi-dot"/>记录数</small>
        <strong>{tx.length}<span className="unit"> 笔</span></strong>
        <span className="kpi-delta is-flat">共统计 {insights.elapsedDays} 天</span>
      </div>
    </div>
    <div className="two-cards stats-health-grid">
      <div className="stat-card health-card">
        <small>储蓄率</small>
        <strong className={insights.savingsRatePct===null?'is-zero':insights.savingsRatePct<0?'expense':'balance'}>
          {insights.savingsRatePct===null?'—':`${insights.savingsRatePct.toFixed(1)}%`}
        </strong>
        <div className="health-bar-track"><i style={{width:`${savingsBarPct}%`}}/></div>
        <span className="health-sub">{insights.income>0?'净结余 ÷ 总收入':'当前区间暂无收入'}</span>
      </div>
      <div className="stat-card health-card">
        <small>日均支出</small>
        <strong className={amountClass(insights.dailyAvgExpense,'expense')}>{yuan(insights.dailyAvgExpense)}</strong>
        <span className="health-sub">{insights.projectedExpense!==null?`照此节奏预计 ${yuan(insights.projectedExpense)}`:`区间共 ${insights.totalDays} 天`}</span>
      </div>
    </div>
    <section className="panel chart">
      <div className="chart-head">
        <div className="panel-title">月度收支趋势</div>
        <div className="mini-toggle" role="group" aria-label="趋势时间范围">
          <button type="button" className={trendMonths===6?'selected':''} onClick={()=>setTrendMonths(6)}>近6月</button>
          <button type="button" className={trendMonths===12?'selected':''} onClick={()=>setTrendMonths(12)}>近12月</button>
        </div>
      </div>
      {trend.points.some(p=>p.expense>0||p.income>0)?<>
        <div className="trend-wrap">
          <ResponsiveContainer width="100%" height={220}>
            <ComposedChart data={trend.points} margin={{top:12,right:8,left:-12,bottom:0}}>
              <defs>
                <linearGradient id="trendExpGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#10b981"/><stop offset="100%" stopColor="#059669"/>
                </linearGradient>
                <linearGradient id="trendIncGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#f87171"/><stop offset="100%" stopColor="#dc2626"/>
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(15,23,42,.08)"/>
              <XAxis dataKey="label" tick={{fontSize:11,fill:'#64748b'}} axisLine={false} tickLine={false}/>
              <YAxis tickFormatter={compactAxisYuan} tick={{fontSize:10,fill:'#64748b'}} axisLine={false} tickLine={false} width={56}/>
              <Tooltip contentStyle={{borderRadius:12,border:'1px solid rgba(15,23,42,.08)',boxShadow:'0 10px 28px -8px rgba(15,23,42,.18)'}} formatter={(v,name)=>[moneyLabel(Number(v)),String(name)]}/>
              {trend.avgExpense>0&&<ReferenceLine y={trend.avgExpense} stroke="#059669" strokeDasharray="4 4" strokeOpacity={0.65} label={{value:`月均支出 ${compactAxisYuan(trend.avgExpense)}`,position:'insideTopRight',fill:'#047857',fontSize:10,fontWeight:700}}/>}
              <Bar dataKey="expense" name="支出" fill="url(#trendExpGrad)" radius={[5,5,2,2]} maxBarSize={18}/>
              <Bar dataKey="income" name="收入" fill="url(#trendIncGrad)" radius={[5,5,2,2]} maxBarSize={18}/>
              <Line type="monotone" dataKey="net" name="净结余" stroke="#0f172a" strokeWidth={2.2} dot={{r:3,fill:'#0f172a',stroke:'#fff',strokeWidth:1.5}} activeDot={{r:5}}/>
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <div className="chart-legend">
          <span><i className="legend-square expense-square"/>支出</span>
          <span><i className="legend-square income-square"/>收入</span>
          <span><i className="legend-line net-line"/>净结余</span>
        </div>
      </>:<div className="empty"><i className="empty-icon" aria-hidden="true">▤</i><span>暂无月度收支数据</span></div>}
    </section>
    <section className="panel chart">
      <div className="chart-head">
        <div className="panel-title">累计总余额曲线</div>
        <select aria-label="余额曲线账户" value={balanceAccount} onChange={e=>setBalanceAccount(e.target.value)}>
          <option value="ALL">全部账户</option>
          {members.filter(m=>m.is_active).map(m=><option key={m.id} value={m.name}>{m.name}</option>)}
        </select>
      </div>
      {balanceSeries.length?<>
        <div className="trend-wrap">
          <ResponsiveContainer width="100%" height={200}>
            <AreaChart data={balanceSeries} margin={{top:12,right:10,left:-10,bottom:0}}>
              <defs>
                <linearGradient id="balAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#0f172a" stopOpacity={0.2}/>
                  <stop offset="100%" stopColor="#0f172a" stopOpacity={0.01}/>
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(15,23,42,.08)"/>
              <XAxis dataKey="label" tick={{fontSize:11,fill:'#64748b'}} axisLine={false} tickLine={false}/>
              <YAxis tickFormatter={compactAxisYuan} tick={{fontSize:10,fill:'#64748b'}} axisLine={false} tickLine={false} width={58}/>
              <Tooltip contentStyle={{borderRadius:12,border:'1px solid rgba(15,23,42,.08)',boxShadow:'0 10px 28px -8px rgba(15,23,42,.18)'}} formatter={(v)=>[moneyLabel(Number(v)),'累计余额']}/>
              <Area type="monotone" dataKey="balance" stroke="#0f172a" strokeWidth={2.4} fill="url(#balAreaGrad)" dot={{r:3,fill:'#0f172a',stroke:'#fff',strokeWidth:1.5}} activeDot={{r:5}}/>
            </AreaChart>
          </ResponsiveContainer>
        </div>
        <div className="curve-footnote">期末累计余额 <strong>{yuan((balanceSeries[balanceSeries.length-1]?.balance||0)*100)}</strong></div>
      </>:<div className="empty">暂无余额数据。</div>}
    </section>
    <section className="panel chart">
      <div className="panel-head"><div className="panel-title">大额支出 Top 5</div><span className="hint" style={{margin:0}}>点击可编辑</span></div>
      {topExpenses.length?<div className="top-list">
        {topExpenses.map((t,idx)=>{
          const badge=txMonogram(t)
          return <button type="button" className="tx-row top-row" key={t.id} onClick={()=>onOpenTx(t)}>
            <span className={`rank-badge rank-${idx+1}`}>{idx+1}</span>
            <span className={`tx-avatar tone-${badge.tone}`} aria-hidden="true">{badge.label}</span>
            <div className="tx-main"><strong>{t.project}</strong><small>{t.date} · {t.member}{t.category1?` · ${t.category1}`:''}</small></div>
            <div className="tx-right"><strong className="expense">{signedYuan(t.amount_cents,'expense')}</strong></div>
          </button>
        })}
      </div>:<div className="empty"><i className="empty-icon" aria-hidden="true">¥</i><span>当前区间没有支出记录</span></div>}
    </section>
    <PieSection title="支出分类1" centerLabel="总支出" data={groupBy(filtered1,'category1')} account={account1} setAccount={setAccount1} members={members} onSelectSlice={name=>onJumpBills({type:'expense',member:account1==='ALL'?'':account1,category1:name==='未分类'?'':name})}/>
    <PieSection title="支出分类2" centerLabel="总支出" data={groupBy(filtered2,'category2')} account={account2} setAccount={setAccount2} members={members} onSelectSlice={name=>onJumpBills({type:'expense',member:account2==='ALL'?'':account2,category2:name==='未分类'?'':name})}/>
    <PieSection title="收入构成" centerLabel="总收入" emptyText="当前区间没有收入" data={groupIncomeByCategory(filteredIncome)} account={incomeAccount} setAccount={setIncomeAccount} members={members} onSelectSlice={name=>onJumpBills({type:'income',member:incomeAccount==='ALL'?'':incomeAccount,category1:name==='未分类'?'':name})}/>
    <section className="panel chart">
      <div className="panel-head"><div className="panel-title">谁付钱 × 给谁花</div><span className="hint" style={{margin:0}}>支出交叉明细</span></div>
      {matrix.grandTotal>0&&matrix.beneficiaries.length?<div className="matrix-wrap">
        <table className="cross-table">
          <thead>
            <tr>
              <th>付款账户 \ 对象</th>
              {matrix.beneficiaries.map(b=><th key={b}>{b.replace(/^FOR\s*/,'')}</th>)}
              <th>合计</th>
            </tr>
          </thead>
          <tbody>
            {matrix.payers.map(p=><tr key={p}>
              <th>{p}</th>
              {matrix.beneficiaries.map(b=>{
                const val=matrix.cells[p]?.[b]||0
                return <td key={b} className={val?'':'is-zero'}>{val?moneyLabel(Math.round(val/100)):'—'}</td>
              })}
              <td className="matrix-total">{matrix.rowTotals[p]?moneyLabel(Math.round(matrix.rowTotals[p]/100)):'—'}</td>
            </tr>)}
          </tbody>
          <tfoot>
            <tr>
              <th>合计</th>
              {matrix.beneficiaries.map(b=><td key={b}>{matrix.colTotals[b]?moneyLabel(Math.round(matrix.colTotals[b]/100)):'—'}</td>)}
              <td className="matrix-total">{moneyLabel(Math.round(matrix.grandTotal/100))}</td>
            </tr>
          </tfoot>
        </table>
      </div>:<div className="empty"><i className="empty-icon" aria-hidden="true">▦</i><span>当前区间没有支出交叉数据</span></div>}
    </section>
    <section className="panel chart"><div className="panel-title">按账户对比</div><AccountBarChart data={members.filter(m=>m.is_active).map(m=>({name:m.name,支出:Math.round(sum(tx.filter(t=>t.member===m.name&&t.type==='expense'))/100),收入:Math.round(sum(tx.filter(t=>t.member===m.name&&t.type==='income'))/100)}))}/></section>
  </>
}
function groupBy(tx:Transaction[],field:'category1'|'category2'){const map:Record<string,number>={};tx.filter(t=>t.type==='expense').forEach(t=>{const k=t[field]||'未分类';map[k]=(map[k]||0)+t.amount_cents});return Object.entries(map).map(([name,value])=>({name,value:value/100})).sort((a,b)=>b.value-a.value)}
function PieSection({title,data,account,setAccount,members,centerLabel='总支出',emptyText='当前区间没有支出',onSelectSlice}:{title:string,data:{name:string,value:number}[],account:string,setAccount:(v:string)=>void,members:Member[],centerLabel?:string,emptyText?:string,onSelectSlice?:(name:string)=>void}){const total=data.reduce((s,d)=>s+d.value,0);return <section className="panel chart"><div className="chart-head"><div className="panel-title">{title}</div><select value={account} onChange={e=>setAccount(e.target.value)}><option value="ALL">账户及合计</option>{members.filter(m=>m.is_active).map(m=><option key={m.id} value={m.name}>{m.name}</option>)}</select></div>{data.length?<><div className="pie-wrap"><div className="pie-center-label"><small>{centerLabel}</small><strong>{moneyLabel(total)}</strong></div><ResponsiveContainer width="100%" height={240}><PieChart><Pie data={data} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={90} innerRadius={54} cornerRadius={6} paddingAngle={3} stroke="none" onClick={(entry:any)=>{if(onSelectSlice&&entry?.name)onSelectSlice(String(entry.name))}} label={(p:any)=>`${moneyLabel(Number(p.value))}`} labelLine={false}>{data.map((_,i)=><Cell key={i} fill={PIE_COLORS[i%PIE_COLORS.length]} style={onSelectSlice?{cursor:'pointer'}:undefined}/>)}</Pie><Tooltip contentStyle={{borderRadius:12,border:'1px solid rgba(15,23,42,.08)',boxShadow:'0 10px 28px -8px rgba(15,23,42,.18)'}} formatter={(v)=>moneyLabel(Number(v))}/></PieChart></ResponsiveContainer></div><div className="pie-legend">{data.map((item,i)=>{const pct=total?Math.round(item.value/total*100):0;const color=PIE_COLORS[i%PIE_COLORS.length];return <button type="button" className="pie-legend-item pie-legend-btn" key={item.name} onClick={()=>onSelectSlice?.(item.name)}><div className="pie-legend-row"><span className="legend-dot" style={{background:color}}/><span className="legend-name">{item.name}</span><span className="legend-value">{moneyLabel(item.value)} · {pct}%{onSelectSlice?' ›':''}</span></div><div className="pie-bar-track"><i style={{width:`${Math.max(item.value?3:0,pct)}%`,background:color}}/></div></button>})}</div></>:<div className="empty"><i className="empty-icon" aria-hidden="true">◒</i><span>{emptyText}</span></div>}</section>}
function AccountBarChart({data}:{data:{name:string,支出:number,收入:number}[]}){const max=Math.max(1,...data.flatMap(d=>[d.支出,d.收入]));const nice=Math.ceil(max/500)*500||500;return <div className="account-bar-chart"><div className="chart-plot"><div className="chart-y-labels">{[1,.75,.5,.25,0].map((r,i)=><span key={i}>{moneyLabel(nice*r)}</span>)}</div><div className="chart-grid-area"><div className="chart-grid-lines">{[1,.75,.5,.25,0].map((_,i)=><span key={i}/>)}</div><div className="chart-groups">{data.map(d=><div className="chart-group" key={d.name}><div className="chart-bars"><div className="chart-bar-col"><div className="chart-value">{moneyLabel(d.支出)}</div><div className="chart-bar expense-bar" style={{height:`${Math.max(d.支出?4:0,d.支出/nice*100)}%`}}/></div><div className="chart-bar-col"><div className="chart-value">{moneyLabel(d.收入)}</div><div className="chart-bar income-bar" style={{height:`${Math.max(d.收入?4:0,d.收入/nice*100)}%`}}/></div></div><div className="chart-x-label">{d.name}</div></div>)}</div></div></div><div className="chart-legend"><span><i className="legend-square expense-square"/>支出</span><span><i className="legend-square income-square"/>收入</span></div></div>}

function SettingsPage({categories,members,adminMode,setAdminMode,onSync,onToast,fontSize,onFontSizeChange}:{
  categories:Category[],members:Member[],adminMode:boolean,setAdminMode:(v:boolean)=>void,
  onSync:()=>Promise<void>,onToast:(s:string)=>void,fontSize:FontSize,onFontSizeChange:(value:FontSize)=>void
}){
  const[password,setPassword]=useState('')
  const doLogin=async()=>{try{await api.loginAdmin(password);setAdminMode(true);onToast('管理员模式已开启')}catch(e){onToast(e instanceof Error?e.message:'登录失败')}}
  return <>
    <div className="page-head"><h2>设置</h2></div>
    <FontSettings value={fontSize} onChange={onFontSizeChange}/>
    {!adminMode&&<section className="panel settings-card"><div className="panel-title">管理员</div><div className="hint">普通用户可以记账和查看，分类/成员管理、导入导出需要管理员密码。</div><input className="settings-password" type="password" value={password} onChange={e=>setPassword(e.target.value)} placeholder="请输入管理员密码"/><button className="primary wide" onClick={doLogin}>进入管理员模式</button></section>}
    {adminMode&&<AdminPanel categories={categories} members={members} onSync={onSync} onToast={onToast}/>}
    <section className="panel settings-card"><div className="panel-title">设备信息</div><div className="device-id-row"><span>设备 ID</span><code>{api.deviceId()}</code></div><button className="secondary wide" onClick={()=>{localStorage.removeItem('expense-admin-token');setAdminMode(false);onToast('已退出管理员模式')}}>退出管理员模式</button></section>
  </>
}

function AdminPanel({categories,members,onSync,onToast}:{categories:Category[],members:Member[],onSync:()=>Promise<void>,onToast:(s:string)=>void}){const[newCat,setNewCat]=useState('');const[catType,setCatType]=useState<'expense_category1'|'expense_category2'|'income_category'>('expense_category1');const[newMember,setNewMember]=useState('');const fileRef=useRef<HTMLInputElement>(null);const addCat=async()=>{try{if(!newCat.trim())return;await api.addCategory({name:newCat.trim(),type:catType,sort_order:100});setNewCat('');await onSync();onToast('分类已添加')}catch(e){onToast(e instanceof Error?e.message:'添加失败')}};const addMem=async()=>{try{if(!newMember.trim())return;await api.addMember({name:newMember.trim(),sort_order:100});setNewMember('');await onSync();onToast('成员已添加')}catch(e){onToast(e instanceof Error?e.message:'添加失败')}};const doExport=async()=>{try{const blob=await api.exportCsv();const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='expense_export.csv';a.click();URL.revokeObjectURL(url);onToast('导出完成')}catch(e){onToast(e instanceof Error?e.message:'导出失败')}};const doImport=async(e:React.ChangeEvent<HTMLInputElement>)=>{const file=e.target.files?.[0];if(!file)return;try{const result=await api.importCsv(await file.text());await onSync();onToast(result.errors.length?`导入 ${result.imported} 笔，${result.errors.length} 行失败`:`已导入 ${result.imported} 笔`)}catch(err){onToast(err instanceof Error?err.message:'导入失败')}finally{e.target.value=''}};return <section className="panel admin"><div className="panel-title">管理员</div><div className="admin-block"><strong>数据导入导出</strong><div className="import-export"><button className="secondary" onClick={doExport}>导出 CSV</button><button className="secondary" onClick={()=>fileRef.current?.click()}>导入 CSV</button><input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={doImport}/></div><div className="hint">格式：项目、分类、分类2、年份函数、日期、月份函数、账户、金额。导出文件可直接再次导入。</div></div><div className="admin-block"><strong>新增分类</strong><div className="inline"><select value={catType} onChange={e=>setCatType(e.target.value as typeof catType)}><option value="expense_category1">支出分类1</option><option value="expense_category2">支出分类2</option><option value="income_category">收入分类</option></select><input value={newCat} onChange={e=>setNewCat(e.target.value)} placeholder="分类名称"/><button className="secondary" onClick={addCat}>添加</button></div></div><div className="admin-block"><strong>新增成员</strong><div className="inline"><input value={newMember} onChange={e=>setNewMember(e.target.value)} placeholder="姓名（最多 5 人）"/><button className="secondary" onClick={addMem}>添加</button></div></div><div className="admin-block"><strong>现有分类</strong>{categories.map(c=><div className="manage-row" key={c.id}><span className="manage-meta">{c.name}<span className={`type-badge ${c.type}`}>{c.type==='expense_category1'?'支出分类1':c.type==='expense_category2'?'支出分类2':c.type==='income_category'?'收入分类':'旧数据'}</span></span><button className="delete-link" onClick={async()=>{try{await api.deleteCategory(c.id);await onSync();onToast('已删除')}catch(e){onToast(e instanceof Error?e.message:'删除失败')}}}>删除</button></div>)}</div><div className="admin-block"><strong>成员</strong>{members.map(m=><div className="manage-row" key={m.id}><span>{m.name}</span><button className="delete-link" onClick={async()=>{try{await api.deleteMember(m.id);await onSync();onToast('已删除')}catch(e){onToast(e instanceof Error?e.message:'删除失败')}}}>删除</button></div>)}</div><div className="admin-block"><strong>数据备份</strong><button className="secondary link-btn" onClick={async()=>{try{const blob=await api.exportBackup();const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='expense_backup.json';a.click();URL.revokeObjectURL(url);onToast('备份完成')}catch(e){onToast(e instanceof Error?e.message:'备份失败')}}}>下载数据备份</button></div></section>}
