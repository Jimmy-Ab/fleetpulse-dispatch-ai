import type { MitigationOption, MitigationOptionId, ShipmentRecord } from '@fleetpulse/shared';
import { formatDuration, formatMoney, formatTime, optionLetter, strategyLabel } from '../../lib/format';
import { Tag } from './Tag';

interface OptionsWorkbenchProps {
  shipment: ShipmentRecord | null;
  pending: string | null;
  canAct: boolean;
  onPlan: () => void;
  onApprove: (optionId: MitigationOptionId) => void;
}

const PLANNABLE = new Set(['MONITORING', 'COMPENSATED_FAILURE']);

export function OptionsWorkbench({ shipment, pending, canAct, onPlan, onApprove }: OptionsWorkbenchProps): JSX.Element {
  const options = shipment?.mitigationOptions ?? [];
  const awaiting = shipment?.workflowState === 'AWAITING_APPROVAL';
  const canPlan = canAct && shipment !== null && PLANNABLE.has(shipment.workflowState) && pending === null;

  return (
    <section className="workbench surface" aria-label="Agent Reasoning and Mitigation Workbench">
      <div className="section-head workbench-head">
        <h2>Recovery options</h2>
        {awaiting && <Tag tone="watch">Waiting for your decision</Tag>}
      </div>

      {options.length === 0 ? (
        <div className="workbench-empty">
          <p>
            {shipment === null
              ? 'Choose a shipment first.'
              : 'No options yet. "Check route risk" looks at the weather on the route. If the shipment is at risk, the AI suggests up to three fixes and each one is safety-checked.'}
          </p>
          <button type="button" className="btn btn-primary" disabled={!canPlan} onClick={onPlan}>
            {pending === 'plan' ? 'Checking…' : 'Check route risk'}
          </button>
        </div>
      ) : (
        <>
          <OptionTable
            options={options}
            shipment={shipment!}
            approval={awaiting ? { canAct, pending, onApprove } : undefined}
          />
          {awaiting && <p className="hint">Your name is saved with the approval. If any step fails, FleetPulse undoes the steps already done.</p>}
          {canPlan && (
            <button type="button" className="btn btn-ghost btn-block" onClick={onPlan}>
              {pending === 'plan' ? 'Checking…' : 'Check route risk again'}
            </button>
          )}
        </>
      )}
    </section>
  );
}

interface ApprovalControls {
  canAct: boolean;
  pending: string | null;
  onApprove: (optionId: MitigationOptionId) => void;
}

