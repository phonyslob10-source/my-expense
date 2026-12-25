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
import type { Member } from '../types'
import type { BalanceCurvePoint, MonthlyTrendPoint } from '../statsInsights'
import { yuan } from '../utils'

const PIE_COLORS = ['#007AFF', '#34C759', '#FF9500', '#FF3B30', '#5AC8FA', '#AF52DE', '#30B0C7', '#FF6482', '#A2845E', '#32ADE6']
const PIE_COLORS_DARK = ['#0A84FF', '#30D158', '#FF9F0A', '#FF453A', '#64D2FF', '#BF5AF2', '#40CBE0', '#FF6482', '#AC8E68', '#5E5CE6']
const moneyLabel = (value: number) => `¥${Math.round(Number(value)).toLocaleString('zh-CN')}`
const compactAxisYuan = (value: number) => {
  const n = Number(value)
  const sign = n < 0 ? '-' : ''
  const abs = Math.abs(n)
  if (abs >= 10000) {
    const wan = abs / 10000
    return `${sign}¥${wan >= 10 ? wan.toFixed(0) : wan.toFixed(1)}万`
  }
  return `${sign}¥${Math.round(abs).toLocaleString('zh-CN')}`
}
const compactPieYuan = (value: number) => {
  const n = Math.round(Number(value))
  if (n >= 10000) return `¥${(n / 10000).toFixed(1)}万`
  return `¥${n.toLocaleString('zh-CN')}`
}

export function MonthlyTrendChartCard({
  points,
  avgExpense,
  isDark,
  axisTickColor,
  gridStroke,
  netStroke,
  tooltipStyle,
}: {
  points: MonthlyTrendPoint[]
  avgExpense: number
  isDark: boolean
  axisTickColor: string
  gridStroke: string
  netStroke: string
  tooltipStyle: Record<string, unknown>
}) {
  return (
    <>
      <div className="trend-wrap">
        <ResponsiveContainer width="100%" height={220}>
          <ComposedChart data={points} margin={{ top: 12, right: 8, left: -12, bottom: 0 }}>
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
            {avgExpense > 0 && (
              <ReferenceLine
                y={avgExpense}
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
        {avgExpense > 0 && <span className="legend-avg"><i className="legend-line avg-line" />月均支出 {compactAxisYuan(avgExpense)}</span>}
      </div>
    </>
  )
}

export function BalanceCurveChartCard({
  series,
  isDark,
  axisTickColor,
  gridStroke,
  netStroke,
  tooltipStyle,
}: {
  series: BalanceCurvePoint[]
  isDark: boolean
  axisTickColor: string
  gridStroke: string
  netStroke: string
  tooltipStyle: Record<string, unknown>
}) {
  return (
    <>
      <div className="trend-wrap">
        <ResponsiveContainer width="100%" height={200}>
          <AreaChart data={series} margin={{ top: 12, right: 10, left: -10, bottom: 0 }}>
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
      <div className="curve-footnote">期末累计余额 <strong>{yuan((series[series.length - 1]?.balance || 0) * 100)}</strong></div>
    </>
  )
}

export function AccountBarChartCard({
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

export function PieSectionCard({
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
