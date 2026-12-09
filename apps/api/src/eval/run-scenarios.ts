import type { EvalScenario } from './scenario.types';

/**
 * 12-Scenario Deterministic Evaluation Harness (Section 3.4).
 * Populated during Phase 4 once Telemetry, Solver, PolicyVerifier, and Saga modules are implemented.
 */
export const BENCHMARK_SCENARIO_IDS: readonly string[] = [
  'SCENARIO_01_FLASH_FLOOD_OCCUPIED_REEFER_VACCINE',
  'SCENARIO_02_ADAMA_MODJO_HEAT_EXCURSION_CROSS_DOCK',
  'SCENARIO_03_BOLE_BAY_CONCURRENCY_COLLISION',
  'SCENARIO_04_MULTI_STOP_RIPPLE_REORDER',
  'SCENARIO_05_HOS_LIMIT_FLEET_RELAY_HANDOVER',
  'SCENARIO_06_SAGA_PARTIAL_FAILURE_CALENDAR_ROLLBACK',
  'SCENARIO_07_SAGA_IDEMPOTENCY_DUPLICATE_RETRY',
  'SCENARIO_08_OPTIMISTIC_LOCK_CONCURRENT_CRON_VS_USER',
  'SCENARIO_09_INBOUND_WEBHOOK_BAY_COMPRESSOR_OUTAGE',
  'SCENARIO_10_MINOR_DELAY_UNDER_30M_AUTO_EXECUTION',
  'SCENARIO_11_LOW_RISK_NO_LLM_TOKEN_SHORTCIRCUIT',
  'SCENARIO_12_INVALID_LLM_PLAN_REJECTED_BY_VERIFIER',
];

const registeredScenarios: EvalScenario[] = [];

function main(): void {
  const isDryRun = process.argv.includes('--dry-run');
  console.log(
    `[FleetPulse Eval Harness] Registered ${registeredScenarios.length}/${BENCHMARK_SCENARIO_IDS.length} scenarios (dryRun=${isDryRun})`,
  );

  if (!isDryRun && registeredScenarios.length < BENCHMARK_SCENARIO_IDS.length) {
    console.error(
      'Evaluation scenarios are not yet implemented. Run with --dry-run during architectural foundation phase.',
    );
    process.exitCode = 1;
  }
}

main();
