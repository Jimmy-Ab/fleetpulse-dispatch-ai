import type { CorridorRiskReport, RouteStop, ShipmentRecord, WaypointWeatherSample } from '@fleetpulse/shared';
import {
  formatDuration, formatMoney, formatTime, riskLabel, riskTone, stateLabel, stateTone, thermalTone,
} from '../../lib/format';
import { Tag } from './Tag';
import { RouteMap } from './RouteMap';

interface ShipmentBoardProps {
  shipment: ShipmentRecord;
  riskReport?: CorridorRiskReport;
}

export function ShipmentBoard({ shipment, riskReport }: ShipmentBoardProps): JSX.Element {
  const { coldChain } = shipment;
  return (
    <section className="board surface" aria-label="Fleet and Thermal Corridor Board">
      <header className="board-head">
        <div>
          <h2>{shipment.shipmentId}</h2>
          <p className="board-sub">
            {coldChain.commodityName}
            {coldChain.isColdChain && <> held at {coldChain.minTempC}–{coldChain.maxTempC}°C</>}
          </p>
        </div>
        <div className="board-tags">
          {riskReport && <Tag tone={riskTone(riskReport.overallRisk)}>{riskLabel(riskReport.overallRisk)}</Tag>}
          <Tag tone={stateTone(shipment.workflowState)}>{stateLabel(shipment.workflowState)}</Tag>
        </div>
      </header>

      <dl className="facts">
        <div><dt>Vehicle</dt><dd>{shipment.vehicleId}</dd></div>
        <div><dt>Driver</dt><dd>{shipment.driverId}</dd></div>
        <div><dt>Cargo value</dt><dd>{formatMoney(coldChain.cargoValueUsd)}</dd></div>
        <div><dt>Route time left</dt><dd>{formatDuration(shipment.remainingRouteDurationMins)}</dd></div>
      </dl>

      <RouteMap shipment={shipment} riskReport={riskReport} />
      <ThermalGauge shipment={shipment} riskReport={riskReport} />
      <CorridorTrack shipment={shipment} riskReport={riskReport} />
      <StopList stops={shipment.stops} />
    </section>
  );
}

function ThermalGauge({ shipment, riskReport }: ShipmentBoardProps): JSX.Element {
  const { coldChain } = shipment;
  if (!coldChain.isColdChain) {
    return (
      <div className="gauge gauge-ambient">
        <p className="gauge-title">Ambient cargo</p>
        <p className="gauge-hint">No temperature limit applies to this load.</p>
      </div>
    );
  }

  const remaining = Math.max(0, coldChain.remainingExcursionMins);
  const projected = riskReport?.projectedExcursionDeltaMins;
  const tone = projected === undefined ? 'safe' : thermalTone(projected, remaining);
  const usedPct = projected === undefined || remaining === 0 ? 0 : Math.min(100, (projected / remaining) * 100);
  const marginMins = projected === undefined ? undefined : remaining - projected;

  return (
    <div className={`gauge tone-${tone}`}>
      <div className="gauge-copy">
        <div>
          <p className="gauge-title">Time the cargo can stay safe</p>
          <p className="gauge-reading">{formatDuration(remaining)}<span> remaining</span></p>
        </div>
        <p className="gauge-hint">
          {projected === undefined
            ? 'Check route risk to see how much of this time the trip will use.'
            : marginMins !== undefined && marginMins <= 0
              ? `Projected exposure of ${formatDuration(projected)} exceeds the buffer. Spoilage is likely without a recovery plan.`
              : `Corridor delays use ${formatDuration(projected)} of it, leaving ${formatDuration(marginMins)} of margin.`}
        </p>
      </div>
      <div
        className="gauge-track"
        role="meter"
        aria-label="Projected thermal exposure as a share of the safe buffer"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(usedPct)}
        aria-valuetext={projected === undefined ? 'Not yet projected' : `${Math.round(usedPct)}% of the buffer used`}
      >
        <span className="gauge-fill" />
        <span className="gauge-rest" style={{ transform: `translateX(${usedPct}%)` }} />
        <span className="gauge-mark" style={{ left: '40%' }} aria-hidden="true" />
        <span className="gauge-mark" style={{ left: '75%' }} aria-hidden="true" />
      </div>
      <div className="gauge-scale" aria-hidden="true">
        <span>Departure</span>
        <span>Watch at 40%</span>
        <span>High at 75%</span>
        <span>Spoilage</span>
      </div>
    </div>
  );
}

