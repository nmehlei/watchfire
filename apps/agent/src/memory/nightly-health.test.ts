import { beforeEach, describe, expect, it } from 'vitest';
import { getNightlyHealth } from './nightly-health.js';
import { openMemoryDb, type Db } from './schema.js';

const NOW = new Date('2026-12-29T12:00:00Z');

/** Insert a nightly that started `hoursAgo` before NOW. status null = still unfinished. */
function nightly(db: Db, hoursAgo: number, status: string | null, error: string | null = null) {
  const startedAt = new Date(NOW.getTime() - hoursAgo * 3_600_000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);
  db.prepare(
    `INSERT INTO runs (type, trigger, started_at, status, error) VALUES ('nightly', 'cron', ?, ?, ?)`,
  ).run(startedAt, status, error);
}

describe('getNightlyHealth', () => {
  let db: Db;
  const health = () => getNightlyHealth(db, { staleHours: 76, now: NOW });

  beforeEach(() => {
    db = openMemoryDb();
  });

  it('is ok after a recent success', () => {
    nightly(db, 10, 'success');
    expect(health()).toEqual({ ok: true, lastSuccessAt: '2026-12-29T02:00:00.000Z' });
  });

  it('counts a truncated nightly as a success', () => {
    nightly(db, 10, 'truncated');
    expect(health().ok).toBe(true);
  });

  it('reports never without any successful nightly', () => {
    expect(health()).toEqual({ ok: false, reason: 'never', lastSuccessAt: null });
  });

  it.each(['error', 'crashed'])('reports failed when the newest nightly is %s', (status) => {
    nightly(db, 50, 'success');
    nightly(db, 2, status);
    expect(health()).toMatchObject({ ok: false, reason: 'failed' });
    expect(health().lastSuccessAt).not.toBeNull();
  });

  it('reports failed for an unfinished nightly older than 2 hours', () => {
    nightly(db, 50, 'success');
    nightly(db, 3, null);
    expect(health()).toMatchObject({ ok: false, reason: 'failed' });
  });

  it('ignores a nightly that is still running', () => {
    nightly(db, 50, 'success');
    nightly(db, 1, null);
    expect(health().ok).toBe(true);
  });

  it('ignores an old unfinished row once a later nightly succeeded', () => {
    nightly(db, 30, null);
    nightly(db, 2, 'success');
    expect(health().ok).toBe(true);
  });

  it('reports undelivered when the digest could not be sent', () => {
    nightly(db, 2, 'success', 'telegram: 401 Unauthorized');
    expect(health()).toMatchObject({ ok: false, reason: 'undelivered' });
  });

  it('reports undelivered, not never, when the only digest was not sent', () => {
    nightly(db, 2, 'truncated', 'telegram: 401 Unauthorized');
    expect(health()).toMatchObject({ ok: false, reason: 'undelivered' });
  });

  it('reports failed when the only nightly is hung', () => {
    nightly(db, 3, null);
    expect(health()).toMatchObject({ ok: false, reason: 'failed', lastSuccessAt: null });
  });

  it('turns stale only after the threshold plus one hour', () => {
    nightly(db, 77, 'success');
    expect(health().ok).toBe(true);
    db.exec('DELETE FROM runs');
    nightly(db, 78, 'success');
    expect(health()).toMatchObject({ ok: false, reason: 'stale' });
  });

  it('ignores watch runs', () => {
    nightly(db, 2, 'success');
    db.prepare(
      `INSERT INTO runs (type, trigger, started_at, status) VALUES ('watch', 'webhook', '2026-12-29 11:00:00', 'error')`,
    ).run();
    expect(health().ok).toBe(true);
  });
});
