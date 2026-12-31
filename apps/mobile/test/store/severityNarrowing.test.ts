/**
 * The severity narrowing set by tapping a count on the Status screen.
 *
 * The whole point of these is that it is TRANSIENT. A severity filter you
 * forget you set hides problems, which in a monitoring app is the worst thing
 * a filter can do - so anything that counts as "going somewhere else" has to
 * drop it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createAppStore } from '@/store/createStore';
import type { AppStoreApi } from '@/store/createStore';
import { fakeClient } from './fakeClient';
import { testDeps } from './testDeps';

let store: AppStoreApi | null = null;

afterEach(() => {
  store = null;
});

const fresh = (): AppStoreApi => createAppStore(testDeps(fakeClient()));

describe('showSeverity', () => {
  it('moves to the Problems tab and narrows it', () => {
    store = fresh();

    store.getState().showSeverity('high');

    expect(store.getState().tab).toBe('problems');
    expect(store.getState().ui.severity).toBe('high');
  });

  it('starts at the top, not inside whatever was open before', () => {
    store = fresh();
    store.getState().push({ type: 'problem', id: '900' });

    store.getState().showSeverity('high');

    expect(store.getState().stack).toEqual([]);
  });

  it('clears a search, which would otherwise hide the problems it just showed', () => {
    store = fresh();
    store.getState().setQuery('kxyz');

    store.getState().showSeverity('warning');

    expect(store.getState().ui.query).toBe('');
  });

  it('leaves the Active/Acked choice alone, since a severity narrows rather than replaces it', () => {
    store = fresh();
    store.getState().setFilter('acked');

    store.getState().showSeverity('average');

    expect(store.getState().ui.filter).toBe('acked');
  });

  it('replaces an earlier narrowing rather than stacking', () => {
    store = fresh();
    store.getState().showSeverity('high');

    store.getState().showSeverity('info');

    expect(store.getState().ui.severity).toBe('info');
  });
});

describe('the narrowing is transient', () => {
  it('clearSeverity drops it and stays where it is', () => {
    store = fresh();
    store.getState().showSeverity('high');

    store.getState().clearSeverity();

    expect(store.getState().ui.severity).toBeNull();
    expect(store.getState().tab).toBe('problems');
  });

  it('switching tabs drops it', () => {
    store = fresh();
    store.getState().showSeverity('high');

    store.getState().setTab('hosts');

    expect(store.getState().ui.severity).toBeNull();
  });

  it('coming back to Problems from another tab does not resurrect it', () => {
    store = fresh();
    store.getState().showSeverity('high');
    store.getState().setTab('status');

    store.getState().setTab('problems');

    expect(store.getState().ui.severity).toBeNull();
  });

  it('goToProblems drops it, so another route in is not silently filtered', () => {
    store = fresh();
    store.getState().showSeverity('high');

    store.getState().goToProblems('active');

    expect(store.getState().ui.severity).toBeNull();
  });

  it('is not set on a fresh store', () => {
    store = fresh();

    expect(store.getState().ui.severity).toBeNull();
  });
});
