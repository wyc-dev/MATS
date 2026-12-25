import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LookClock } from '../src/utils/look-clock.ts';

const MINUTE = 60_000;

describe('the clock of the rounds', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const watch = (minutes: number, forMinutes: number) => {
    const rounds: Array<[number, boolean]> = [];
    const began = Date.now();
    const clock = new LookClock((look) => rounds.push([(Date.now() - began) / MINUTE, look]));
    clock.start(minutes * MINUTE);
    vi.advanceTimersByTime(forMinutes * MINUTE);
    return { clock, rounds, began };
  };

  it('every round is a look while the user wants one at least every five minutes', () => {
    expect(watch(5, 10).rounds).toEqual([[5, true], [10, true]]);
    expect(watch(2, 4).rounds).toEqual([[2, true], [4, true]]);
  });

  it('with an hour between two looks everything is still watched every five minutes', () => {
    const { rounds } = watch(60, 60);
    expect(rounds).toHaveLength(12);
    expect(rounds.map(([at]) => at)).toEqual([5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60]);
    expect(rounds.filter(([, look]) => look)).toEqual([[60, true]]);
  });

  it('tells when the next look comes, and counts from a new start', () => {
    const { clock, rounds, began } = watch(15, 5);
    expect(clock.nextLookAt).toBe(began + 15 * MINUTE);
    clock.start(15 * MINUTE);
    expect(clock.nextLookAt).toBe(began + 20 * MINUTE);
    vi.advanceTimersByTime(15 * MINUTE);
    expect(rounds.at(-1)).toEqual([20, true]);
    expect(clock.nextLookAt).toBe(began + 35 * MINUTE);
    clock.stop();
    expect(clock.nextLookAt).toBeNull();
    vi.advanceTimersByTime(60 * MINUTE);
    expect(rounds.at(-1)).toEqual([20, true]);
  });
});
