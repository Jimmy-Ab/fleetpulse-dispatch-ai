import { useEffect, useState } from 'react';
import type { ShipmentRecord } from '@fleetpulse/shared';
import { AUTOPILOT_UNDO_WINDOW_MINS, autopilotUndoDeadline } from '@fleetpulse/shared/decision-value';
import { optionLetter, type Tone } from '../../lib/format';

interface NextStepProps {
  shipment: ShipmentRecord | null;
  canAct: boolean;
  pending: string | null;
  onUndo: () => void;
}

function countdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** One sentence on what is happening to the selected shipment and what, if anything, the dispatcher should do. */
export function NextStep({ shipment, canAct, pending, onUndo }: NextStepProps): JSX.Element {
  const deadlineMs = shipment ? autopilotUndoDeadline(shipment)?.getTime() : undefined;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (deadlineMs === undefined) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [deadlineMs]);

  const step = guidance(shipment);
  const undoLeft = deadlineMs === undefined ? 0 : deadlineMs - now;

  return (
    <section className={`next-step surface tone-${step.tone}`} aria-labelledby="next-step-title" aria-live="polite">
      <h2 id="next-step-title">{step.title}</h2>
      <p>{step.body}</p>
      {undoLeft > 0 && (
        <div className="undo-row">
          <span>
            You can undo this for <strong className="undo-clock">{countdown(undoLeft)}</strong>. Undo cancels the booking and tells everyone the change is off.
          </span>
          <button type="button" className="btn btn-danger" onClick={onUndo} disabled={!canAct || pending !== null}>
            {pending === 'undo' ? 'Undoing…' : 'Undo'}
          </button>
        </div>
      )}
      {!canAct && shipment && <p className="hint">You are signed in as a viewer. You can watch everything, but only a dispatcher can approve or undo.</p>}
    </section>
  );
}

function guidance(shipment: ShipmentRecord | null): { title: string; body: string; tone: Tone } {
  if (!shipment) return { title: 'Pick a shipment', body: 'Choose a shipment from the list to see its route and what needs doing.', tone: 'neutral' };
  const letter = shipment.selectedOptionId ? optionLetter(shipment.selectedOptionId) : '';
  switch (shipment.workflowState) {
    case 'MONITORING':
      return { title: 'Nothing to do right now', body: 'FleetPulse is watching the weather and traffic on this route. Press "Check route risk" if you want to check it now.', tone: 'safe' };
    case 'RISK_EVALUATED':
    case 'MITIGATION_PLANNED':
    case 'VERIFIED':
      return { title: 'Working on it', body: 'FleetPulse is checking the route and asking the AI for recovery options. Every option is safety-checked before you see it.', tone: 'neutral' };
    case 'AWAITING_APPROVAL':
      return { title: 'Your decision is needed', body: 'The route is at risk. Compare the options below and approve the one you want. Nothing is booked until you approve.', tone: 'watch' };
    case 'EXECUTING':
      return { title: 'Carrying out the plan', body: `Option ${letter} is being carried out: booking the dock and sending messages.`, tone: 'watch' };
    case 'COMPLETED':
      return shipment.approvalMode === 'AUTOPILOT'
        ? { title: 'Fixed automatically', body: `This was a small change, so the autopilot carried out option ${letter} on its own. Dispatchers have ${AUTOPILOT_UNDO_WINDOW_MINS} minutes to undo it.`, tone: 'done' }
        : { title: 'Plan carried out', body: `${shipment.approvedBy ?? 'A dispatcher'} approved option ${letter}. The dock is booked and everyone has been told.`, tone: 'done' };
    case 'COMPENSATED_FAILURE':
      return shipment.undoneBy
        ? { title: 'Change undone', body: `${shipment.undoneBy} undid option ${letter}. Bookings were cancelled. Press "Check route risk" for fresh options.`, tone: 'watch' }
        : { title: 'The plan did not go through', body: `A step of option ${letter} failed, so FleetPulse reversed the steps it had done. Press "Check route risk" to try again.`, tone: 'critical' };
  }
}
