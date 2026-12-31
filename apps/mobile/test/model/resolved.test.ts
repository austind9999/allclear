import { describe, expect, it } from 'vitest';
import type { TimelineEvent } from '@allclear/zabbix-client';
import { resolvedEventFrom } from '@/model/resolved';

const problem = (over: Partial<TimelineEvent> = {}): TimelineEvent => ({
  eventid: '100',
  clock: 1_800_000_000,
  kind: 'problem',
  severity: 4,
  name: 'KXYZ transmitter off air',
  hosts: [{ hostid: '1', host: 'kxyz-tx', name: 'KXYZ TX' }],
  acknowledges: [],
  triggerid: '2001',
  problemEventid: null,
  ...over,
});

const recovery = (over: Partial<TimelineEvent> = {}): TimelineEvent => ({
  ...problem(),
  eventid: '101',
  kind: 'recovery',
  clock: 1_800_003_600,
  problemEventid: '100',
  acknowledges: [],
  ...over,
});

describe('resolvedEventFrom', () => {
  it('pairs a problem with the recovery that names it', () => {
    const view = resolvedEventFrom([problem(), recovery()], '100');
    expect(view).not.toBeNull();
    expect(view?.name).toBe('KXYZ transmitter off air');
    expect(view?.severity).toBe(4);
    expect(view?.startedAt).toBe(1_800_000_000);
    expect(view?.resolvedAt).toBe(1_800_003_600);
  });

  it('reports resolvedAt as null when only the problem is held', () => {
    // We know it is no longer open; we do not know when it ended. The screen
    // says "Not known" rather than inventing a time.
    const view = resolvedEventFrom([problem()], '100');
    expect(view?.resolvedAt).toBeNull();
  });

  it('returns null when the problem event is absent', () => {
    expect(resolvedEventFrom([recovery()], '100')).toBeNull();
    expect(resolvedEventFrom([], '100')).toBeNull();
  });

  it('anchors on the problem row, never a recovery with the same id', () => {
    // A deep link always names the problem eventid. A recovery row carries its
    // own id, so matching on id alone could anchor the view on the wrong row.
    const view = resolvedEventFrom([recovery({ eventid: '100', problemEventid: '99' })], '100');
    expect(view).toBeNull();
  });

  it('carries the acknowledgement records from the problem row', () => {
    const ack = {
      id: 'a1',
      userid: '7',
      username: 'ada',
      displayName: 'Ada Dawson',
      clock: 1_800_001_000,
      message: 'Engineer dispatched',
      action: 4,
      oldSeverity: null,
      newSeverity: null,
      suppressUntil: null,
    } as unknown as TimelineEvent['acknowledges'][number];
    const view = resolvedEventFrom([problem({ acknowledges: [ack] }), recovery()], '100');
    expect(view?.acknowledges).toHaveLength(1);
    expect(view?.acknowledges[0]?.message).toBe('Engineer dispatched');
  });
});

describe('resolvedEventFrom - triggerid', () => {
  it('carries the triggerid off the problem row, so the link needs no second lookup', () => {
    const view = resolvedEventFrom([problem({ triggerid: '2001' })], '100');
    expect(view?.triggerid).toBe('2001');
  });

  it('passes a missing triggerid through as null rather than inventing one', () => {
    const view = resolvedEventFrom([problem({ triggerid: null })], '100');
    expect(view?.triggerid).toBeNull();
  });
});
