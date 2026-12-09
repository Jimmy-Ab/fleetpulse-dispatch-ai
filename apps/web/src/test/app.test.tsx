import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import App from '../App';

describe('FleetPulse Dispatcher Console Foundation', () => {
  it('renders the primary architectural layout regions', () => {
    render(<App />);
    expect(screen.getByText('FleetPulse Dispatch AI')).toBeInTheDocument();
    expect(screen.getByLabelText('Operational KPI Strip')).toBeInTheDocument();
    expect(screen.getByLabelText('Fleet and Thermal Corridor Board')).toBeInTheDocument();
    expect(screen.getByLabelText('Agent Reasoning and Mitigation Workbench')).toBeInTheDocument();
  });
});
