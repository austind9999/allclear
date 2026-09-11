import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { useStore } from '@/store';
import AuthProgressScreen from './AuthProgressScreen';

const initial = useStore.getInitialState();

describe('AuthProgressScreen', () => {
  beforeEach(() => {
    useStore.setState(
      {
        ...initial,
        auth: 'authenticating',
        login: { server: 'https://zabbix.example.com/', username: 'ada', password: 'x' },
      },
      true,
    );
  });
  afterEach(cleanup);

  it('shows the user.login step at 35 %', () => {
    useStore.setState({ authStep: 'login' });
    render(<AuthProgressScreen />);
    expect(screen.getByRole('heading').textContent).toBe('Signing in to Zabbix…');
    expect(screen.getByText('user.login as ada · zabbix.example.com')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('35');
  });

  it('shows the host-group step at 85 %', () => {
    useStore.setState({ auth: 'loading', authStep: 'groups' });
    render(<AuthProgressScreen />);
    expect(screen.getByRole('heading').textContent).toBe('Loading your host groups…');
    expect(
      screen.getByText('Fetching the problems, hosts and host groups your account can see.'),
    ).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('85');
  });

  it('falls back to the auth state when authStep is not set', () => {
    useStore.setState({ auth: 'authenticating', authStep: null });
    render(<AuthProgressScreen />);
    expect(screen.getByRole('heading').textContent).toBe('Signing in to Zabbix…');
    cleanup();
    useStore.setState({ auth: 'loading', authStep: null });
    render(<AuthProgressScreen />);
    expect(screen.getByRole('heading').textContent).toBe('Loading your host groups…');
  });
});
