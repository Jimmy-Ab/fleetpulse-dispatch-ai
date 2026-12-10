import { registeredScenarios, evaluateScenario } from './scenario-definitions';
import type { EvalScenarioResult } from './scenario.types';

export const BENCHMARK_SCENARIO_IDS = registeredScenarios.map((scenario) => scenario.scenarioId);

async function main(): Promise<void> {
  const isDryRun = process.argv.includes('--dry-run');
  if (registeredScenarios.length !== 12 || new Set(BENCHMARK_SCENARIO_IDS).size !== 12) {
    console.error('Evaluation registry must contain 12 unique scenarios.');
    process.exitCode = 1;
    return;
  }
  console.log('[FleetPulse Eval Harness] Registered ' + registeredScenarios.length + '/12 scenarios (dryRun=' + isDryRun + ')');
  if (isDryRun) {
    for (const scenario of registeredScenarios) console.log(scenario.scenarioId + ' — ' + scenario.title);
    return;
  }
  const results: EvalScenarioResult[] = await Promise.all(registeredScenarios.map((scenario) => evaluateScenario(scenario)));
  for (const result of results) {
    console.log((result.passed ? 'PASS ' : 'FAIL ') + result.scenarioId + ' [' + result.actualTerminalState + ']');
    for (const note of result.notes) console.log('  ' + note);
  }
  const passed = results.filter((result) => result.passed).length;
  console.log('[FleetPulse Eval Harness] ' + passed + '/' + results.length + ' passed');
  if (process.argv.includes('--json')) console.log(JSON.stringify({ total: results.length, passed, failed: results.length - passed, results }, null, 2));
  if (passed !== results.length) process.exitCode = 1;
}

void main().catch((error: unknown) => {
  console.error('Evaluation harness failed:', error instanceof Error ? error.message : 'unknown error');
  process.exitCode = 1;
});
