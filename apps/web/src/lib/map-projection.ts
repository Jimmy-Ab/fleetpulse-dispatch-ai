import type { GeoPoint } from '@fleetpulse/shared';

/** Equirectangular projection fitted to the points; accurate enough at corridor scale (a few hundred km). */
export function projectPoints(points: GeoPoint[], width: number, height: number, pad: number) {
  const lats = points.map((point) => point.lat);
  const lngs = points.map((point) => point.lng);
  const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const kx = Math.cos((midLat * Math.PI) / 180);
  const minX = Math.min(...lngs) * kx;
  const maxX = Math.max(...lngs) * kx;
  const minY = Math.min(...lats);
  const maxY = Math.max(...lats);
  const span = Math.max(maxX - minX, maxY - minY, 0.01);
  const scale = Math.min((width - pad * 2) / Math.max(maxX - minX, span * 0.2), (height - pad * 2) / Math.max(maxY - minY, span * 0.2));
  const offsetX = (width - (maxX - minX) * scale) / 2;
  const offsetY = (height - (maxY - minY) * scale) / 2;
  return {
    toXY: (point: GeoPoint): [number, number] => [offsetX + (point.lng * kx - minX) * scale, height - offsetY - (point.lat - minY) * scale],
    /** Kilometres per SVG unit: one degree of latitude is about 111 km. */
    kmPerUnit: 111.32 / scale,
  };
}
