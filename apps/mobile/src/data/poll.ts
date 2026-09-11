/**
 * Foreground polling. Problems (+ today's events) every `pollSeconds`, hosts
 * every `hostsPollSeconds`, a 30 s "now" tick so relative ages re-render.
 *
 * Timers only run while the app is visible: the page Visibility API and
 * Capacitor's appStateChange (see platform/visibility.ts) pause them in the
 * background and re-arm them on resume - anything overdue then fires at once,
 * which is the "refresh on resume" behaviour. Polls never overlap: the next one
 * is scheduled only after the previous has settled, and a tick that lands while
 * a request is still on the wire is skipped rather than doubled up.
 */
import type { VisibilitySource } from '@/platform/visibility';

export interface PollTargets {
  /** problems + events */
  pollProblems(): Promise<void>;
  pollHosts(): Promise<void>;
  /** update state.now (unix seconds) */
  tick(now: number): void;
  /** read live so a preference change applies at the next schedule */
  intervals(): { pollSeconds: number; hostsPollSeconds: number };
}

export interface PollController {
  start(): void;
  stop(): void;
  readonly running: boolean;
  /** true while timers are armed (running and visible) */
  readonly armed: boolean;
}

export const TICK_MS = 30_000;
/** Floor so a corrupt preference can never hammer the server. */
export const MIN_POLL_SECONDS = 5;

type Timer = ReturnType<typeof setTimeout>;

export function createPoller(
  targets: PollTargets,
  visibility: VisibilitySource,
  nowMs: () => number = () => Date.now(),
): PollController {
  let running = false;
  let armed = false;
  let unsubscribe: (() => void) | null = null;
  let problemsTimer: Timer | null = null;
  let hostsTimer: Timer | null = null;
  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let lastProblems = 0;
  let lastHosts = 0;
  // A request is still on the wire. Re-arming (a visibility flip, a preference
  // change) must not start a second one: the tick is skipped and the in-flight
  // call re-schedules from its own `.finally`.
  let inFlightProblems = false;
  let inFlightHosts = false;

  const seconds = (n: number): number =>
    Math.max(MIN_POLL_SECONDS, Number.isFinite(n) ? n : MIN_POLL_SECONDS);

  const clearTimers = (): void => {
    if (problemsTimer !== null) clearTimeout(problemsTimer);
    if (hostsTimer !== null) clearTimeout(hostsTimer);
    if (tickTimer !== null) clearInterval(tickTimer);
    problemsTimer = hostsTimer = null;
    tickTimer = null;
  };

  const scheduleProblems = (): void => {
    if (problemsTimer !== null) clearTimeout(problemsTimer);
    const due = lastProblems + seconds(targets.intervals().pollSeconds) * 1000;
    problemsTimer = setTimeout(
      () => {
        problemsTimer = null;
        // Still waiting on the previous request: its `.finally` owns the next tick.
        if (inFlightProblems) return;
        inFlightProblems = true;
        lastProblems = nowMs();
        void targets
          .pollProblems()
          .catch(() => undefined)
          .finally(() => {
            inFlightProblems = false;
            if (armed) scheduleProblems();
          });
      },
      Math.max(0, due - nowMs()),
    );
  };

  const scheduleHosts = (): void => {
    if (hostsTimer !== null) clearTimeout(hostsTimer);
    const due = lastHosts + seconds(targets.intervals().hostsPollSeconds) * 1000;
    hostsTimer = setTimeout(
      () => {
        hostsTimer = null;
        if (inFlightHosts) return;
        inFlightHosts = true;
        lastHosts = nowMs();
        void targets
          .pollHosts()
          .catch(() => undefined)
          .finally(() => {
            inFlightHosts = false;
            if (armed) scheduleHosts();
          });
      },
      Math.max(0, due - nowMs()),
    );
  };

  const arm = (): void => {
    if (armed) return;
    armed = true;
    targets.tick(Math.floor(nowMs() / 1000));
    scheduleProblems();
    scheduleHosts();
    tickTimer = setInterval(() => targets.tick(Math.floor(nowMs() / 1000)), TICK_MS);
  };

  const disarm = (): void => {
    armed = false;
    clearTimers();
  };

  return {
    get running() {
      return running;
    },
    get armed() {
      return armed;
    },
    start() {
      if (running) return;
      running = true;
      // The caller has just loaded everything: count the first interval from now.
      lastProblems = lastHosts = nowMs();
      unsubscribe = visibility.subscribe((visible) => {
        if (!running) return;
        if (visible) arm();
        else disarm();
      });
      if (visibility.isVisible()) arm();
    },
    stop() {
      running = false;
      disarm();
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}
