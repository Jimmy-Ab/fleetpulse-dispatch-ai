import { useEffect, useState } from 'react';
import type { ShipmentRecord, StreamEvent } from '@fleetpulse/shared';
import { dispatchApiClient, setDispatcherApiKey } from './services/api-client';
import { useShipmentStream } from './hooks/useShipmentStream';
import { ErrorBoundary } from './components/common/ErrorBoundary';

export function App(): JSX.Element {
  const [shipments, setShipments] = useState<ShipmentRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [approvedBy, setApprovedBy] = useState('Dispatch lead');
  const [disruption, setDisruption] = useState<'CORRIDOR_FLASH_FLOOD' | 'PRIMARY_REEFER_BAY_OUTAGE' | 'SIMULATED_API_FAILURE'>('CORRIDOR_FLASH_FLOOD');
  const [replyToken, setReplyToken] = useState('');
  const [replySender, setReplySender] = useState('');
  const [replyText, setReplyText] = useState('');
  const selected = shipments.find((item) => item.shipmentId === selectedId) ?? null;
  const stream = useShipmentStream(selected?.shipmentId ?? null);

  const refresh = async (): Promise<void> => {
    setError('');
    try {
      const rows = await dispatchApiClient.listShipments();
      setShipments(rows);
      setSelectedId((current) => current && rows.some((row) => row.shipmentId === current) ? current : rows[0]?.shipmentId ?? null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Shipment list could not be loaded.');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void refresh(); const timer = window.setInterval(() => void refresh(), 30_000); return () => window.clearInterval(timer); }, []);
  useEffect(() => { if (stream.events.length > 0) void refresh(); }, [stream.events.length]);

  const activeCount = shipments.filter((item) => !['COMPLETED', 'COMPENSATED_FAILURE'].includes(item.workflowState)).length;
  const atRiskValue = shipments.filter((item) => item.coldChain.isColdChain && !['MONITORING', 'COMPLETED'].includes(item.workflowState)).reduce((sum, item) => sum + item.coldChain.cargoValueUsd, 0);
  const blockedBays = shipments.reduce((sum, item) => sum + item.stops.reduce((total, stop) => total + (stop.operationalConstraints?.blockedBays.length ?? 0), 0), 0);
  const slaOptions = shipments.flatMap((item) => item.mitigationOptions);
  const slaRate = slaOptions.length ? Math.round(100 * slaOptions.filter((item) => item.slaPreserved).length / slaOptions.length) : null;
  const events: StreamEvent[] = stream.events.slice(-8).reverse();

  const perform = async (work: () => Promise<unknown>, message: string): Promise<void> => {
    setBusy(true); setError(''); setNotice('');
    try { await work(); setNotice(message); await refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'The action could not be completed.'); }
    finally { setBusy(false); }
  };
  const plan = (): void => { if (selected) void perform(() => dispatchApiClient.plan(selected.shipmentId), 'Risk check complete. Verified options are ready for review.'); };
  const approve = (optionId: 'OPTION_A' | 'OPTION_B' | 'OPTION_C'): void => { if (selected) void perform(() => dispatchApiClient.approve(selected.shipmentId, { optionId, approvedBy }), 'Approval sent. The live execution trace will show each action.'); };
  const simulate = (): void => {
    if (!selected) return;
    void perform(() => dispatchApiClient.simulate(selected.shipmentId, { scenario: disruption, delayMinutes: 45, affectedBayId: selected.stops.find((stop) => stop.status === 'PENDING')?.assignedBayId }), 'Disruption simulated. Review the updated options.');
  };
  const submitReply = (): void => {
    if (!selected) return;
    void perform(() => dispatchApiClient.submitInboundReply({ actionToken: replyToken, senderEmail: replySender, subject: 'Operations update', bodyText: replyText, receivedAtIso: new Date().toISOString() }), 'Reply received. Constraints have been checked and replanning started.');
  };

  return (
    <ErrorBoundary>
      <div className="dispatch-app">
        <header className="topbar">
          <div className="brand"><span className="brand-mark">F</span><div><h1>FleetPulse</h1><p>Dispatch control</p></div></div>
          <div className="topbar-right"><label className="key-control"><span>Dispatcher key</span><input type="password" aria-label="Dispatcher API key" autoComplete="off" placeholder="Optional locally" value={apiKey} onChange={(event) => { setApiKey(event.target.value); setDispatcherApiKey(event.target.value); }} /></label><span className={'live-indicator ' + (stream.isConnected ? 'is-live' : '')}><i />{stream.isConnected ? 'Live shipment feed' : 'Feed idle'}</span><button className="quiet-button" onClick={() => void refresh()} aria-label="Refresh shipments">↻ Refresh</button></div>
        </header>
        <main className="console-layout">
          <section className="welcome-row"><div><p className="eyebrow">Operations desk / Addis Ababa</p><h2>Shipment control</h2><p className="subhead">Monitor the corridor, review recovery plans, and keep each dispatch moving.</p></div><span className="snapshot-time">Updates every 30 seconds</span></section>
          {error && <div className="notice notice-error" role="alert">{error}</div>}
          {notice && <div className="notice notice-success" role="status">{notice}</div>}
          <section className="metric-strip" aria-label="Operational KPI Strip">
            <Metric label="Active shipments" value={String(activeCount).padStart(2, '0')} detail="Across monitored routes" tone="ice" />
            <Metric label="Cold cargo at risk" value={formatMoney(atRiskValue)} detail="Value in active recovery" tone="amber" />
            <Metric label="Bay constraints" value={String(blockedBays).padStart(2, '0')} detail="Unavailable bays recorded" tone="lime" />
            <Metric label="SLA-preserving plans" value={slaRate === null ? '—' : slaRate + '%'} detail={slaOptions.length ? slaOptions.length + ' verified options' : 'No plans generated yet'} tone="neutral" />
          </section>
          <div className="workspace-grid">
            <aside className="shipment-rail">
              <div className="rail-heading"><h3>Shipments</h3><span>{shipments.length}</span></div>
              {loading && shipments.length === 0 ? <p className="empty-copy">Loading dispatches…</p> : shipments.length === 0 ? <div className="empty-state"><strong>No shipments registered</strong><p>Once shipment records arrive, they’ll appear here for monitoring.</p></div> : <div className="shipment-list">{shipments.map((item) => <button key={item.shipmentId} onClick={() => setSelectedId(item.shipmentId)} className={'shipment-item ' + (item.shipmentId === selected?.shipmentId ? 'selected' : '')}><span className="shipment-item-top"><strong>{item.shipmentId}</strong><span className={'state-dot state-' + item.workflowState.toLowerCase()} /></span><span className="shipment-route">{item.stops[0]?.hubName ?? 'Origin'} <b>→</b> {item.stops.at(-1)?.hubName ?? 'Destination'}</span><span className="shipment-item-bottom"><span>{item.vehicleId}</span><StateBadge state={item.workflowState} /></span></button>)}</div>}
              <div className="rail-foot"><span className="tiny-dot" /> Auto-refreshing every 30 sec</div>
            </aside>
            <div className="primary-column" role="region" aria-label="Fleet and Thermal Corridor Board">
              {selected ? <><section className="panel route-panel"><div className="panel-header"><div><p className="eyebrow">Selected dispatch</p><h3>{selected.shipmentId}</h3></div><StateBadge state={selected.workflowState} /></div><div className="shipment-facts"><span><small>Vehicle</small><strong>{selected.vehicleId}</strong></span><span><small>Driver</small><strong>{selected.driverId}</strong></span><span><small>Commodity</small><strong>{selected.coldChain.commodityName}</strong></span><span><small>Temperature band</small><strong>{selected.coldChain.minTempC}–{selected.coldChain.maxTempC}°C</strong></span></div><div className="route-visual"><div className="route-track"><span className="route-origin">●</span><span className="route-line" /><span className="route-destination">◆</span></div><div className="route-labels">{selected.waypoints.slice(0, 5).map((point, index) => <span key={point.label}><small>{index === 0 ? 'ORIGIN' : index === selected.waypoints.length - 1 ? 'DESTINATION' : 'WAYPOINT'}</small><strong>{point.label}</strong></span>)}</div></div><div className="thermal-band"><div className="thermal-copy"><div><small>Remaining thermal window</small><strong>{selected.coldChain.remainingExcursionMins} min</strong></div><span>Safe range {selected.coldChain.minTempC}°–{selected.coldChain.maxTempC}°C</span></div><div className="thermal-meter"><span style={{ width: Math.max(5, Math.min(100, selected.coldChain.remainingExcursionMins)) + '%' }} /></div></div><div className="stop-list"><div className="subsection-heading"><h4>Upcoming stops</h4><span>{selected.stops.filter((stop) => ['PENDING', 'EN_ROUTE'].includes(stop.status)).length} remaining</span></div>{selected.stops.length ? selected.stops.slice().sort((a, b) => a.sequence - b.sequence).map((stop) => <div className="stop-row" key={stop.stopId}><span className="stop-index">{String(stop.sequence).padStart(2, '0')}</span><div className="stop-details"><strong>{stop.hubName}</strong><small>{stop.stopId} · {stop.requiresReefer ? 'Reefer required' : 'Ambient'}</small></div><div className="stop-time"><strong>{formatTime(stop.scheduledArrivalIso)}</strong><small>{stop.assignedBayId ?? 'Bay unassigned'}</small></div><span className={'stop-status status-' + stop.status.toLowerCase()}>{stop.status.replace('_', ' ')}</span></div>) : <p className="empty-copy">No route stops have been added.</p>}</div></section>
              <section className="panel trace-panel"><div className="panel-header"><div><p className="eyebrow">Event stream</p><h3>Dispatch trace</h3></div><span className="trace-count">{stream.events.length} events</span></div>{events.length ? <ol className="trace-list">{events.map((event) => <li key={event.eventId}><span className={'trace-symbol trace-' + event.type.toLowerCase()} /><div><strong>{eventLabel(event)}</strong><small>{event.timestampIso ? formatDateTime(event.timestampIso) : 'Just now'}{event.type === 'FSM_TRANSITION' && 'payload' in event ? ' · ' + event.payload.fromState + ' → ' + event.payload.toState : ''}</small></div></li>)}</ol> : <div className="trace-empty"><span>◌</span><p>Live planning and execution events will appear here.</p></div>}</section></> : <section className="panel welcome-empty"><div className="empty-glyph">⌁</div><h3>Select a shipment</h3><p>Choose a dispatch from the left rail to inspect its route, cold-chain status, and recovery options.</p></section>}
            </div>
            <aside className="action-column">
              <section className="panel workbench-panel" aria-label="Agent Reasoning and Mitigation Workbench"><div className="panel-header"><div><p className="eyebrow">Recovery workbench</p><h3>Mitigation options</h3></div><span className="option-count">{selected?.mitigationOptions.length ?? 0}</span></div><p className="panel-intro">Plans are checked against bay, route, and cold-chain constraints before approval.</p><button className="primary-button" disabled={!selected || busy || !['MONITORING', 'COMPENSATED_FAILURE'].includes(selected.workflowState)} onClick={plan}>{busy ? 'Working…' : 'Check corridor risk'}</button>{selected?.workflowState === 'AWAITING_APPROVAL' && <div className="approval-note"><span>Approval required</span><label htmlFor="approver">Approver name</label><input id="approver" value={approvedBy} onChange={(event) => setApprovedBy(event.target.value)} /></div>}{selected?.mitigationOptions.length ? <div className="option-list">{selected.mitigationOptions.map((option) => <article className={'option-card ' + (option.verifierPassed ? 'verified' : 'rejected')} key={option.optionId}><div className="option-top"><span>{option.optionId.replace('OPTION_', 'Option ')}</span><span className={option.verifierPassed ? 'verified-label' : 'rejected-label'}>{option.verifierPassed ? 'Verified' : 'Rejected'}</span></div><h4>{option.title}</h4><p className="option-meta">{option.strategyType.replaceAll('_', ' ').toLowerCase()} · {option.targetHubId} · {option.assignedBayId}</p><div className="option-stats"><span><small>Arrival</small><strong>{formatTime(option.proposedEtaIso)}</strong></span><span><small>Delay</small><strong>{option.estimatedDelayMins ?? '—'} min</strong></span><span><small>Cost</small><strong>{formatMoney(option.estimatedCostUsd)}</strong></span></div><div className="option-outcome"><span className={option.slaPreserved ? 'outcome-good' : 'outcome-watch'}>{option.slaPreserved ? 'SLA preserved' : 'SLA at risk'}</span><span>{option.projectedSpoilageRiskPct}% spoilage risk</span></div>{option.verifierNotes.length > 0 && <ul className="verifier-notes">{option.verifierNotes.slice(0, 2).map((note) => <li key={note}>{note}</li>)}</ul>}{option.verifierPassed && selected?.workflowState === 'AWAITING_APPROVAL' && <button className="approve-button" disabled={busy || !approvedBy.trim()} onClick={() => approve(option.optionId)}>Approve and execute</button>}</article>)}</div> : <div className="option-empty"><span>◇</span><strong>No recovery plan yet</strong><p>Run a corridor risk check to generate verified options for this shipment.</p></div>}</section>
              <section className="panel simulator-panel"><div className="panel-header"><div><p className="eyebrow">Training tools</p><h3>Disruption simulator</h3></div><span className="training-tag">Local use</span></div><label htmlFor="disruption">Scenario</label><select id="disruption" value={disruption} onChange={(event) => setDisruption(event.target.value as typeof disruption)}><option value="CORRIDOR_FLASH_FLOOD">Flash flood on corridor</option><option value="PRIMARY_REEFER_BAY_OUTAGE">Reefer bay outage</option><option value="SIMULATED_API_FAILURE">External API failure</option></select><button className="quiet-button full-button" disabled={!selected || busy} onClick={simulate}>Run disruption scenario</button></section>
              <section className="panel reply-panel"><div className="panel-header"><div><p className="eyebrow">Closed-loop operations</p><h3>Inbound reply simulator</h3></div><span className="training-tag">Signed</span></div><p className="panel-intro">Test a stakeholder reply using the signed action token from an outbound notice.</p><label htmlFor="reply-token">Action token</label><input id="reply-token" value={replyToken} onChange={(event) => setReplyToken(event.target.value)} placeholder="Paste signed token" /><label htmlFor="reply-sender">Stakeholder email</label><input id="reply-sender" type="email" value={replySender} onChange={(event) => setReplySender(event.target.value)} placeholder="warehouse@example.com" /><label htmlFor="reply-text">Reply message</label><textarea id="reply-text" value={replyText} onChange={(event) => setReplyText(event.target.value)} placeholder="Bay 4 is unavailable until 14:00. Please use Bay 2." rows={3} /><button className="quiet-button full-button" disabled={!selected || busy || !replyToken || !replySender || !replyText} onClick={submitReply}>Send test reply</button></section>
            </aside>
          </div>
          <footer className="page-footer"><span>FleetPulse Dispatch AI</span><span>Operational changes require policy verification and dispatcher approval.</span></footer>
        </main>
      </div>
    </ErrorBoundary>
  );
}

function Metric({ label, value, detail, tone }: { label: string; value: string; detail: string; tone: string }): JSX.Element {
  return <article className="metric"><span className={'metric-indicator ' + tone} /><div><p>{label}</p><strong>{value}</strong><small>{detail}</small></div></article>;
}

function StateBadge({ state }: { state: ShipmentRecord['workflowState'] }): JSX.Element {
  const label = state.replaceAll('_', ' ').toLowerCase();
  return <span className={'state-badge state-badge-' + state.toLowerCase()}>{label}</span>;
}

function formatMoney(value: number): string { return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value); }
function formatTime(value: string): string { const date = new Date(value); return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
function formatDateTime(value: string): string { const date = new Date(value); return Number.isNaN(date.getTime()) ? value : date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
function eventLabel(event: StreamEvent): string {
  if (event.type === 'FSM_TRANSITION') return 'Workflow state updated';
  if (event.type === 'TELEMETRY_SCORED') return 'Corridor risk evaluated';
  if (event.type === 'SAGA_STEP_UPDATE') return event.payload.toolName + ' · ' + event.payload.status.toLowerCase();
  if (event.type === 'POLICY_VERIFIER_RESULT') return 'Policy check ' + (event.payload.passed ? 'passed' : 'failed');
  if (event.type === 'PLANNER_OPTIONS_DRAFTED') return 'Mitigation options drafted';
  if (event.type === 'INBOUND_WEBHOOK_REPLAN') return 'Stakeholder reply triggered replanning';
  if (event.type === 'ERROR') return event.payload.message;
  return event.type.replaceAll('_', ' ').toLowerCase();
}

export default App;
