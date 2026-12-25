// ─── The clock of the rounds ───
// Prices, stops and limits are watched at least every five minutes. The AI is
// asked only as often as the user chose: every n-th round is a look.

const LONGEST_ROUND_MS = 5 * 60_000;

export class LookClock {
  private readonly onRound: (look: boolean) => void;
  private timer: NodeJS.Timeout | null = null;
  nextLookAt: number | null = null;

  constructor(onRound: (look: boolean) => void) {
    this.onRound = onRound;
  }

  /** Counts from now, also when it was already running. */
  start(periodMs: number): void {
    this.stop();
    const rounds = Math.ceil(periodMs / LONGEST_ROUND_MS);
    let round = 0;
    this.nextLookAt = Date.now() + periodMs;
    this.timer = setInterval(() => {
      round = (round + 1) % rounds;
      const look = round === 0;
      if (look) this.nextLookAt = Date.now() + periodMs;
      this.onRound(look);
    }, periodMs / rounds);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.nextLookAt = null;
  }
}
