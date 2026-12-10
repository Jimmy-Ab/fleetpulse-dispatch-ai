import type { DashboardKpiSummary } from '@fleetpulse/shared';
import { formatMoney } from '../../lib/format';

interface KpiStripProps {
  kpis: DashboardKpiSummary;
  verifiedPlanCount: number;
  awaitingApproval: number;
}

export function KpiStrip({ kpis, verifiedPlanCount, awaitingApproval }: KpiStripProps): JSX.Element {
  const atRisk = kpis.atRiskColdChainValueUsd > 0;
  return (
    <section className="kpi-strip" aria-label="Operational KPI Strip">
      <div className="kpi">
        <span className="kpi-label">Active shipments</span>
        <strong className="kpi-value">{kpis.activeShipments}</strong>
        <span className="kpi-note">{awaitingApproval > 0 ? `${awaitingApproval} ${awaitingApproval === 1 ? 'needs' : 'need'} approval` : 'None waiting on you'}</span>
      </div>
      <div className={`kpi ${atRisk ? 'kpi-alert' : ''}`}>
        <span className="kpi-label">Cold cargo at risk</span>
        <strong className="kpi-value">{formatMoney(kpis.atRiskColdChainValueUsd, true)}</strong>
        <span className="kpi-note">{atRisk ? 'Cold-chain value in active recovery' : 'No cold cargo in recovery'}</span>
      </div>
      <div className="kpi">
        <span className="kpi-label">Bay conflicts prevented</span>
        <strong className="kpi-value">{kpis.bayConflictsPrevented}</strong>
        <span className="kpi-note">Blocked bays avoided by a verified plan</span>
      </div>
      <div className="kpi">
        <span className="kpi-label">Plans that arrive on time</span>
        <strong className="kpi-value">{verifiedPlanCount === 0 ? '—' : `${kpis.slaPreservationRatePct}%`}</strong>
        <span className="kpi-note">{verifiedPlanCount === 0 ? 'No verified plans yet' : `Across ${verifiedPlanCount} verified ${verifiedPlanCount === 1 ? 'option' : 'options'}`}</span>
      </div>
    </section>
  );
}
