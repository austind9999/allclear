import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Session } from '@allclear/zabbix-client';
import { useStore } from '@/store';
import LockedScreen from './LockedScreen';

const session: Session = {
  server: 'https://zabbix.example.com',
  sessionid: 'session-id',
  userid: '3',
  username: 'chidi',
  name: 'Chidi',
  surname: 'Okoro',
  displayName: 'Chidi Okoro',
  roleid: '2',
  type: 2,
  apiVersion: '6.0.30',
};

const initial = useStore.getInitialState();

describe('LockedScreen', () => {
  beforeEach(() => {
    useStore.setState({ ...initial, auth: 'locked', session, biometrics: true }, true);
  });
  afterEach(cleanup);

  it('names the account and host and offers biometric unlock', () => {
    const unlock = vi.fn(async () => {});
    useStore.setState({ unlock });
    render(<LockedScreen />);
    expect(screen.getByRole('heading').textContent).toBe('Unlock Allclear');
    expect(screen.getByText('Signed in as chidi · zabbix.example.com')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Unlock with biometrics' }));
    expect(unlock).toHaveBeenCalledTimes(1);
  });

  it('uses a plain Unlock label when biometrics are not available', () => {
    useStore.setState({ biometrics: false });
    render(<LockedScreen />);
    expect(screen.getByRole('button', { name: 'Unlock' })).toBeTruthy();
  });

  it('signs out from the ghost button', () => {
    const signOut = vi.fn(async () => {});
    useStore.setState({ signOut });
    render(<LockedScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalledTimes(1);
  });
});
