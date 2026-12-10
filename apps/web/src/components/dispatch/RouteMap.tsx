import type { CorridorRiskReport, GeoPoint, MitigationOption, ShipmentRecord } from '@fleetpulse/shared';
import { optionLetter } from '../../lib/format';
import { projectPoints } from '../../lib/map-projection';

interface RouteMapProps {
  shipment: ShipmentRecord;
  riskReport?: CorridorRiskReport;
}

const WIDTH = 640;
const HEIGHT = 300;
const PAD = 36;

function delayTone(delay: number | undefined): string {
  if (delay === undefined) return 'neutral';
  return delay >= 15 ? 'high' : delay > 0 ? 'watch' : 'safe';
}

/** A leg is as slow as its worse end. */
function segmentDelay(delays: number[] | undefined, index: number): number | undefined {
  if (!delays || delays[index] === undefined || delays[index + 1] === undefined) return undefined;
  return Math.max(delays[index], delays[index + 1]);
}

function niceKm(km: number): number {
  const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500];
  return steps.find((step) => step >= km) ?? 1000;
}

interface OptionPin { key: string; letter: string; kind: 'cross-dock' | 'relay'; point: GeoPoint; title: string }

function optionPins(options: MitigationOption[]): OptionPin[] {
  const pins: OptionPin[] = [];
  for (const option of options) {
    const letter = optionLetter(option.optionId);
    if (option.crossDockLocation) pins.push({ key: `${option.optionId}-x`, letter, kind: 'cross-dock', point: option.crossDockLocation, title: `Option ${letter}: cold-storage stop at ${option.targetHubId}` });
    if (option.rendezvousPoint) pins.push({ key: `${option.optionId}-r`, letter, kind: 'relay', point: option.rendezvousPoint, title: `Option ${letter}: meet relay truck ${option.relayVehicleId ?? ''}`.trim() });
  }
  return pins;
}

/** Corridor, truck, stops and the meeting or cold-storage points of each option, drawn from stored coordinates. */
export function RouteMap({ shipment, riskReport }: RouteMapProps): JSX.Element | null {
  const waypoints = shipment.waypoints;
  if (waypoints.length < 2) return null;
  const stops = shipment.stops.slice().sort((a, b) => a.sequence - b.sequence);
  const pins = optionPins(shipment.mitigationOptions);
  const truck = shipment.currentLocation;
  const { toXY, kmPerUnit } = projectPoints([...waypoints, ...stops.map((stop) => stop.location), ...pins.map((pin) => pin.point), ...(truck ? [truck] : [])], WIDTH, HEIGHT, PAD);
  const delays = riskReport?.waypointSamples.map((sample) => sample.segmentDelayMins);
  const barKm = niceKm(kmPerUnit * 90);
  const barUnits = barKm / kmPerUnit;
  const totalDelay = riskReport?.projectedTotalDelayMins;
  const summary = `Route map: ${waypoints[0].label} to ${waypoints.at(-1)!.label}, ${stops.length} stops${truck ? ', truck position shown' : ''}${pins.length ? `, ${pins.length} recovery points` : ''}${totalDelay !== undefined ? `, ${totalDelay} minutes of expected weather delay` : ''}.`;

  return (
    <figure className="route-map">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={summary}>
        <g className="route-line">
          {waypoints.slice(1).map((point, index) => {
            const [x1, y1] = toXY(waypoints[index]);
            const [x2, y2] = toXY(point);
            return <line key={point.label + index} className={`tone-${delayTone(segmentDelay(delays, index))}`} x1={x1} y1={y1} x2={x2} y2={y2} />;
          })}
        </g>
        {waypoints.map((point, index) => {
          const [x, y] = toXY(point);
          const end = index === 0 || index === waypoints.length - 1;
          return (
            <g key={`wp-${point.label}-${index}`} className={end ? 'map-end' : 'map-waypoint'}>
              <circle cx={x} cy={y} r={end ? 5 : 3} />
              {end && <text x={x > WIDTH / 2 ? x - 14 : x + 14} y={y + 4} textAnchor={x > WIDTH / 2 ? 'end' : 'start'}>{point.label}</text>}
            </g>
          );
        })}
        {stops.map((stop) => {
          const [x, y] = toXY(stop.location);
          return (
            <g key={stop.stopId} className={`map-stop stop-${stop.status.toLowerCase()}`}>
              <title>{`Stop ${stop.sequence}: ${stop.hubName}`}</title>
              <rect x={x - 9} y={y - 9} width={18} height={18} rx={5} />
              <text x={x} y={y + 4} textAnchor="middle">{stop.sequence}</text>
            </g>
          );
        })}
        {pins.map((pin) => {
          const [x, y] = toXY(pin.point);
          return (
            <g key={pin.key} className={`map-pin pin-${pin.kind}`}>
              <title>{pin.title}</title>
              <path d={`M${x} ${y} l-9 -14 a10 10 0 1 1 18 0 z`} />
              <text x={x} y={y - 15} textAnchor="middle">{pin.letter}</text>
            </g>
          );
        })}
        {truck && (() => {
          const [x, y] = toXY(truck);
          return (
            <g className="map-truck">
              <title>{`Truck ${shipment.vehicleId}`}</title>
              <circle cx={x} cy={y} r={11} />
              <path d={`M${x - 5} ${y + 3} h7 v-6 h-7 z M${x + 2} ${y - 1} h3 l2 2 v2 h-5 z`} />
            </g>
          );
        })()}
        <g className="map-scale" transform={`translate(${PAD} ${HEIGHT - 14})`}>
          <line x1={0} y1={0} x2={barUnits} y2={0} />
          <text x={barUnits + 6} y={4}>{barKm} km</text>
        </g>
      </svg>
      <figcaption className="map-legend">
        <span><i className="key-line tone-safe" />No delay</span>
        <span><i className="key-line tone-watch" />Some delay</span>
        <span><i className="key-line tone-high" />15+ min delay</span>
        {truck && <span><i className="key-truck" />Truck</span>}
        <span><i className="key-stop" />Stop</span>
        {pins.some((pin) => pin.kind === 'cross-dock') && <span><i className="key-pin pin-cross-dock" />Cold-storage stop</span>}
        {pins.some((pin) => pin.kind === 'relay') && <span><i className="key-pin pin-relay" />Relay meeting point</span>}
      </figcaption>
    </figure>
  );
}
