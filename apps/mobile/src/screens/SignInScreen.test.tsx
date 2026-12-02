import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useStore } from '@/store';
import SignInScreen, { hostLabel, roleLabel } from './SignInScreen';

const initial = useStore.getInitialState();

/** The stub store's setLoginField is a no-op; give the controlled inputs a real one. */
const workingSetLoginField = (field: 'server' | 'username' | 'password', value: string) =>
  useStore.setState((s) => ({ login: { ...s.login, [field]: value } }));

function fill(server: string, username: string, password: string) {
  fireEvent.change(screen.getByLabelText('Zabbix server'), { target: { value: server } });
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: username } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
}

describe('SignInScreen', () => {
  beforeEach(() => {
    useStore.setState({ ...initial, auth: 'signin', setLoginField: workingSetLoginField }, true);
  });
  afterEach(cleanup);

  it('disables Sign in until server, username and password are all filled', () => {
    render(<SignInScreen />);
    const button = screen.getByRole('button', { name: 'Sign in' });
    expect(button.hasAttribute('disabled')).toBe(true);

    fill('https://zabbix.example.com', 'ada', '');
    expect(button.hasAttribute('disabled')).toBe(true);

    fill('https://zabbix.example.com', '   ', 'secret');
    expect(button.hasAttribute('disabled')).toBe(true);

    fill('https://zabbix.example.com', 'ada', 'secret');
    expect(button.hasAttribute('disabled')).toBe(false);
  });

  // Apple's reviewer is handed a username and a password and nothing else. If
  // the button stayed disabled with the server box empty, the demo account
  // would be unreachable from the form no matter what the store does.
  it('enables Sign in for the demo account with no server at all', () => {
    render(<SignInScreen />);
    const button = screen.getByRole('button', { name: 'Sign in' });

    fill('', 'demo', 'demo');
    expect(button.hasAttribute('disabled')).toBe(false);

    fill('', 'ada', 'demo');
    expect(button.hasAttribute('disabled')).toBe(false);

    // any other account still needs a server
    fill('', 'oncall', 'secret');
    expect(button.hasAttribute('disabled')).toBe(true);

    // and the demo username with a real password is not the demo
    fill('', 'ada', 'secret');
    expect(button.hasAttribute('disabled')).toBe(true);
  });

  it('no longer claims SAML accounts can sign in', () => {
    render(<SignInScreen />);
    const helper = screen.getByText(/Sign in with your Zabbix account/);
    expect(helper.textContent).toContain('internal or LDAP');
    expect(helper.textContent).toContain('API access');
    expect(helper.textContent).toMatch(/only through SAML cannot be used/);
  });

  it('calls signIn once on submit and not while the form is incomplete', () => {
    const signIn = vi.fn(async () => {});
    useStore.setState({ signIn });
    render(<SignInScreen />);

    const form = screen.getByRole('form', { name: 'Sign in form' });
    fireEvent.submit(form);
    expect(signIn).not.toHaveBeenCalled();

    fill('https://zabbix.example.com', 'ada', 'secret');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(signIn).toHaveBeenCalledTimes(1);
  });

  it('shows the store authError under the fields, with how the app is connecting', () => {
    useStore.setState({ authError: 'Login name or password is incorrect.' });
    render(<SignInScreen />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Login name or password is incorrect.');
    // The route to the server decides what a failure means, so it is named too.
    expect(alert.textContent).toMatch(/Connecting|sample data/);
  });

  it('starts the degraded demo from the sample-data button', () => {
    const startDemo = vi.fn(async () => {});
    useStore.setState({ startDemo });
    render(<SignInScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Try it with sample data' }));
    expect(startDemo).toHaveBeenCalledWith('degraded');
  });

  it('keeps autocapitalisation off for server and username and uses url / password types', () => {
    render(<SignInScreen />);
    const server = screen.getByLabelText('Zabbix server');
    const username = screen.getByLabelText('Username');
    const password = screen.getByLabelText('Password');
    expect(server.getAttribute('type')).toBe('url');
    expect(server.getAttribute('autocapitalize')).toBe('none');
    expect(username.getAttribute('autocapitalize')).toBe('none');
    expect(username.getAttribute('autocomplete')).toBe('username');
    expect(password.getAttribute('type')).toBe('password');
    expect(password.getAttribute('autocomplete')).toBe('current-password');
  });
});

describe('hostLabel', () => {
  it('strips the scheme and trailing slashes', () => {
    expect(hostLabel('https://zabbix.example.com/')).toBe('zabbix.example.com');
    expect(hostLabel('http://10.0.0.5:8080/zabbix//')).toBe('10.0.0.5:8080/zabbix');
    expect(hostLabel('  https://zabbix.example.com  ')).toBe('zabbix.example.com');
  });
  it('falls back to a generic label when empty', () => {
    expect(hostLabel('')).toBe('your Zabbix server');
    expect(hostLabel(null)).toBe('your Zabbix server');
    expect(hostLabel(undefined)).toBe('your Zabbix server');
  });
});

describe('roleLabel', () => {
  it('maps the Zabbix user type to a role word', () => {
    expect(roleLabel(1)).toBe('User');
    expect(roleLabel(2)).toBe('Zabbix Admin');
    expect(roleLabel(3)).toBe('Zabbix Super Admin');
    expect(roleLabel(undefined)).toBe('User');
  });
});
