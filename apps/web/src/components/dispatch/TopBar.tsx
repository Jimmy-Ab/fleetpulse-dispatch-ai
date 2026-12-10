import type { MonitoringStatusDto, SessionUser } from '@fleetpulse/shared';
import type { StreamStatus } from '../../hooks/useShipmentStream';
import { formatClock } from '../../lib/format';

const FEED_COPY: Record<StreamStatus, string> = {
  idle: 'No shipment open',
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
  offline: 'Offline',
};

const ROLE_COPY: Record<SessionUser['role'], string> = { DISPATCHER: 'Dispatcher', VIEWER: 'Viewer', SERVICE: 'Service' };

export function BrandMark(): JSX.Element {
  return (
    <svg className="brand-mark" viewBox="0 0 40 40" aria-hidden="true">
      <rect x="1" y="1" width="38" height="38" rx="11" />
      <path d="M9 27c5 0 6-14 11-14s6 9 11 9" />
      <circle cx="9" cy="27" r="2.6" />
      <circle cx="31" cy="22" r="2.6" />
    </svg>
  );
}

interface TopBarProps {
  user: SessionUser;
  onSignOut: () => void;
  streamStatus: StreamStatus;
  onRefresh: () => void;
  refreshing: boolean;
  monitoring: MonitoringStatusDto | null;
  onScan: () => void;
  scanning: boolean;
  canAct: boolean;
}

export function TopBar({ user, onSignOut, streamStatus, onRefresh, refreshing, monitoring, onScan, scanning, canAct }: TopBarProps): JSX.Element {
  return (
    <header className="topbar">
      <a className="brand" href="#/">
        <BrandMark />
        <div>
          <h1>FleetPulse</h1>
          <p>Cold-chain dispatch</p>
        </div>
      </a>
      <div className="topbar-tools">
        {monitoring && (
          <span className="monitor" role="status">
            <span>
              {monitoring.autopilotEnabled ? `Autopilot fixes delays under ${monitoring.autopilotMaxDelayMins} min` : 'Autopilot off'}
            </span>
            <span>
              {monitoring.intervalMinutes > 0 ? `Checks every ${monitoring.intervalMinutes} min` : 'Automatic checks off'}
              {monitoring.lastScan && `, last at ${formatClock(monitoring.lastScan.finishedAtIso)}`}
            </span>
            <button type="button" className="btn btn-ghost" onClick={onScan} disabled={scanning || !canAct}>
              {scanning ? 'Checking…' : 'Check all now'}
            </button>
          </span>
        )}
        <span className={`feed feed-${streamStatus}`} role="status">
          <i aria-hidden="true" />
          {FEED_COPY[streamStatus]}
        </span>
        <button type="button" className="btn btn-ghost" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
        <span className="user-chip">
          <span>{user.displayName}<small>{ROLE_COPY[user.role]}</small></span>
          <button type="button" className="btn btn-ghost" onClick={onSignOut}>Sign out</button>
        </span>
      </div>
    </header>
  );
}
