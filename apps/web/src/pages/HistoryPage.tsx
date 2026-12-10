import { useEffect, useState } from 'react';
import type { DecisionRecord, ShipmentRecord, StreamEvent } from '@fleetpulse/shared';
import { dispatchApiClient } from '../services/api-client';
import { describe } from '../lib/event-copy';
import { Tag } from '../components/dispatch/Tag';
import { describeError, formatMoney, stateLabel, stateTone, strategyLabel } from '../lib/format';

interface HistoryPageProps {
  shipmentId: string;
  shipment?: ShipmentRecord;
}

const dateTime = (iso: string): string => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Everything that happened to one shipment: decisions, who made them, the AI's reasons and the estimated value. */
export function HistoryPage({ shipmentId, shipment }: HistoryPageProps): JSX.Element {
  const [events, setEvents] = useState<StreamEvent[] | null>(null);
  const [error, setError] = useState('');
  const [decisionsOnly, setDecisionsOnly] = useState(true);

  useEffect(() => {
    let live = true;
    setEvents(null);
    dispatchApiClient.getHistory(shipmentId)
      .then((result) => { if (live) setEvents(result.events); })
      .catch((cause: unknown) => { if (live) setError(describeError(cause)); });
    return () => { live = false; };
  }, [shipmentId]);

  const decisions = (events ?? []).filter((event): event is Extract<StreamEvent, { type: 'DECISION_RECORDED' }> => event.type === 'DECISION_RECORDED');
  const executed = decisions.filter((event) => event.payload.kind === 'EXECUTED');
  const undone = decisions.filter((event) => event.payload.kind === 'UNDONE');
  const saving = executed.reduce((sum, event) => sum + event.payload.netSavingUsd, 0) - undone.reduce((sum, event) => sum + event.payload.netSavingUsd, 0);
  const shown = decisionsOnly ? decisions : (events ?? []);

  return (
    <main className="history" id="workspace">
      <a className="back-link" href="#/">Back to the board</a>
      <header className="history-head">
        <div>
          <h2>History of {shipmentId}</h2>
          <p className="board-sub">{shipment ? `${shipment.coldChain.commodityName}, truck ${shipment.vehicleId}` : 'Decisions and activity'}</p>
        </div>
        {shipment && <Tag tone={stateTone(shipment.workflowState)}>{stateLabel(shipment.workflowState)}</Tag>}
      </header>

      <dl className="history-tiles">
        <div><dt>Plans carried out</dt><dd>{executed.length}</dd></div>
        <div><dt>By autopilot</dt><dd>{executed.filter((event) => event.payload.mode === 'AUTOPILOT').length}</dd></div>
        <div><dt>Undone</dt><dd>{undone.length}</dd></div>
        <div><dt>Estimated saving</dt><dd>{formatMoney(saving, true)}</dd></div>
      </dl>
      <p className="hint">Saving = late fees avoided plus cargo saved from spoiling, minus what the fix cost. It is an estimate from the risk at the time of the decision.</p>

      <div className="history-filter" role="group" aria-label="What to show">
        <button type="button" className={`btn ${decisionsOnly ? 'btn-primary' : 'btn-ghost'}`} aria-pressed={decisionsOnly} onClick={() => setDecisionsOnly(true)}>Decisions</button>
        <button type="button" className={`btn ${decisionsOnly ? 'btn-ghost' : 'btn-primary'}`} aria-pressed={!decisionsOnly} onClick={() => setDecisionsOnly(false)}>Everything</button>
      </div>

      {error && <div className="banner tone-critical" role="alert">History could not be loaded. {error}</div>}
      {events === null && !error && <p className="muted-copy">Loading history…</p>}
      {events !== null && shown.length === 0 && (
        <p className="muted-copy">{decisionsOnly ? 'No decisions yet. When a plan is approved, carried out by the autopilot, or undone, it appears here.' : 'No activity recorded yet.'}</p>
      )}
      <ol className="history-list">
        {shown.slice().reverse().map((event) => event.type === 'DECISION_RECORDED'
          ? <DecisionCard key={event.eventId} at={event.timestampIso} decision={event.payload} />
          : <ActivityRow key={event.eventId} event={event} />)}
      </ol>
    </main>
  );
}

function DecisionCard({ at, decision }: { at: string; decision: DecisionRecord }): JSX.Element {
  const entry = describe({ eventId: '', shipmentId: '', type: 'DECISION_RECORDED', timestampIso: at, payload: decision });
  return (
    <li className={`decision-card surface tone-${entry.tone}`}>
      <div className="decision-top">
        <time dateTime={at}>{dateTime(at)}</time>
        <Tag tone={decision.kind === 'UNDONE' ? 'watch' : decision.mode === 'AUTOPILOT' ? 'safe' : 'done'}>
          {decision.kind === 'UNDONE' ? 'Undone' : decision.mode === 'AUTOPILOT' ? 'Autopilot' : 'Dispatcher'}
        </Tag>
      </div>
      <h3>{entry.title}</h3>
      <p>{decision.optionTitle}, {strategyLabel(decision.strategyType).toLowerCase()}</p>
      {decision.rationale && <blockquote><span>The AI's reason:</span> {decision.rationale}</blockquote>}
      {decision.kind === 'EXECUTED' && (
        <dl className="decision-money">
          <div><dt>Cost of the fix</dt><dd>{formatMoney(decision.estimatedCostUsd)}</dd></div>
          <div><dt>Late fees avoided</dt><dd>{formatMoney(decision.penaltyAvoidedUsd)}</dd></div>
          <div><dt>Cargo saved</dt><dd>{formatMoney(decision.spoilageAvoidedUsd)}</dd></div>
          <div><dt>Estimated saving</dt><dd>{formatMoney(decision.netSavingUsd)}</dd></div>
        </dl>
      )}
    </li>
  );
}

function ActivityRow({ event }: { event: StreamEvent }): JSX.Element {
  const entry = describe(event);
  return (
    <li className={`trace-entry tone-${entry.tone}`}>
      <time dateTime={event.timestampIso}>{dateTime(event.timestampIso)}</time>
      <div>
        <strong>{entry.title}</strong>
        {entry.detail && <span>{entry.detail}</span>}
      </div>
    </li>
  );
}
