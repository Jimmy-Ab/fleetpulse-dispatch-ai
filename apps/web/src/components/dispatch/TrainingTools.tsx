import { useEffect, useState } from 'react';
import type { ChaosDisruptionScenario, ShipmentRecord } from '@fleetpulse/shared';

const SCENARIOS: Array<{ value: ChaosDisruptionScenario; label: string; detail: string }> = [
  { value: 'CORRIDOR_FLASH_FLOOD', label: 'Flash flood on the corridor', detail: 'Adds 75 minutes of corridor delay and drafts recovery options.' },
  { value: 'PRIMARY_REEFER_BAY_OUTAGE', label: 'Reefer bay outage', detail: 'Blocks the assigned bay at the next stop and drafts options around it.' },
  { value: 'SIMULATED_API_FAILURE', label: 'Notification provider failure', detail: 'Drafts options as usual. On approval, the stakeholder notice fails so you can watch the reservation roll back.' },
];

interface DisruptionSimulatorProps {
  shipment: ShipmentRecord | null;
  pending: string | null;
  onSimulate: (scenario: ChaosDisruptionScenario) => void;
}

export function DisruptionSimulator({ shipment, pending, onSimulate }: DisruptionSimulatorProps): JSX.Element {
  const [scenario, setScenario] = useState<ChaosDisruptionScenario>('CORRIDOR_FLASH_FLOOD');
  const current = SCENARIOS.find((item) => item.value === scenario)!;
  const firstBay = shipment?.stops.find((stop) => stop.status === 'PENDING')?.assignedBayId;
  const canSimulate = shipment?.workflowState === 'MONITORING' && pending === null;

  return (
    <section className="tools surface" aria-labelledby="simulator-title">
      <div className="section-head">
        <h2 id="simulator-title">Disruption simulator</h2>
        <span>Local and staging only</span>
      </div>
      <div className="tool-inline">
        <label className="field">
          <span>Scenario</span>
          <select value={scenario} onChange={(event) => setScenario(event.target.value as ChaosDisruptionScenario)}>
            {SCENARIOS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        <button type="button" className="btn btn-ghost" disabled={!canSimulate} onClick={() => onSimulate(scenario)}>
          {pending === 'simulate' ? 'Running scenario…' : 'Run scenario'}
        </button>
      </div>
      <p className="hint">{current.detail}{scenario === 'PRIMARY_REEFER_BAY_OUTAGE' && firstBay ? ` Affected bay: ${firstBay}.` : ''}</p>
      {shipment && shipment.workflowState !== 'MONITORING' && <p className="hint">Scenarios start from monitoring.</p>}
    </section>
  );
}

interface ReplySimulatorProps {
  shipment: ShipmentRecord | null;
  pending: string | null;
  onRequestToken: () => Promise<{ actionToken: string; senderEmail: string } | null>;
  onReply: (reply: { actionToken: string; senderEmail: string; bodyText: string }) => void;
}

export function ReplySimulator({ shipment, pending, onRequestToken, onReply }: ReplySimulatorProps): JSX.Element {
  const [token, setToken] = useState('');
  const [sender, setSender] = useState('');
  const [reply, setReply] = useState('');
  useEffect(() => { setToken(''); setSender(''); }, [shipment?.shipmentId]);

  const fetchToken = async (): Promise<void> => {
    const issued = await onRequestToken();
    if (issued) { setToken(issued.actionToken); setSender(issued.senderEmail); }
  };

  return (
    <section className="tools surface" aria-labelledby="reply-title">
      <div className="section-head">
        <h2 id="reply-title">Inbound reply simulator</h2>
        <span>Local and staging only</span>
      </div>
      <p className="hint">Sends a reply through the signed webhook, exactly as an email reply would arrive. Parsing the reply requires a Gemini API key on the server.</p>
      <button type="button" className="btn btn-ghost btn-block" disabled={!shipment || pending !== null} onClick={() => void fetchToken()}>
        {token ? 'Issue a fresh test token' : 'Issue a test token'}
      </button>
      {token && <p className="hint tone-done">Signed token issued for {sender}. It expires in 30 minutes.</p>}
      <label className="field">
        <span>Reply from the warehouse</span>
        <textarea
          rows={3}
          value={reply}
          onChange={(event) => setReply(event.target.value)}
          placeholder="Bay 2 compressor is down until 16:00, please move us to Bay 4."
        />
      </label>
      <button
        type="button"
        className="btn btn-ghost btn-block"
        disabled={!token || !sender || reply.trim() === '' || pending !== null}
        onClick={() => onReply({ actionToken: token, senderEmail: sender, bodyText: reply.trim() })}
      >
        {pending === 'reply' ? 'Sending reply…' : 'Send reply'}
      </button>
    </section>
  );
}
