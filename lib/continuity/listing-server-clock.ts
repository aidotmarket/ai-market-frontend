/** Bounds supplied by the deployment owner after qualifying Redis time and the browser clocks. */
export type ListingClockBounds = Readonly<{
  maxRoundTripMs: number;
  maxSampleAgeMs: number;
  maxWallDivergenceMs: number;
  maxElapsedErrorMs: number;
  maxElapsedDriftPpm: number;
  maxServerSkewMs: number;
}>;

type Reading = { monotonic: number; wall: number };

export function createListingServerClock(bounds: ListingClockBounds, read: () => Reading) {
  const { maxRoundTripMs, maxSampleAgeMs, maxWallDivergenceMs, maxElapsedErrorMs, maxElapsedDriftPpm, maxServerSkewMs } = bounds;
  const valid = [maxRoundTripMs, maxSampleAgeMs, maxWallDivergenceMs, maxElapsedErrorMs, maxElapsedDriftPpm, maxServerSkewMs]
    .every(value => Number.isSafeInteger(value) && value >= 0)
    && maxRoundTripMs > 0 && maxRoundTripMs <= 10_000 && maxSampleAgeMs > maxRoundTripMs
    && maxSampleAgeMs <= 3_600_000 && maxElapsedDriftPpm < 1_000_000 && maxElapsedErrorMs < maxRoundTripMs;
  const rate = 1 - maxElapsedDriftPpm / 1_000_000;
  const sampleAgeBoundary = (maxSampleAgeMs - maxElapsedErrorMs - 1) * rate;
  let sample: { dispatched: Reading; received: Reading; serverTime: number; upperAtReceipt: number } | undefined;
  let previous: Reading | undefined;
  let generation = 0;
  let lastServerTime = 0;
  let lastReceipt: Reading | undefined;
  let lastEstimate = 0;

  function invalidate() {
    generation += 1;
    sample = undefined;
    previous = undefined;
  }

  function elapsed(start: Reading, end: Reading) {
    const monotonic = end.monotonic - start.monotonic;
    const wall = end.wall - start.wall;
    if (monotonic >= 0 && wall >= 0 && Math.abs(monotonic - wall) <= maxWallDivergenceMs) return monotonic;
  }

  function reading() {
    let current: Reading;
    try { current = read(); }
    catch {
      invalidate();
      return;
    }
    if (!Number.isFinite(current.monotonic) || current.monotonic < 0 || !Number.isSafeInteger(current.wall)
      || (previous && elapsed(previous, current) === undefined)) {
      invalidate();
      return;
    }
    previous = current;
    return current;
  }

  function now() {
    if (!sample) return;
    const current = reading();
    if (!current || !sample) return;
    const age = elapsed(sample.dispatched, current);
    const sinceReceipt = elapsed(sample.received, current);
    if (age === undefined || sinceReceipt === undefined || Math.ceil(age / rate) + maxElapsedErrorMs >= maxSampleAgeMs) {
      invalidate();
      return;
    }
    const estimate = sample.upperAtReceipt + Math.ceil(sinceReceipt / rate);
    if (!Number.isSafeInteger(estimate)) {
      invalidate();
      return;
    }
    lastEstimate = Math.max(lastEstimate, estimate);
    return lastEstimate;
  }

  function remaining() {
    // now() rounds elapsed time up before comparing it to the sample age limit.
    return now() === undefined || !sample || !previous ? 0
      : Math.max(0, Math.floor(sampleAgeBoundary - (previous.monotonic - sample.dispatched.monotonic)));
  }

  function upperCutoffDelay(cutoff: number) {
    const upper = now();
    if (!Number.isSafeInteger(cutoff) || upper === undefined || upper >= cutoff || !sample || !previous) return 0;
    // ceil(elapsed / rate) reaches N just after (N - 1) * rate.
    // Arm at the first whole timer millisecond past either boundary.
    const cutoffBoundary = (cutoff - sample.upperAtReceipt - 1) * rate - (previous.monotonic - sample.received.monotonic);
    const sampleBoundary = sampleAgeBoundary - (previous.monotonic - sample.dispatched.monotonic);
    return Math.max(1, Math.floor(Math.min(cutoffBoundary, sampleBoundary)) + 1);
  }

  function lowerBound() {
    if (now() === undefined || !sample || !previous) return;
    const sinceReceipt = previous.monotonic - sample.received.monotonic;
    // The sample can be as recent as receipt and the endpoint rounds up by 1 ms.
    const estimate = sample.serverTime - maxServerSkewMs - 1 + Math.max(0,
      Math.floor(sinceReceipt / (1 + maxElapsedDriftPpm / 1_000_000)) - maxElapsedErrorMs);
    if (Number.isSafeInteger(estimate)) return estimate;
  }

  function begin() {
    if (!valid) return;
    const dispatched = reading();
    if (!dispatched) return;
    const thisRequest = ++generation;
    return (serverTime: number) => {
      if (thisRequest !== generation) return false;
      const received = reading();
      const roundTrip = received && elapsed(dispatched, received);
      // The prior sample can be as recent as its receipt and the next as early as its dispatch.
      // Allow the two Redis clocks, quantization and the elapsed-time measurement error.
      const gap = lastReceipt && elapsed(lastReceipt, dispatched);
      const minimumAdvance = gap === undefined ? 0
        : Math.floor(gap / (1 + maxElapsedDriftPpm / 1_000_000)) - maxElapsedErrorMs - 2 * maxServerSkewMs - 2;
      if (!received || roundTrip === undefined || Math.ceil(roundTrip / rate) + maxElapsedErrorMs > maxRoundTripMs
        || !Number.isSafeInteger(serverTime) || serverTime <= 0 || serverTime < lastServerTime
        || serverTime - lastServerTime < minimumAdvance) {
        invalidate();
        return false;
      }
      const upperAtReceipt = serverTime + maxServerSkewMs + maxElapsedErrorMs + Math.ceil(roundTrip / rate);
      sample = { dispatched, received, serverTime, upperAtReceipt };
      if (now() === undefined) return false;
      lastServerTime = serverTime;
      lastReceipt = received;
      return true;
    };
  }

  return { valid, now, lowerBound, remaining, upperCutoffDelay, begin, invalidate };
}
