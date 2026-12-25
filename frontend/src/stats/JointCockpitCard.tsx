import type { JointCockpitMetrics } from '../statsInsights'
import { yuan } from '../utils'

export function JointCockpitCard({ metrics }: { metrics: JointCockpitMetrics }) {
  const isLow = metrics.balanceCents < 300000 || (metrics.allRunwayMonths !== null && metrics.allRunwayMonths < 1)
  return (
    <section className="panel chart joint-cockpit" aria-label="小荷包余额">
      <div className="chart-head">
        <div className="panel-title">小荷包余额</div>
        <span className={`budget-pill ${isLow ? 'is-warn' : 'is-ok'}`}>
          {isLow ? '余额偏低' : '余额充足'}
        </span>
      </div>

      <div className="jc-hero">
        <div>
          <strong className={metrics.balanceCents < 0 ? 'expense' : ''}>{yuan(metrics.balanceCents)}</strong>
        </div>
        <div className="jc-hero-meta">
          <span>累计转入 {yuan(metrics.totalTransferInCents)}</span>
          <span>累计支出 {yuan(metrics.totalExpenseCents)}</span>
        </div>
      </div>

      <div className="jc-runway-grid">
        <div className="jc-runway-tile">
          <small>含房租可用</small>
          <strong className={metrics.allRunwayMonths !== null && metrics.allRunwayMonths < 1 ? 'jc-warn' : 'jc-ok'}>
            {metrics.allRunwayMonths === null ? '—' : `${metrics.allRunwayMonths.toFixed(1)} 个月`}
          </strong>
          <span>近 {metrics.monthsCounted} 月均 {yuan(metrics.allMonthlyAvgCents)}</span>
        </div>
        <div className="jc-runway-tile">
          <small>仅日常可用（不含房租）</small>
          <strong className={metrics.dailyRunwayMonths !== null && metrics.dailyRunwayMonths < 1 ? 'jc-warn' : 'jc-ok'}>
            {metrics.dailyRunwayMonths === null ? '—' : `${metrics.dailyRunwayMonths.toFixed(1)} 个月`}
          </strong>
          <span>近 {metrics.monthsCounted} 月均 {yuan(metrics.dailyMonthlyAvgCents)}</span>
        </div>
      </div>
    </section>
  )
}
