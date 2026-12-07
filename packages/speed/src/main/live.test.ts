import { describe, expect, it } from 'vitest';
import type { LiveSample } from '@kentedesk/contracts';
import { LIVE_WINDOW_MS, LiveFeed } from './live';

function setup() {
  let time = 1_000_000;
  let ids = 0;
  const active: boolean[] = [];
  const sent: { windowId: number; samples: LiveSample[] }[] = [];
  const feed = new LiveFeed({
    now: () => time,
    newId: () => `sub-${(ids += 1)}`,
    setActive: (on) => active.push(on),
    send: (windowId, samples) => sent.push({ windowId, samples }),
  });
  return {
    feed,
    active,
    sent,
    setTime: (value: number) => {
      time = value;
    },
  };
}

const sample = (t: number): LiveSample => ({ t, rxBps: 1, txBps: 2 });

describe('LiveFeed', () => {
  it('samples only while someone subscribes', () => {
    const s = setup();
    const a = s.feed.subscribe(1);
    const b = s.feed.subscribe(2);
    expect(s.active).toEqual([true]);
    s.feed.unsubscribe(a.subscriptionId, 1);
    expect(s.active).toEqual([true]);
    s.feed.unsubscribe(b.subscriptionId, 2);
    expect(s.active).toEqual([true, false]);
  });

  it('sends samples once per subscribed window', () => {
    const s = setup();
    s.feed.subscribe(1);
    s.feed.subscribe(1);
    s.feed.subscribe(3);
    s.feed.add([sample(1_000_000)]);
    expect(s.sent.map((entry) => entry.windowId)).toEqual([1, 3]);
  });

  it('ignores unsubscribes from another window and drops a closed window', () => {
    const s = setup();
    const a = s.feed.subscribe(1);
    s.feed.unsubscribe(a.subscriptionId, 2);
    s.feed.unsubscribe('missing', 1);
    expect(s.feed.active).toBe(true);
    s.feed.windowClosed(1);
    expect(s.active).toEqual([true, false]);
    s.feed.add([sample(1_000_000)]);
    expect(s.sent).toEqual([]);
  });

  it('keeps the last five minutes for new subscribers', () => {
    const s = setup();
    s.feed.add([sample(1_000_000), sample(1_001_000)]);
    s.setTime(1_000_500 + LIVE_WINDOW_MS);
    s.feed.add([sample(1_000_500 + LIVE_WINDOW_MS)]);
    expect(s.feed.subscribe(1).samples.map((entry) => entry.t)).toEqual([
      1_001_000,
      1_000_500 + LIVE_WINDOW_MS,
    ]);
  });
});
