import { describe, expect, it } from 'vitest';
import { createListingServerClock } from './listing-server-clock';

const serverTime = 1_800_000_000_000;

function fixture() {
  const reading = { monotonic: 0, wall: 1_000 };
  const clock = createListingServerClock({
    maxRoundTripMs: 200, maxSampleAgeMs: 500, maxWallDivergenceMs: 5,
    maxElapsedDriftPpm: 100, maxElapsedErrorMs: 2, maxServerSkewMs: 3,
  }, () => ({ ...reading }));
  return { clock, reading };
}

describe('conservative Redis epoch clock', () => {
  it('rounds the full request and later advancement up and budgets for skew and precision', () => {
    const { clock, reading } = fixture();
    const accept = clock.begin()!;
    Object.assign(reading, { monotonic: 20.25, wall: 1020 });
    expect(accept(serverTime)).toBe(true);
    expect(clock.now()).toBe(serverTime + 21 + 2 + 3);
    Object.assign(reading, { monotonic: 21.5, wall: 1022 });
    expect(clock.now()).toBe(serverTime + 21 + 2 + 2 + 3);
    Object.assign(reading, { monotonic: 500, wall: 1500 });
    expect(clock.now()).toBeUndefined();
  });

  it('bounds remaining validity from dispatch, including elapsed-time rounding and drift', () => {
    const { clock, reading } = fixture();
    const accept = clock.begin()!;
    Object.assign(reading, { monotonic: 20.25, wall: 1020 });
    expect(accept(serverTime)).toBe(true);
    expect(clock.remaining()).toBe(476);
    Object.assign(reading, { monotonic: 497, wall: 1497 });
    expect(clock.remaining()).toBe(0);
    expect(clock.now()).toBeUndefined();
  });

  it('schedules the first timer millisecond at the rounded upper cutoff or sample lapse', () => {
    const { clock, reading } = fixture();
    const accept = clock.begin()!;
    Object.assign(reading, { monotonic: 20.25, wall: 1020 });
    expect(accept(serverTime)).toBe(true);
    Object.assign(reading, { monotonic: 21.5, wall: 1022 });
    const cutoff = serverTime + 100;
    expect(clock.upperCutoffDelay(cutoff)).toBe(72);
    expect(clock.upperCutoffDelay(serverTime + 1_000)).toBe(476);
    Object.assign(reading, { monotonic: 92.5, wall: 1093 });
    expect(clock.now()).toBe(cutoff - 1);
    expect(clock.upperCutoffDelay(cutoff)).toBe(1);
    Object.assign(reading, { monotonic: 93.5, wall: 1094 });
    expect(clock.now()).toBe(cutoff);
    expect(clock.upperCutoffDelay(cutoff)).toBe(0);
    Object.assign(reading, { monotonic: 496.5, wall: 1497 });
    expect(clock.upperCutoffDelay(serverTime + 1_000)).toBe(1);
    Object.assign(reading, { monotonic: 497.5, wall: 1498 });
    expect(clock.upperCutoffDelay(serverTime + 1_000)).toBe(0);
    expect(clock.now()).toBeUndefined();
  });

  it('rejects slow, regressing, unsafe and superseded samples', () => {
    const { clock, reading } = fixture();
    const slow = clock.begin()!;
    Object.assign(reading, { monotonic: 201, wall: 1201 });
    expect(slow(serverTime)).toBe(false);
    const stale = clock.begin()!;
    const fresh = clock.begin()!;
    expect(stale(serverTime + 500)).toBe(false);
    expect(fresh(serverTime)).toBe(true);
    expect(clock.begin()!(serverTime - 1)).toBe(false);
    expect(clock.now()).toBeUndefined();
    expect(clock.begin()!(Number.MAX_SAFE_INTEGER)).toBe(false);
  });

  it('uses the earliest defensible Redis time when observing expiry', () => {
    const { clock, reading } = fixture();
    const accept = clock.begin()!;
    Object.assign(reading, { monotonic: 20, wall: 1020 });
    expect(accept(serverTime)).toBe(true);
    expect(clock.lowerBound()).toBe(serverTime - 4);
    Object.assign(reading, { monotonic: 40, wall: 1040 });
    expect(clock.lowerBound()).toBe(serverTime + 13);
    clock.invalidate();
    expect(clock.lowerBound()).toBeUndefined();
  });

  it('rejects a repeated server sample after a reliably measured gap', () => {
    const { clock, reading } = fixture();
    expect(clock.begin()!(serverTime)).toBe(true);
    Object.assign(reading, { monotonic: 100, wall: 1100 });
    expect(clock.begin()!(serverTime)).toBe(false);
    expect(clock.now()).toBeUndefined();
  });

  it('rejects suspended or backward clocks and fences samples dispatched before explicit invalidation', () => {
    const { clock, reading } = fixture();
    expect(clock.begin()!(serverTime)).toBe(true);
    const suspended = clock.begin()!;
    reading.wall += 1000;
    expect(clock.now()).toBeUndefined();
    expect(suspended(serverTime + 1000)).toBe(false);
    const failover = clock.begin()!;
    clock.invalidate();
    expect(failover(serverTime + 1000)).toBe(false);
    expect(clock.begin()!(serverTime + 1000)).toBe(true);
    reading.wall -= 2;
    expect(clock.now()).toBeUndefined();
  });
});
