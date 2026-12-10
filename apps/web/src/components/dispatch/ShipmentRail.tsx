import type { CorridorRiskReport, ShipmentRecord } from '@fleetpulse/shared';
import { formatDuration, riskTone, stateLabel, stateTone, thermalTone } from '../../lib/format';
import { Tag } from './Tag';

interface ShipmentRailProps {
  shipments: ShipmentRecord[];
  riskReports: Record<string, CorridorRiskReport>;
  selectedId: string | null;
  loading: boolean;
  onSelect: (shipmentId: string) => void;
}

const URGENCY: Record<string, number> = { AWAITING_APPROVAL: 0, EXECUTING: 1, COMPENSATED_FAILURE: 2 };
const RISK_ORDER: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };

export function ShipmentRail({ shipments, riskReports, selectedId, loading, onSelect }: ShipmentRailProps): JSX.Element {
  // Decisions first, then the riskiest corridors, then the tightest thermal windows.
  const ordered = shipments.slice().sort((a, b) =>
    (URGENCY[a.workflowState] ?? 9) - (URGENCY[b.workflowState] ?? 9) ||
    (RISK_ORDER[riskReports[a.shipmentId]?.overallRisk ?? ''] ?? 9) - (RISK_ORDER[riskReports[b.shipmentId]?.overallRisk ?? ''] ?? 9) ||
    a.coldChain.remainingExcursionMins - b.coldChain.remainingExcursionMins);

  return (
    <nav className="rail surface" aria-label="Shipments">
      <div className="rail-head">
        <h2>Shipments</h2>
        <span className="count">{shipments.length}</span>
      </div>
      {loading && shipments.length === 0 ? (
        <div className="rail-list" aria-busy="true">
          {[0, 1, 2].map((key) => <div key={key} className="skeleton rail-skeleton" />)}
        </div>
      ) : shipments.length === 0 ? (
        <div className="rail-empty">
          <strong>No shipments yet</strong>
          <p>Shipments appear here as soon as the API registers them.</p>
        </div>
      ) : (
        <ul className="rail-list">
          {ordered.map((item) => {
            const report = riskReports[item.shipmentId];
            const risk = report?.overallRisk;
            const worst = report?.waypointSamples.slice().sort((a, b) => b.segmentDelayMins - a.segmentDelayMins)[0];
            const remaining = Math.max(0, item.coldChain.remainingExcursionMins);
            const usedPct = report && remaining > 0 ? Math.min(100, (report.projectedExcursionDeltaMins / remaining) * 100) : 0;
            const first = item.stops[0]?.hubName ?? item.waypoints[0]?.label ?? 'Origin';
            const last = item.stops.at(-1)?.hubName ?? item.waypoints.at(-1)?.label ?? 'Destination';
            return (
              <li key={item.shipmentId}>
                <button
                  type="button"
                  className={`rail-item edge-${risk ? riskTone(risk) : stateTone(item.workflowState)}`}
                  aria-current={item.shipmentId === selectedId ? 'true' : undefined}
                  onClick={() => onSelect(item.shipmentId)}
                >
                  <strong>{item.shipmentId}</strong>
                  <span className="rail-route">{first} to {last}</span>
                  <span className="rail-meta">
                    <Tag tone={stateTone(item.workflowState)}>{stateLabel(item.workflowState)}</Tag>
                    <span>{item.vehicleId}</span>
                    {item.coldChain.isColdChain && <span>{formatDuration(item.coldChain.remainingExcursionMins)} thermal buffer</span>}
                    {worst && <span className="rail-weather">{worst.label}: {worst.conditionSummary}{worst.segmentDelayMins > 0 ? `, +${worst.segmentDelayMins} min` : ''}</span>}
                  </span>
                  {item.coldChain.isColdChain && report && (
                    <span
                      className={`rail-thermal tone-${thermalTone(report.projectedExcursionDeltaMins, remaining)}`}
                      role="meter"
                      aria-label="Projected thermal exposure"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(usedPct)}
                    >
                      <i style={{ width: `${usedPct}%` }} />
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </nav>
  );
}
