export function KpiStripShell(): JSX.Element {
  const placeholders = [
    'Active Shipments',
    'At-Risk Cold-Chain Value ($)',
    'Bay Conflicts Prevented',
    'SLA Preservation Rate (%)',
  ];

  return (
    <section
      aria-label="Operational KPI Strip"
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
    >
      {placeholders.map((label) => (
        <div
          key={label}
          className="rounded-lg border border-slate-800 bg-slate-900/70 px-4 py-3"
        >
          <p className="text-xs font-medium uppercase tracking-wider text-slate-400">{label}</p>
          <p className="mt-1 text-xl font-semibold text-slate-200">--</p>
        </div>
      ))}
    </section>
  );
}
