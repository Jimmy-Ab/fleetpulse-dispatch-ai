import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChaosDisruptionScenario, CorridorRiskReport, MitigationOptionId, MonitoringStatusDto, PlanMitigationResponseDto, ShipmentRecord } from '@fleetpulse/shared';
import { summarizeOperationalKpis } from '@fleetpulse/shared/operational-kpis';
import { AUTOPILOT_UNDO_WINDOW_MINS } from '@fleetpulse/shared/decision-value';
import type { LoginResponseDto } from '@fleetpulse/shared';
import { dispatchApiClient } from './services/api-client';
import { canAct as roleCanAct, getSession, onSessionChange, setSession } from './services/session';
import { LoginPage } from './pages/LoginPage';
import { HistoryPage } from './pages/HistoryPage';
import { NextStep } from './components/dispatch/NextStep';
import { useShipmentStream } from './hooks/useShipmentStream';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { TopBar } from './components/dispatch/TopBar';
import { KpiStrip } from './components/dispatch/KpiStrip';
import { ShipmentRail } from './components/dispatch/ShipmentRail';
import { ShipmentBoard } from './components/dispatch/ShipmentBoard';
import { OptionsWorkbench } from './components/dispatch/OptionsWorkbench';
import { LiveTrace } from './components/dispatch/LiveTrace';
import { DisruptionSimulator, ReplySimulator } from './components/dispatch/TrainingTools';
import { BayTimeline } from './components/dispatch/BayTimeline';
import { describeError, optionLetter } from './lib/format';

type Pending = 'plan' | 'approve' | 'undo' | 'simulate' | 'reply' | 'token' | 'scan' | null;
interface Notice { tone: 'done' | 'critical' | 'watch'; text: string }

const POLL_INTERVAL_MS = 30_000;
const STREAM_REFRESH_DEBOUNCE_MS = 400;
const FAILURE_LEADS: Record<Exclude<Pending, null>, string> = {
  plan: 'Risk check failed.',
  approve: 'The plan was not carried out.',
  undo: 'Undo did not finish.',
  simulate: 'Scenario did not run.',
  reply: 'Reply was rejected.',
  token: 'Test token was not issued.',
  scan: 'The check did not run.',
};

/** Turns a plan response into the dispatcher-facing outcome, including autopilot executions. */
function planNotice(result: PlanMitigationResponseDto, lead: string): Notice {
  if (result.autoExecuted) {
    const letter = optionLetter(result.options[0]?.optionId ?? '');
    return result.workflowState === 'COMPLETED'
      ? { tone: 'done', text: `${lead} It was a small change, so the autopilot carried out option ${letter}. You can undo it for a few minutes.` }
      : { tone: 'critical', text: `${lead} The autopilot tried option ${letter}, but a step failed and FleetPulse reversed what it had done.` };
  }
  if (!result.riskReport.requiresMitigation) return { tone: 'done', text: 'The route looks fine. Nothing needs to change.' };
  if (result.options.length === 0) return { tone: 'watch', text: `${lead} No safe option was found. FleetPulse keeps watching and will try again.` };
  return { tone: 'watch', text: `${lead} ${result.options.length} safe ${result.options.length === 1 ? 'option is' : 'options are'} ready. Pick one to approve.` };
}

