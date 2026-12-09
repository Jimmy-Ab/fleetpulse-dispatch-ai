export function CorridorBoardShell(): JSX.Element {
  return (
    <section
      aria-label="Fleet and Thermal Corridor Board"
      className="rounded-lg border border-slate-800 bg-slate-900/60 p-5"
    >
      <div className="flex items-center justify-between border-b border-slate-800 pb-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-200">
          Fleet &amp; Thermal Corridor Board
        </h2>
        <span className="rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-400">
          Phase 4 UI Shell
        </span>
      </div>
      <p className="mt-4 text-sm text-slate-400">
        Corridor telemetry, thermal buffer bars, bay timeline, and Disruption Simulator controls
        will mount in this region.
      </p>
    </section>
  );
}
