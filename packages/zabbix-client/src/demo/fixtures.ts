/**
 * Typed access to the invented sample fixtures in ../../fixtures.
 * See fixtures/README.md for the schema; all clocks there are offsets from "now".
 */
import hostsJson from '../../fixtures/sample-hosts.json';
import problemsJson from '../../fixtures/sample-problems.json';
import usersJson from '../../fixtures/sample-users.json';
import type { ZbxHost, ZbxTag, ZbxUser } from '../types';

export type DemoScenario = 'all-clear' | 'degraded' | 'major';

export const DEMO_SCENARIOS: readonly DemoScenario[] = ['all-clear', 'degraded', 'major'];

export interface FixtureAcknowledge {
  userid: string;
  /** seconds before now */
  clockOffset: number;
  message: string;
  action: string;
  old_severity?: string;
  new_severity?: string;
  /** seconds after now (suppress actions) */
  suppressUntilOffset?: number;
}

export interface FixtureSuppression {
  /** '0' for a manual suppression */
  maintenanceid: string;
  /** seconds after now; 0 = indefinitely */
  untilOffset: number;
  userid?: string;
}

export interface FixtureTrigger {
  description: string;
  manual_close: string;
  url: string;
}

/**
 * Ties a problem to the item it is about, so the demo's Latest data agrees
 * with the trigger: the item reaches `value` when the problem starts and ramps
 * up to it over the `rampSeconds` before that.
 */
export interface FixtureSynth {
  /** item key on the host's synthesised kind (see src/demo/synth.ts) */
  key: string;
  value: number;
  /** 0 = step straight to `value` */
  rampSeconds: number;
}

export interface FixtureProblem {
  eventid: string;
  /** triggerid */
  objectid: string;
  /** technical host name from sample-hosts.json */
  host: string;
  name: string;
  severity: string;
  clockOffset: number;
  opdata: string;
  tags: ZbxTag[];
  acknowledged: string;
  acknowledges: FixtureAcknowledge[];
  suppression_data: FixtureSuppression[];
  trigger: FixtureTrigger;
  /** optional item-level evidence for this problem */
  synth?: FixtureSynth;
  scenarios: string[];
}

export interface FixtureMaintenance {
  maintenanceid: string;
  host: string;
  name: string;
  /** seconds before now */
  sinceOffset: number;
  /** seconds after now */
  tillOffset: number;
  scenarios: string[];
}

export interface FixtureResolved {
  eventid: string;
  r_eventid: string;
  objectid: string;
  host: string;
  name: string;
  severity: string;
  /** problem start, seconds before now */
  clockOffset: number;
  /** recovery, seconds before now */
  recoveryOffset: number;
  scenarios: string[];
}

export interface ProblemsFixture {
  problems: FixtureProblem[];
  maintenances: FixtureMaintenance[];
  resolved: FixtureResolved[];
}

export interface HostsFixture {
  hosts: ZbxHost[];
}

export interface UsersFixture {
  users: ZbxUser[];
}

export const hostsFixture: HostsFixture = { hosts: hostsJson.hosts };
export const usersFixture: UsersFixture = { users: usersJson.users };
export const problemsFixture: ProblemsFixture = {
  problems: problemsJson.problems,
  maintenances: problemsJson.maintenances,
  resolved: problemsJson.resolved,
};

export function inScenario(scenarios: string[], scenario: DemoScenario): boolean {
  return scenarios.includes(scenario);
}
