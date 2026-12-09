import { ErrorBoundary } from './components/common/ErrorBoundary';
import { CorridorBoardShell } from './components/corridor/CorridorBoardShell';
import { KpiStripShell } from './components/kpi/KpiStripShell';
import { MitigationWorkbenchShell } from './components/workbench/MitigationWorkbenchShell';
import { getWebEnvConfig } from './config/env';

export function App(): JSX.Element {
  const { appTitle } = getWebEnvConfig();

  return (
    <ErrorBoundary>
      <div className="min-h-screen bg-slate-950 text-slate-100">
        <header className="border-b border-slate-800 bg-slate-900/80 px-6 py-4">
          <div className="mx-auto flex max-w-7xl items-center justify-between">
            <div>
              <h1 className="text-lg font-semibold tracking-tight text-slate-100">{appTitle}</h1>
              <p className="text-xs text-slate-400">
                Disruption Recovery &amp; Cold-Chain Logistics Console (V2 Foundation)
              </p>
            </div>
            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
              Architecture Foundation
            </span>
          </div>
        </header>

        <main className="mx-auto flex max-w-7xl flex-col gap-5 px-6 py-6">
          <KpiStripShell />
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <CorridorBoardShell />
            </div>
            <div className="lg:col-span-5">
              <MitigationWorkbenchShell />
            </div>
          </div>
        </main>
      </div>
    </ErrorBoundary>
  );
}

export default App;
