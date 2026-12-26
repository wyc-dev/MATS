// ─── Prices and sizes as Hyperliquid wants them ───
// A price has at most five significant figures and 6 − szDecimals decimals,
// whole numbers are always allowed; a size has szDecimals decimals. No zeros at
// the end and no "1e-7": Hyperliquid writes the numbers its own way before it
// checks the signature, and any difference makes the signature worthless.
// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size

const PRICE_DECIMALS = 6;
const FIGURES = 5;
/** Counted in whole units of 10^-18, so that nothing is lost on the way. */
const SCALE = 18;

/** What lies beyond fifteen digits is noise of the computer's arithmetic. */
function toUnits(x: number): bigint {
  if (!Number.isFinite(x) || x < 0) throw new Error(`Not an amount: ${x}`);
  const [digits, exponent] = x.toExponential(14).split('e') as [string, string];
  const whole = BigInt(digits.replace('.', ''));
  const shift = SCALE - 14 + Number(exponent);
  return shift >= 0 ? whole * 10n ** BigInt(shift) : whole / 10n ** BigInt(-shift);
}

function toText(units: bigint): string {
  const text = units.toString().padStart(SCALE + 1, '0');
  const rest = text.slice(-SCALE).replace(/0+$/, '');
  return text.slice(0, -SCALE) + (rest && `.${rest}`);
}

function cut(units: bigint, decimals: number, up: boolean): bigint {
  const step = 10n ** BigInt(SCALE - decimals);
  const down = units - (units % step);
  return up && down !== units ? down + step : down;
}

export function priceText(price: number, szDecimals: number, direction: 'down' | 'up'): string {
  const units = toUnits(price);
  // Digits before the point; for 0.0123 minus the zeros behind it.
  const digits = units.toString().length - SCALE;
  const rounded = cut(units, Math.min(PRICE_DECIMALS - szDecimals, Math.max(0, FIGURES - digits)), direction === 'up');
  if (rounded === 0n) throw new Error(`${price} is below the smallest price step of this market`);
  return toText(rounded);
}

/** Never more than asked for. */
export function sizeText(size: number, szDecimals: number): string {
  const rounded = cut(toUnits(size), szDecimals, false);
  if (rounded === 0n) throw new Error(`${size} is below the smallest size of this market`);
  return toText(rounded);
}

/** Up to here a stop that was reached may still be filled: 10 % beyond it. */
export const worstPriceText = (trigger: string, side: 'buy' | 'sell', szDecimals: number): string =>
  priceText(Number(trigger) * (side === 'buy' ? 1.1 : 0.9), szDecimals, side === 'buy' ? 'up' : 'down');
