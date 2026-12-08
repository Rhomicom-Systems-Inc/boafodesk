import type { SchedulerSkipReason, SchedulerStatus } from '@boafodesk/contracts';
import { describe, expect, it } from 'vitest';
import { Scheduler } from './scheduler';
import { FakeClock } from './test-support';

const MIN = 60_000;

function setup(minutes = 60, answers: (SchedulerSkipReason | null)[] = []) {
  const clock = new FakeClock();
  const start = clock.time;
  let interval = minutes;
  const statuses: SchedulerStatus[] = [];
  const attempts: number[] = [];
  const scheduler = new Scheduler({
    now: clock.now,
    timers: clock,
    intervalMinutes: () => interval,
    attempt: async () => {
      attempts.push(clock.time - start);
      return answers.shift() ?? null;
    },
    onStatus: (status) => statuses.push(status),
  });
  return {
    clock,
    start,
    scheduler,
    statuses,
    attempts,
    setInterval: (value: number) => {
      interval = value;
    },
  };
}

describe('Scheduler', () => {
  it('runs one interval after start, not at launch, then every interval', async () => {
    const s = setup(60);
    s.scheduler.start();
    expect(s.scheduler.status()).toEqual({
      enabled: true,
      nextRunAt: s.start + 60 * MIN,
      lastRunAt: null,
      lastSkip: null,
    });
    await s.clock.advance(59 * MIN);
    expect(s.attempts).toEqual([]);
    await s.clock.advance(MIN);
    expect(s.attempts).toEqual([60 * MIN]);
    expect(s.scheduler.status().lastRunAt).toBe(s.start + 60 * MIN);
    expect(s.scheduler.status().nextRunAt).toBe(s.start + 120 * MIN);
    await s.clock.advance(60 * MIN);
    expect(s.attempts).toEqual([60 * MIN, 120 * MIN]);
  });

  it('records skips with their reason and keeps going', async () => {
    const s = setup(15, ['battery', 'metered']);
    s.scheduler.start();
    await s.clock.advance(15 * MIN);
    expect(s.scheduler.status().lastSkip).toEqual({ at: s.start + 15 * MIN, reason: 'battery' });
    await s.clock.advance(15 * MIN);
    expect(s.scheduler.status().lastSkip?.reason).toBe('metered');
    await s.clock.advance(15 * MIN);
    expect(s.scheduler.status().lastRunAt).toBe(s.start + 45 * MIN);
  });

  it('is off at 0 and reschedules from the moment the setting changes', async () => {
    const s = setup(0);
    s.scheduler.start();
    expect(s.scheduler.status()).toMatchObject({ enabled: false, nextRunAt: null });
    expect(s.clock.pending).toBe(0);
    await s.clock.advance(10 * MIN);
    s.setInterval(30);
    s.scheduler.reschedule();
    expect(s.scheduler.status()).toMatchObject({ enabled: true, nextRunAt: s.start + 40 * MIN });
    s.setInterval(0);
    s.scheduler.reschedule();
    await s.clock.advance(60 * MIN);
    expect(s.attempts).toEqual([]);
    expect(s.statuses.at(-1)?.enabled).toBe(false);
  });

  it('stops for good', async () => {
    const s = setup(15);
    s.scheduler.start();
    s.scheduler.stop();
    s.scheduler.reschedule();
    await s.clock.advance(60 * MIN);
    expect(s.attempts).toEqual([]);
    expect(s.clock.pending).toBe(0);
  });
});