function CorridorTrack({ shipment, riskReport }: ShipmentBoardProps): JSX.Element {
  const samples: Array<Partial<WaypointWeatherSample> & { label: string }> =
    riskReport?.waypointSamples.length ? riskReport.waypointSamples : shipment.waypoints.map((point) => ({ label: point.label }));

  return (
    <section className="corridor" aria-labelledby="corridor-title">
      <div className="section-head">
        <h3 id="corridor-title">Weather along the route</h3>
        <span>
          {riskReport
            ? `${formatDuration(riskReport.projectedTotalDelayMins)} projected delay, checked ${formatTime(riskReport.evaluatedAtIso)}`
            : 'Not checked yet'}
        </span>
      </div>
      <ol className="corridor-track" style={{ ['--stops' as string]: samples.length }}>
        {samples.map((sample, index) => {
          const delay = sample.segmentDelayMins ?? 0;
          const tone = sample.segmentDelayMins === undefined ? 'neutral' : delay >= 15 ? 'high' : delay > 0 ? 'watch' : 'safe';
          return (
            <li key={`${sample.label}-${index}`} className={`corridor-node tone-${tone}`}>
              <span className="node-dot" aria-hidden="true" />
              <strong>{sample.label}</strong>
              {sample.conditionSummary !== undefined ? (
                <span className="node-weather">
                  <span>{Math.round(sample.ambientTempC ?? 0)}°C, {sample.conditionSummary}</span>
                  <span>
                    {(sample.precipitationMmPerHr ?? 0) > 0 && `${sample.precipitationMmPerHr?.toFixed(1)} mm/h rain, `}
                    {Math.round(sample.windSpeedKph ?? 0)} km/h wind
                  </span>
                  {delay > 0 && <span className="node-delay">+{delay} min</span>}
                </span>
              ) : (
                <span className="node-weather">{index === 0 ? 'Origin' : index === samples.length - 1 ? 'Destination' : 'Waypoint'}</span>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function StopList({ stops }: { stops: RouteStop[] }): JSX.Element {
  const ordered = stops.slice().sort((a, b) => a.sequence - b.sequence);
  const remaining = stops.filter((stop) => stop.status === 'PENDING' || stop.status === 'EN_ROUTE').length;
  return (
    <section className="stops" aria-labelledby="stops-title">
      <div className="section-head">
        <h3 id="stops-title">Stops</h3>
        <span>{remaining} of {stops.length} remaining</span>
      </div>
      {ordered.length === 0 ? (
        <p className="muted-copy">No stops are scheduled on this route.</p>
      ) : (
        <ol className="stop-list">
          {ordered.map((stop) => {
            const blocked = stop.operationalConstraints?.blockedBays ?? [];
            const preferred = stop.operationalConstraints?.preferredBayId;
            return (
              <li key={stop.stopId} className={`stop stop-${stop.status.toLowerCase()}`}>
                <span className="stop-seq" aria-label={`Stop ${stop.sequence}`}>{stop.sequence}</span>
                <div className="stop-main">
                  <strong>{stop.hubName}</strong>
                  <span>
                    {stop.assignedBayId ?? 'No bay assigned'}
                    {stop.requiresReefer ? ', reefer dock' : ', standard dock'}
                  </span>
                  {(blocked.length > 0 || preferred) && (
                    <span className="stop-constraints">
                      {blocked.map((item) => (
                        <span key={item.bayId} className="constraint">
                          {item.bayId} blocked{item.unavailableUntilIso ? ` until ${formatTime(item.unavailableUntilIso)}` : ''}
                        </span>
                      ))}
                      {preferred && <span className="constraint constraint-prefer">Prefers {preferred}</span>}
                    </span>
                  )}
                </div>
                <div className="stop-time">
                  <strong>{formatTime(stop.scheduledArrivalIso)}</strong>
                  <span>window to {formatTime(stop.windowEndIso)}</span>
                </div>
                <div className="stop-penalty">
                  <strong>{formatMoney(stop.latePenaltyUsd)}</strong>
                  <span>late penalty</span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
