/**
 * The foreground poller, driven with fake timers and a visibility source the
 * test flips by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIN_POLL_SECONDS, TICK_MS, createPoller } from '@/data/poll';
import type { PollTargets } from '@/data/poll';
import type { VisibilitySource } from '@/platform/visibility';

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function fakeVisibility(): VisibilitySource & { set(visible: boolean): void } {
  let visible = true;
  const subscribers: Array<(v: boolean) => void> = [];
  return {
    isVisible: () => visible,
    subscribe(cb) {
      subscribers.push(cb);
      return () => {
        const i = subscribers.indexOf(cb);
        if (i >= 0) subscribers.splice(i, 1);
      };
    },
    set(next) {
      visible = next;
      for (const cb of [...subscribers]) cb(next);
    },
  };
}

const POLL_MS = MIN_POLL_SECONDS * 1000;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createPoller', () => {
  it('polls on the configured interval and ticks the clock', async () => {
    const ticks: number[] = [];
    let problems = 0;
    let hosts = 0;
    const targets: PollTargets = {
      pollProblems: async () => {
        problems++;
      },
      pollHosts: async () => {
        hosts++;
      },
      tick: (now) => ticks.push(now),
      intervals: () => ({ pollSeconds: MIN_POLL_SECONDS, hostsPollSeconds: 60 }),
    };
    const poller = createPoller(targets, fakeVisibility());
    poller.start();
    expect(poller.running).toBe(true);
    expect(poller.armed).toBe(true);
    expect(ticks).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(problems).toBe(1);
    expect(hosts).toBe(0);

    await vi.advanceTimersByTimeAsync(60_000 - POLL_MS);
    expect(hosts).toBe(1);
    expect(ticks.length).toBeGreaterThan(1 + 60_000 / TICK_MS - 1);

    poller.stop();
    const settled = problems;
    await vi.advanceTimersByTimeAsync(POLL_MS * 4);
    expect(problems).toBe(settled);
    expect(poller.armed).toBe(false);
  });

  it('skips a tick that lands while a poll is in flight and re-arms when it settles', async () => {
    const pending: Deferred[] = [];
    const targets: PollTargets = {
      pollProblems: () => {
        const d = deferred();
        pending.push(d);
        return d.promise;
      },
      pollHosts: async () => undefined,
      tick: () => undefined,
      intervals: () => ({ pollSeconds: MIN_POLL_SECONDS, hostsPollSeconds: 3600 }),
    };
    const visibility = fakeVisibility();
    const poller = createPoller(targets, visibility);
    poller.start();

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(pending).toHaveLength(1);

    // Backgrounded and foregrounded again while the request is still on the
    // wire: re-arming must not start a second one.
    visibility.set(false);
    visibility.set(true);
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(pending).toHaveLength(1);

    // Once it settles the poller schedules the next one itself.
    pending[0]!.resolve();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(pending).toHaveLength(2);

    poller.stop();
    pending[1]!.resolve();
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    expect(pending).toHaveLength(2);
  });

  it('does not overlap host polls either, and a rejected poll still re-arms', async () => {
    const pending: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];
    const targets: PollTargets = {
      pollProblems: async () => undefined,
      pollHosts: () =>
        new Promise<void>((resolve, reject) => {
          pending.push({ resolve, reject });
        }),
      tick: () => undefined,
      intervals: () => ({ pollSeconds: 3600, hostsPollSeconds: MIN_POLL_SECONDS }),
    };
    const visibility = fakeVisibility();
    const poller = createPoller(targets, visibility);
    poller.start();

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(pending).toHaveLength(1);
    visibility.set(false);
    visibility.set(true);
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(pending).toHaveLength(1);

    pending[0]!.reject(new Error('offline'));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(pending).toHaveLength(2);

    poller.stop();
    pending[1]!.resolve();
  });
});
