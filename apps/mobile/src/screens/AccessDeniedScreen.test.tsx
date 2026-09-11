import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Session } from '@allclear/zabbix-client';
import type * as Model from '@/model';
import { useStore } from '@/store';
import AccessDeniedScreen from './AccessDeniedScreen';

// model.initials is a contract function that is still a stub; give it a working body.
vi.mock('@/model', async (importOriginal) => {
  const actual = await importOriginal<typeof Model>();
  return {
    ...actual,
    initials: (name: string) =>
      name
        .split(/\s+/)
        .map((w) => w[0] ?? '')
        .join('')
        .slice(0, 2)
        .toUpperCase(),
  };
});

const session: Session = {
  server: 'https://zabbix.example.com',
  sessionid: 'session-id',
  userid: '7',
  username: 'ben',
  name: 'Ben',
  surname: 'Ortiz',
  displayName: 'Ben Ortiz',
  roleid: '1',
  type: 1,
  apiVersion: '7.0.3',
};

const initial = useStore.getInitialState();

describe('AccessDeniedScreen', () => {
  beforeEach(() => {
    useStore.setState({ ...initial, auth: 'denied', session, accessRequested: false }, true);
  });
  afterEach(cleanup);

  it('shows the account card with username, auth type and role, and the host in the footer', () => {
    render(<AccessDeniedScreen />);
    expect(screen.getByText('Ben Ortiz')).toBeTruthy();
    expect(screen.getByText('ben · Zabbix · User')).toBeTruthy();
    expect(screen.getByText('Signed in via Zabbix · zabbix.example.com')).toBeTruthy();
    expect(screen.getByRole('heading').textContent).toBe(
      'Signed in, but this account can’t see any hosts',
    );
  });

  it('calls requestAccess and shows the request-sent label once accessRequested is set', () => {
    const requestAccess = vi.fn(async () => {});
    useStore.setState({ requestAccess });
    render(<AccessDeniedScreen />);

    const button = screen.getByRole('button', { name: 'Request access' });
    fireEvent.click(button);
    expect(requestAccess).toHaveBeenCalledTimes(1);

    act(() => {
      useStore.setState({ accessRequested: true });
    });
    expect(screen.getByRole('button', { name: 'Request sent to Zabbix admins' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Request access' })).toBeNull();
  });

  it('switches account from the ghost button', () => {
    const switchAccount = vi.fn();
    useStore.setState({ switchAccount });
    render(<AccessDeniedScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));
    expect(switchAccount).toHaveBeenCalledTimes(1);
  });

  it('labels admin roles from session.type', () => {
    useStore.setState({ session: { ...session, type: 3 } });
    render(<AccessDeniedScreen />);
    expect(screen.getByText('ben · Zabbix · Zabbix Super Admin')).toBeTruthy();
  });
});
