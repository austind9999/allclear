/**
 * A read-only view of a problem that is no longer open.
 *
 * `problem.get` returns only OPEN problems, so the moment Zabbix resolves one
 * its eventid disappears from `problemsById` and every list derived from it.
 * A "resolved" push notification still deep-links to that eventid, which is
 * why tapping one used to land on "This problem is no longer open."
 *
 * Both sources of resolved events produce `TimelineEvent[]` with recovery rows
 * already linked by `linkRecoveryEvents`, so one builder serves both:
 *   - `state.events`, today's timeline, already in memory (no network); and
 *   - `getEventsByIds`, fetched on demand for anything older.
 */
import type { Acknowledge, Severity, TimelineEvent } from '@allclear/zabbix-client';

export interface ResolvedEventView {
  eventid: string;
  name: string;
  severity: Severity;
  hosts: TimelineEvent['hosts'];
  /** when the problem started */
  startedAt: number;
  /**
   * When it resolved, or null when the recovery event is not among the events
   * given. Null means "we know it is no longer open, not when it ended" - say
   * that rather than inventing a time.
   */
  resolvedAt: number | null;
  acknowledges: Acknowledge[];
  /**
   * The trigger behind the problem row, for the "Open in Zabbix" link.
   *
   * It travels with the view on purpose. Both sources above produce
   * `TimelineEvent[]`, and anything that rebuilt the link by picking a source
   * again would have to repeat the `fromToday ?? fetched` choice - which is
   * exactly how build 35 shipped a fix that only worked for fetched events.
   */
  triggerid: string | null;
}

/**
 * Build the view for `eventid` from a set of timeline events, or null when the
 * problem event itself is not among them.
 *
 * Only a `problem` row can anchor the view: a recovery row carries the
 * recovery's own id, and deep links always name the problem. `linkRecoveryEvents`
 * sets `problemEventid` on the RECOVERY pointing back at the problem, so the
 * resolution time is found by searching for the recovery that names this
 * eventid - not by reading anything off the problem row.
 */
export function resolvedEventFrom(
  events: readonly TimelineEvent[],
  eventid: string,
): ResolvedEventView | null {
  const problem = events.find((e) => e.eventid === eventid && e.kind === 'problem');
  if (!problem) return null;
  const recovery = events.find((e) => e.kind === 'recovery' && e.problemEventid === eventid);
  return {
    eventid,
    name: problem.name,
    severity: problem.severity,
    hosts: problem.hosts,
    startedAt: problem.clock,
    resolvedAt: recovery ? recovery.clock : null,
    triggerid: problem.triggerid,
    // The problem row carries the acknowledgement records; the recovery row
    // has none of its own.
    acknowledges: problem.acknowledges,
  };
}
