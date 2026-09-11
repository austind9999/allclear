/**
 * App store - zustand.
 *
 * The singleton every screen reads, built over the real platform adapters.
 * The state machine itself lives in createStore.ts so tests can build a store
 * over in-memory storage and a fake Zabbix client.
 */
import { createAppStore } from './createStore';
import { defaultDeps } from './deps';

export const useStore = createAppStore(defaultDeps());

export { createAppStore, initialState } from './createStore';
export type { AppStoreApi } from './createStore';
export type { StoreDeps } from './deps';
export type { AppStore } from './types';
