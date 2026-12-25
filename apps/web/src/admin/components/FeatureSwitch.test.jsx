import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import FeatureSwitch from './FeatureSwitch.jsx';

let config;
const call = vi.fn();
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ isOperator: true }) }));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => config }));
vi.mock('../adminApi.js', () => ({ useAdminApi: () => call }));

beforeEach(() => {
  call.mockReset();
  config = { features: { schedule: true, badges: false, customBadges: true }, sources: { features: 'live' } };
});

describe('in-page feature saves', () => {
  it('waits for the features document even when another config document is live', () => {
    config.sources = { features: 'snapshot', event: 'live' };
    render(<FeatureSwitch featureKeys={['badges']} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Attendee badges' }));
    expect(screen.getByRole('switch')).toBeDisabled();
    expect(call).not.toHaveBeenCalled();
  });

  it('preserves other flags, blocks overlapping saves, and waits for live confirmation', async () => {
    let resolve;
    call.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const view = render(<FeatureSwitch featureKeys={['badges', 'customBadges']} />);
    const badges = screen.getByRole('switch', { name: 'Attendee badges' });
    const custom = screen.getByRole('switch', { name: 'Custom badges' });
    fireEvent.click(badges);
    fireEvent.click(custom);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith('updateFeatures', {
      features: { changes: { badges: true }, expected: { badges: false } },
    }, { alreadyDone: 'unconfirmed' });
    await act(async () => resolve({ docPath: 'config/features' }));
    expect(badges).not.toBeChecked();
    expect(custom).toBeDisabled();
    config = { ...config, features: { ...config.features, badges: true } };
    view.rerender(<FeatureSwitch featureKeys={['badges', 'customBadges']} />);
    expect(badges).toBeChecked();
    expect(custom).toBeEnabled();
    call.mockResolvedValueOnce({});
    fireEvent.click(custom);
    // Turning a feature off asks first and saves nothing until confirmed.
    expect(call).toHaveBeenCalledTimes(1);
    const confirm = screen.getByRole('button', { name: 'Turn it off' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1][1].features).toEqual({ changes: { customBadges: false }, expected: { customBadges: true } });
    await act(async () => {});
  });

  it('asks before turning a feature off and saves nothing on Go back', async () => {
    call.mockResolvedValue({});
    render(<FeatureSwitch featureKeys={['schedule']} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Public schedule' }));
    expect(screen.getByRole('heading', { name: 'Turn off Public schedule?' })).toBeInTheDocument();
    expect(screen.getByText(/Public schedule turns off for everyone/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(screen.queryByRole('button', { name: 'Turn it off' })).toBeNull();
    expect(call).not.toHaveBeenCalled();
    expect(screen.getByRole('switch', { name: 'Public schedule' })).toBeChecked();
  });

  it('keeps the saved state and allows a retry when the server rejects a change', async () => {
    call.mockRejectedValueOnce(new Error('Could not save the feature setting.'));
    render(<FeatureSwitch featureKeys={['badges']} />);
    fireEvent.click(screen.getByRole('switch'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save the feature setting.');
    expect(screen.getByRole('switch')).not.toBeChecked();
    expect(screen.getByRole('switch')).toBeEnabled();
    expect(screen.queryByText(/setting saved/)).toBeNull();
  });
});
