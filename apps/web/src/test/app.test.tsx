import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { parseSseFrames } from '../services/sse-client';
import { projectPoints } from '../lib/map-projection';

const session = {
  token: 'test-token',
  expiresAtIso: new Date(Date.now() + 60 * 60_000).toISOString(),
  user: { username: 'viewer', displayName: 'Demo Viewer', role: 'VIEWER' as const },
};

describe('FleetPulse Dispatcher Console', () => {
  afterEach(() => sessionStorage.clear());

  it('asks for sign-in before showing any shipment data', () => {
    render(<App />);
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Operational KPI Strip')).not.toBeInTheDocument();
  });

  it('renders the console regions for a signed-in user', () => {
    sessionStorage.setItem('fleetpulse.session', JSON.stringify(session));
    render(<App />);
    expect(screen.getByText('Demo Viewer')).toBeInTheDocument();
    expect(screen.getByLabelText('Operational KPI Strip')).toBeInTheDocument();
    expect(screen.getByLabelText('Fleet and Thermal Corridor Board')).toBeInTheDocument();
    expect(screen.getByLabelText('Agent Reasoning and Mitigation Workbench')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Pick a shipment' })).toBeInTheDocument();
  });

  it('says the password is wrong instead of claiming the session ended', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ statusCode: 401, errorCode: 'HTTP_401', message: 'Username or password is incorrect.' }), { status: 401 }));
    render(<App />);
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'dispatcher' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'typo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Username or password is incorrect.');
    vi.restoreAllMocks();
  });

  it('ignores an expired stored session', () => {
    sessionStorage.setItem('fleetpulse.session', JSON.stringify({ ...session, expiresAtIso: new Date(Date.now() - 1000).toISOString() }));
    render(<App />);
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });
});

describe('SSE frame parser', () => {
  it('returns complete frames and keeps a partial one for the next chunk', () => {
    const { frames, rest } = parseSseFrames('id: 1\nevent: A\ndata: {"a":1}\n\n: keep-alive\n\nevent: B\ndata: {"b"');
    expect(frames).toEqual(['{"a":1}']);
    expect(rest).toBe('event: B\ndata: {"b"');
  });
});

describe('Route map projection', () => {
  it('keeps every point inside the drawing and north at the top', () => {
    const points = [{ lat: 8.98, lng: 38.79 }, { lat: 8.54, lng: 39.27 }, { lat: 8.75, lng: 38.98 }];
    const { toXY, kmPerUnit } = projectPoints(points, 640, 300, 36);
    for (const point of points) {
      const [x, y] = toXY(point);
      expect(x).toBeGreaterThanOrEqual(36 - 0.001);
      expect(x).toBeLessThanOrEqual(604 + 0.001);
      expect(y).toBeGreaterThanOrEqual(36 - 0.001);
      expect(y).toBeLessThanOrEqual(264 + 0.001);
    }
    expect(toXY(points[0])[1]).toBeLessThan(toXY(points[1])[1]);
    expect(kmPerUnit).toBeGreaterThan(0);
  });
});