/** Reads `#/history/<id>`; everything else is the board. */
function useHashRoute(): { page: 'board' } | { page: 'history'; shipmentId: string } {
  const read = () => {
    const match = /^#\/history\/(.+)$/.exec(window.location.hash);
    return match ? { page: 'history' as const, shipmentId: decodeURIComponent(match[1]) } : { page: 'board' as const };
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const update = () => setRoute(read());
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  return route;
}

export function App(): JSX.Element {
  const [session, setCurrent] = useState<LoginResponseDto | null>(getSession);
  useEffect(() => onSessionChange(setCurrent), []);
  return <ErrorBoundary>{session ? <Console session={session} /> : <LoginPage />}</ErrorBoundary>;
}

function Console({ session }: { session: LoginResponseDto }): JSX.Element {
  const route = useHashRoute();
  const canAct = roleCanAct(session.user);
  const [shipments, setShipments] = useState<ShipmentRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [riskReports, setRiskReports] = useState<Record<string, CorridorRiskReport>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [pending, setPending] = useState<Pending>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [monitoring, setMonitoring] = useState<MonitoringStatusDto | null>(null);
  const selected = shipments.find((item) => item.shipmentId === selectedId) ?? null;
  const stream = useShipmentStream(route.page === 'board' ? selected?.shipmentId ?? null : null);

  const refresh = useCallback(async (): Promise<void> => {
    setRefreshing(true);
    try {
      const rows = await dispatchApiClient.listShipments();
      setShipments(rows);
      setLoadError('');
      setSelectedId((current) => (current && rows.some((row) => row.shipmentId === current) ? current : rows[0]?.shipmentId ?? null));
      setMonitoring(await dispatchApiClient.getMonitoring().catch(() => null));
    } catch (cause) {
      setLoadError(describeError(cause));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  // A planning run emits a burst of events; refresh once the burst settles.
  const lastEvent = stream.events.at(-1);
  const refreshTimer = useRef<number>();
  useEffect(() => {
    if (!lastEvent) return;
    if (lastEvent.type === 'TELEMETRY_SCORED') {
      setRiskReports((current) => ({ ...current, [lastEvent.shipmentId]: lastEvent.payload }));
    }
    window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => void refresh(), STREAM_REFRESH_DEBOUNCE_MS);
  }, [lastEvent, refresh]);
  useEffect(() => () => window.clearTimeout(refreshTimer.current), []);

  const run = async <T,>(kind: Exclude<Pending, null>, work: () => Promise<T>, onDone: (result: T) => Notice | null): Promise<T | null> => {
    const failureLead = FAILURE_LEADS[kind];
    setPending(kind);
    setNotice(null);
    try {
      const result = await work();
      setNotice(onDone(result));
      await refresh();
      return result;
    } catch (cause) {
      setNotice({ tone: 'critical', text: `${failureLead} ${describeError(cause)}` });
      return null;
    } finally {
      setPending(null);
    }
  };

  const plan = (): void => {
    if (!selected) return;
    void run('plan', () => dispatchApiClient.plan(selected.shipmentId), (result) => {
      setRiskReports((current) => ({ ...current, [result.shipmentId]: result.riskReport }));
      return planNotice(result, 'The route is at risk.');
    });
  };

  const approve = (optionId: MitigationOptionId): void => {
    if (!selected) return;
    void run('approve', () => dispatchApiClient.approve(selected.shipmentId, { optionId }), (result) =>
      result.workflowState === 'COMPLETED'
        ? { tone: 'done', text: `Option ${optionLetter(optionId)} is done. The dock is booked and everyone has been told.` }
        : { tone: 'critical', text: `Option ${optionLetter(optionId)} did not go through. FleetPulse reversed the steps already done; Activity shows which step failed.` });
  };

  const undo = (): void => {
    if (!selected) return;
    void run('undo', () => dispatchApiClient.undo(selected.shipmentId), (result) =>
      result.workflowState === 'COMPENSATED_FAILURE'
        ? { tone: 'done', text: 'Undone. The booking is cancelled and everyone has been told the change is off.' }
        : null);
  };

  const simulate = (scenario: ChaosDisruptionScenario): void => {
    if (!selected) return;
    const affectedBayId = scenario === 'PRIMARY_REEFER_BAY_OUTAGE'
      ? selected.stops.find((stop) => stop.status === 'PENDING')?.assignedBayId
      : undefined;
    void run('simulate', () => dispatchApiClient.simulate(selected.shipmentId, { scenario, affectedBayId }), (result) => {
      setRiskReports((current) => ({ ...current, [result.shipmentId]: result.riskReport }));
      return planNotice(result, 'Scenario applied.');
    });
  };

  const requestToken = async (): Promise<{ actionToken: string; senderEmail: string } | null> => {
    if (!selected) return null;
    return run('token', () => dispatchApiClient.simulateReplyToken(selected.shipmentId), () => null);
  };

  const reply = (input: { actionToken: string; senderEmail: string; bodyText: string }): void => {
    void run('reply', () => dispatchApiClient.submitInboundReply({ ...input, subject: 'Re: FleetPulse dock update', receivedAtIso: new Date().toISOString() }),
      () => ({ tone: 'done', text: 'Reply accepted. FleetPulse applied it and is planning again; watch Activity.' }));
  };

  const scan = (): void => {
    void run('scan', () => dispatchApiClient.scanNow(), (result) => {
      const attention = result.results.filter((item) => item.outcome === 'AWAITING_APPROVAL').length;
      const auto = result.results.filter((item) => item.outcome === 'AUTO_EXECUTED').length;
      const failed = result.results.filter((item) => item.outcome === 'FAILED').length;
      return {
        tone: failed ? 'critical' : attention ? 'watch' : 'done',
        text: `Checked ${result.results.length} ${result.results.length === 1 ? 'shipment' : 'shipments'}: ${attention} need your decision, ${auto} fixed by autopilot, ${failed} failed.`,
      };
    });
  };

  const kpis = summarizeOperationalKpis(shipments);
  const verifiedPlanCount = shipments.reduce((count, item) => count + item.mitigationOptions.filter((option) => option.verifierPassed).length, 0);
  const awaitingApproval = shipments.filter((item) => item.workflowState === 'AWAITING_APPROVAL').length;

  const signOut = (): void => {
    setSession(null);
    window.location.hash = '#/';
  };

  return (
    <div className="app">
      <a className="skip-link" href="#workspace">Skip to shipment workspace</a>
      <TopBar
        user={session.user}
        onSignOut={signOut}
        streamStatus={stream.status}
        onRefresh={() => void refresh()}
        refreshing={refreshing}
        monitoring={monitoring}
        onScan={scan}
        scanning={pending === 'scan'}
        canAct={canAct}
      />
      {route.page === 'history' ? (
        <HistoryPage shipmentId={route.shipmentId} shipment={shipments.find((item) => item.shipmentId === route.shipmentId)} />
      ) : (
        <main className="console" id="workspace">
          <KpiStrip kpis={kpis} verifiedPlanCount={verifiedPlanCount} awaitingApproval={awaitingApproval} />
          {loadError && (
            <div className="banner tone-critical" role="alert">
              <strong>Shipments could not be loaded.</strong> {loadError}
            </div>
          )}
          {notice && (
            <div className={`banner tone-${notice.tone}`} role={notice.tone === 'critical' ? 'alert' : 'status'}>
              <span>{notice.text}</span>
              <button type="button" className="banner-close" onClick={() => setNotice(null)} aria-label="Dismiss message">Dismiss</button>
            </div>
          )}
          <div className="workspace">
            <div className="board-column">
              <ShipmentRail shipments={shipments} riskReports={riskReports} selectedId={selectedId} loading={loading} onSelect={setSelectedId} />
              {selected ? (
                <ShipmentBoard shipment={selected} riskReport={riskReports[selected.shipmentId]} />
              ) : (
                <section className="board surface board-empty" aria-label="Fleet and Thermal Corridor Board">
                  <h2>{loading ? 'Loading shipments…' : 'No shipment selected'}</h2>
                  <p>{loading ? 'Getting the latest shipments.' : 'Choose a shipment to see its route, cargo temperature and stops.'}</p>
                </section>
              )}
              <BayTimeline shipment={selected} version={selected?.version} />
            </div>
            <div className="decision-column">
              <NextStep shipment={selected} canAct={canAct} pending={pending} onUndo={undo} />
              <OptionsWorkbench shipment={selected} pending={pending} canAct={canAct} onPlan={plan} onApprove={approve} />
              {selected && <a className="btn btn-ghost btn-block" href={`#/history/${encodeURIComponent(selected.shipmentId)}`}>See this shipment's history</a>}
              <LiveTrace events={stream.events} status={stream.status} />
              <details className="practice surface">
                <summary>Practice tools</summary>
                <p className="hint">Try FleetPulse on made-up problems. For local and staging use only.</p>
                <fieldset disabled={!canAct}>
                  <DisruptionSimulator shipment={selected} pending={pending} onSimulate={simulate} />
                  <ReplySimulator shipment={selected} pending={pending} onRequestToken={requestToken} onReply={reply} />
                </fieldset>
              </details>
            </div>
          </div>
        </main>
      )}
      <footer className="footer">
        The AI suggests options using read-only lookups; nothing is booked until each option passes fixed safety rules. Small bay changes under 30 minutes may run on autopilot and can be undone for {AUTOPILOT_UNDO_WINDOW_MINS} minutes. Everything else needs a dispatcher's approval.
      </footer>
    </div>
  );
}

export default App;
