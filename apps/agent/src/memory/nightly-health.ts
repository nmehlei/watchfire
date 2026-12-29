import type { Db } from './schema.js';
import { getLastSweptNightlyAt } from './runs.js';
import type { RunStatus } from './types.js';

/** A nightly still without a status after this long counts as hung. */
const HUNG_AFTER_HOURS = 2;
/** Lets a scheduled run finish before the previous one counts as stale. */
const STALE_GRACE_HOURS = 1;

export interface NightlyHealth {
  ok: boolean;
  reason?: 'failed' | 'undelivered' | 'never' | 'stale';
  lastSuccessAt: string | null;
}

export interface NightlyHealthQuery {
  /** The catch-up threshold (WATCHFIRE_CATCHUP_STALE_HOURS). */
  staleHours: number;
  now?: Date;
}

interface NightlyRow {
  status: RunStatus | null;
  error: string | null;
  started_at: string;
}

/** Whether nightlies complete and their digests are sent (specs/01 §Alerting). */
export function getNightlyHealth(db: Db, query: NightlyHealthQuery): NightlyHealth {
  const now = (query.now ?? new Date()).getTime();
  // started_at is 'YYYY-MM-DD HH:MM:SS' in UTC, without a zone.
  const toDate = (s: string) => new Date(s.replace(' ', 'T') + 'Z');
  const hoursSince = (s: string) => (now - toDate(s).getTime()) / 3_600_000;

  const select = `SELECT status, error, started_at FROM runs WHERE type='nightly'`;
  const order = `ORDER BY started_at DESC, id DESC LIMIT 1`;
  const newest = db.prepare(`${select} ${order}`).get() as NightlyRow | undefined;
  const finished = db.prepare(`${select} AND status IS NOT NULL ${order}`).get() as
    | NightlyRow
    | undefined;

  const swept = getLastSweptNightlyAt(db);
  const lastSuccessAt = swept === null ? null : toDate(swept).toISOString();
  const unhealthy = (reason: NonNullable<NightlyHealth['reason']>): NightlyHealth => ({
    ok: false,
    reason,
    lastSuccessAt,
  });

  if (newest && newest.status === null && hoursSince(newest.started_at) > HUNG_AFTER_HOURS) {
    return unhealthy('failed');
  }
  if (finished?.status === 'error' || finished?.status === 'crashed') return unhealthy('failed');
  if (finished?.error?.startsWith('telegram:')) return unhealthy('undelivered');
  if (swept === null) return unhealthy('never');
  if (hoursSince(swept) > query.staleHours + STALE_GRACE_HOURS) return unhealthy('stale');
  return { ok: true, lastSuccessAt };
}