function OptionTable({ options, shipment, approval }: { options: MitigationOption[]; shipment: ShipmentRecord; approval?: ApprovalControls }): JSX.Element {
  const best = (pick: (option: MitigationOption) => number): number => Math.min(...options.map(pick));
  const bestCost = best((option) => option.estimatedCostUsd);
  const bestSpoilage = best((option) => option.projectedSpoilageRiskPct);
  const bestEta = best((option) => Date.parse(option.proposedEtaIso));
  const multiple = options.length > 1;
  const mark = (isBest: boolean): string => (multiple && isBest ? 'is-best' : '');
  const executedId = shipment.workflowState === 'AWAITING_APPROVAL' ? undefined : shipment.selectedOptionId;

  return (
    <div className="option-table-wrap">
      <table className="option-table">
        <caption className="sr-only">Recovery options compared by arrival, delay, cost, spoilage risk and delivery deadline</caption>
        <thead>
          <tr>
            <td />
            {options.map((option, index) => (
              <th key={option.optionId} scope="col" className={executedId === option.optionId ? 'is-selected' : ''} style={{ ['--i' as string]: index }}>
                <span className="option-letter">{optionLetter(option.optionId)}</span>
                <span className="option-strategy">{strategyLabel(option.strategyType)}</span>
                <span className="option-title">{option.title}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Arrival</th>
            {options.map((option) => (
              <td key={option.optionId} className={mark(Date.parse(option.proposedEtaIso) === bestEta)}>
                {formatTime(option.proposedEtaIso)}
                <small>{option.targetHubId}, {option.assignedBayId}</small>
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row">Delay</th>
            {options.map((option) => <td key={option.optionId}>{formatDuration(option.estimatedDelayMins)}</td>)}
          </tr>
          <tr>
            <th scope="row">Cost</th>
            {options.map((option) => (
              <td key={option.optionId} className={mark(option.estimatedCostUsd === bestCost)}>{formatMoney(option.estimatedCostUsd)}</td>
            ))}
          </tr>
          {shipment.coldChain.isColdChain && (
            <tr>
              <th scope="row">Spoilage risk</th>
              {options.map((option) => (
                <td key={option.optionId} className={mark(option.projectedSpoilageRiskPct === bestSpoilage)}>
                  {option.projectedSpoilageRiskPct}%
                  <small>{formatDuration(option.projectedExcursionMins)} exposure</small>
                </td>
              ))}
            </tr>
          )}
          <tr>
            <th scope="row">On time?</th>
            {options.map((option) => (
              <td key={option.optionId}>
                <Tag tone={option.slaPreserved ? 'done' : 'watch'}>{option.slaPreserved ? 'Yes' : 'Late'}</Tag>
              </td>
            ))}
          </tr>
          {options.some((option) => option.plannerRationale) && (
            <tr>
              <th scope="row">Why the AI suggests it</th>
              {options.map((option) => (
                <td key={option.optionId} className="prose-cell">{option.plannerRationale ?? 'No reason given.'}</td>
              ))}
            </tr>
          )}
          <tr>
            <th scope="row">Safety check</th>
            {options.map((option) => (
              <td key={option.optionId} className="verifier-cell">
                <Tag tone={option.verifierPassed ? 'done' : 'critical'}>{option.verifierPassed ? 'Passed' : 'Rejected'}</Tag>
                {option.verifierNotes[0] && <small>{option.verifierNotes[0]}</small>}
              </td>
            ))}
          </tr>
          {approval && (
            <tr>
              <th scope="row">What happens</th>
              {options.map((option) => (
                <td key={option.optionId} className="prose-cell">
                  <ul className="will-do">{executionSummary(option, shipment).map((line) => <li key={line}>{line}</li>)}</ul>
                  <button
                    type="button"
                    className="btn btn-commit btn-block"
                    disabled={!approval.canAct || !option.verifierPassed || approval.pending !== null}
                    onClick={() => approval.onApprove(option.optionId)}
                  >
                    {approval.pending === 'approve' ? 'Working…' : `Approve option ${optionLetter(option.optionId)}`}
                  </button>
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
      {multiple && <p className="legend"><span className="legend-dot" aria-hidden="true" /> Best in the row</p>}
    </div>
  );
}

/** Describes the Saga's actions for this option in operational terms before the dispatcher commits. */
function executionSummary(option: MitigationOption, shipment: ShipmentRecord): string[] {
  const lines: string[] = [];
  if (option.strategyType === 'BAY_SHIFT_RESEQUENCE' && option.plannedStopAppointments?.length) {
    for (const appointment of option.plannedStopAppointments) {
      lines.push(`Reserve ${appointment.bayId} at ${appointment.hubId} for ${formatTime(appointment.arrivalIso)}`);
    }
  } else if (option.strategyType === 'COLD_STORAGE_CROSS_DOCK') {
    lines.push(`Reserve reefer ${option.assignedBayId} at ${option.targetHubId} for ${formatTime(option.crossDockArrivalIso)} to re-chill for ${formatDuration(option.reChillDurationMins)}`);
    lines.push(`Reserve a destination bay for ${formatTime(option.proposedEtaIso)}`);
  } else {
    lines.push(`Reserve ${option.assignedBayId} at ${option.targetHubId} for ${formatTime(option.proposedEtaIso)}`);
  }
  if (option.strategyType === 'FLEET_RELAY' && option.relayVehicleId) {
    lines.push(`Assign relay vehicle ${option.relayVehicleId} for a handover at ${formatTime(option.relayHandoverEtaIso)}`);
  }
  const recipients = shipment.stakeholderEmails?.length ?? 0;
  lines.push(`Email ${recipients} ${recipients === 1 ? 'contact' : 'contacts'}, who can reply to change the plan`);
  if (shipment.driverEmail) lines.push('Send the driver new directions');
  return lines;
}
