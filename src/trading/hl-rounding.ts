// ─── Hyperliquid Tick & Lot Rounding (exact decimal BigInt arithmetic) ───
// Ported from app.mats.trading (enter-app/src/lib/venues/hyperliquid/rounding.ts).
//
// Rules (https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size):
//   - Prices: at most 5 significant figures AND at most MAX_DECIMALS - szDecimals
//     decimal places (perp: 6, spot: 8). Integer prices are always allowed.
//   - Sizes: at most szDecimals decimal places, always snapped down.
//   - Trailing zeros are stripped before signing so HL signature recovery matches.
//   - At most 15 significant digits on the wire (survives IEEE-754 round-trip).

export type MarketKind = 'perp' | 'spot';
export type RoundingDirection = 'down' | 'up';

export type HyperliquidRoundingCode =
  | 'HYPERLIQUID_DECIMAL_INVALID'
  | 'HYPERLIQUID_ASSET_UNSUPPORTED'
  | 'HYPERLIQUID_PRICE_INVALID'
  | 'HYPERLIQUID_SIZE_TOO_SMALL'
  | 'HYPERLIQUID_SLIPPAGE_INVALID'
  | 'HYPERLIQUID_SLIPPAGE_BELOW_TICK';

export class HyperliquidRoundingError extends Error {
  readonly code: HyperliquidRoundingCode;

  constructor(code: HyperliquidRoundingCode, message: string) {
    super(message);
    this.name = 'HyperliquidRoundingError';
    this.code = code;
  }
}

const MAX_DECIMALS: Record<MarketKind, number> = { perp: 6, spot: 8 };
const SIGNIFICANT_FIGURES = 5;
const DECIMAL_PATTERN = /^\d{1,40}(?:\.\d{1,40})?$/;
const TEN = 10n;
const ZERO = 0n;
const ONE = 1n;
const BPS_DENOMINATOR = 10_000n;
const MAX_SLIPPAGE_BPS = 2_000;

export const MAX_SIGNIFICANT_DIGITS = 15;
export const TRIGGER_MARKET_SLIPPAGE_BPS = 1_000;

interface Decimal {
  readonly units: bigint;
  readonly scale: number;
}

function parseDecimal(input: string): Decimal {
  if (typeof input !== 'string' || !DECIMAL_PATTERN.test(input)) {
    throw new HyperliquidRoundingError(
      'HYPERLIQUID_DECIMAL_INVALID',
      'Expected a plain non-negative decimal string.',
    );
  }
  const [whole, fraction = ''] = input.split('.');
  return { units: BigInt((whole ?? '0') + fraction), scale: fraction.length };
}

function formatDecimal(value: Decimal): string {
  let { units, scale } = value;
  while (scale > 0 && units % TEN === ZERO) {
    units /= TEN;
    scale -= 1;
  }
  const digits = units.toString().padStart(scale + 1, '0');
  if (scale === 0) return digits;
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

function pow10(exponent: number): bigint {
  return TEN ** BigInt(exponent);
}

function rescale(value: Decimal, scale: number, direction: RoundingDirection): Decimal {
  if (scale >= value.scale) return { units: value.units * pow10(scale - value.scale), scale };
  const divisor = pow10(value.scale - scale);
  const quotient = value.units / divisor;
  const exact = quotient * divisor === value.units;
  return { units: direction === 'up' && !exact ? quotient + ONE : quotient, scale };
}

function significantFigureDecimals(value: Decimal): number {
  const integerPart = value.units / pow10(value.scale);
  if (integerPart > ZERO) {
    return Math.max(0, SIGNIFICANT_FIGURES - integerPart.toString().length);
  }
  const fraction = value.units.toString().padStart(value.scale, '0');
  const leadingZeros = fraction.length - fraction.replace(/^0+/, '').length;
  return leadingZeros + SIGNIFICANT_FIGURES;
}

function significantDigits(value: Decimal): number {
  const digits = value.units.toString().replace(/0+$/, '');
  return value.units === ZERO ? 0 : digits.length;
}

function assertWireDigits(value: Decimal): void {
  if (significantDigits(value) > MAX_SIGNIFICANT_DIGITS) {
    throw new HyperliquidRoundingError(
      'HYPERLIQUID_DECIMAL_INVALID',
      `A price or size may carry at most ${MAX_SIGNIFICANT_DIGITS} significant digits.`,
    );
  }
}

/** Convert a finite non-negative JS number into a plain decimal string (never scientific notation). */
export function numberToPlainDecimal(value: number): string {
  if (!Number.isFinite(value) || value < 0) {
    throw new HyperliquidRoundingError(
      'HYPERLIQUID_DECIMAL_INVALID',
      `Expected a finite non-negative number, got ${String(value)}.`,
    );
  }
  const raw = String(value);
  if (!raw.includes('e') && !raw.includes('E')) return canonicalDecimal(raw);
  const [coeff = '0', expPart = '0'] = raw.toLowerCase().split('e');
  const exp = parseInt(expPart, 10);
  const [intPart = '0', fracPart = ''] = coeff.split('.');
  const digits = intPart + fracPart;
  const decimalPos = intPart.length + exp;
  if (decimalPos <= 0) {
    return canonicalDecimal(`0.${'0'.repeat(-decimalPos)}${digits}`);
  }
  if (decimalPos >= digits.length) {
    return canonicalDecimal(`${digits}${'0'.repeat(decimalPos - digits.length)}`);
  }
  return canonicalDecimal(`${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`);
}

/** Canonical form of a decimal string: no leading or trailing zeros, no bare point. */
export function canonicalDecimal(input: string): string {
  return formatDecimal(parseDecimal(input));
}

export function maxPriceDecimals(kind: MarketKind, szDecimals: number): number {
  const max = MAX_DECIMALS[kind];
  if (!Number.isInteger(szDecimals) || szDecimals < 0 || szDecimals > max) {
    throw new HyperliquidRoundingError(
      'HYPERLIQUID_ASSET_UNSUPPORTED',
      `szDecimals ${String(szDecimals)} is outside 0..${max} for ${kind}.`,
    );
  }
  return max - szDecimals;
}

/** True when `price` is canonical, positive, and passes the venue's tick rule. */
export function isValidPrice(price: string, kind: MarketKind, szDecimals: number): boolean {
  let value: Decimal;
  try {
    value = parseDecimal(price);
  } catch {
    return false;
  }
  if (formatDecimal(value) !== price || value.units === ZERO) return false;
  if (significantDigits(value) > MAX_SIGNIFICANT_DIGITS) return false;
  const allowed = Math.min(significantFigureDecimals(value), maxPriceDecimals(kind, szDecimals));
  return value.scale <= allowed;
}

function formatPriceValue(
  value: Decimal,
  options: { kind: MarketKind; szDecimals: number; direction: RoundingDirection },
): string {
  const maxDecimals = maxPriceDecimals(options.kind, options.szDecimals);
  if (value.units === ZERO) {
    throw new HyperliquidRoundingError('HYPERLIQUID_PRICE_INVALID', 'A price must be positive.');
  }
  const decimals = Math.min(significantFigureDecimals(value), maxDecimals);
  const rounded = rescale(value, decimals, options.direction);
  if (rounded.units === ZERO) {
    throw new HyperliquidRoundingError('HYPERLIQUID_PRICE_INVALID', 'The price is below the smallest valid tick.');
  }
  assertWireDigits(rounded);
  const result = formatDecimal(rounded);
  if (!isValidPrice(result, options.kind, options.szDecimals)) {
    throw new HyperliquidRoundingError('HYPERLIQUID_PRICE_INVALID', 'The price could not be rounded to a valid tick.');
  }
  return result;
}

/** Round `price` to the nearest valid tick in `direction`. */
export function roundPrice(
  price: string,
  options: { kind: MarketKind; szDecimals: number; direction: RoundingDirection },
): string {
  return formatPriceValue(parseDecimal(price), options);
}

/** True when `size` is canonical, positive, and has at most szDecimals places. */
export function isValidSize(size: string, szDecimals: number): boolean {
  let value: Decimal;
  try {
    value = parseDecimal(size);
  } catch {
    return false;
  }
  return (
    formatDecimal(value) === size &&
    value.units !== ZERO &&
    value.scale <= szDecimals &&
    significantDigits(value) <= MAX_SIGNIFICANT_DIGITS
  );
}

/** Price increment at `price`'s magnitude. */
export function tickAt(price: string, kind: MarketKind, szDecimals: number): string {
  const value = parseDecimal(price);
  if (value.units === ZERO) {
    throw new HyperliquidRoundingError('HYPERLIQUID_PRICE_INVALID', 'A price must be positive.');
  }
  const decimals = Math.min(significantFigureDecimals(value), maxPriceDecimals(kind, szDecimals));
  return decimals === 0 ? '1' : `0.${'0'.repeat(decimals - 1)}1`;
}

/** Limit price `p` of a market trigger order: trigger * (1 +/- 10%), rounded outward. */
export function triggerMarketLimitPrice(
  triggerPrice: string,
  side: 'buy' | 'sell',
  options: { kind: MarketKind; szDecimals: number },
): string {
  const trigger = parseDecimal(triggerPrice);
  const bps = BigInt(TRIGGER_MARKET_SLIPPAGE_BPS);
  const factor = side === 'buy' ? BPS_DENOMINATOR + bps : BPS_DENOMINATOR - bps;
  const bounded: Decimal = { units: trigger.units * factor, scale: trigger.scale + 4 };
  return formatPriceValue(bounded, { ...options, direction: side === 'buy' ? 'up' : 'down' });
}

/** Lot size for `szDecimals`: 10^-szDecimals. */
export function lotSize(szDecimals: number): string {
  if (!Number.isInteger(szDecimals) || szDecimals < 0 || szDecimals > MAX_DECIMALS.spot) {
    throw new HyperliquidRoundingError('HYPERLIQUID_ASSET_UNSUPPORTED', 'szDecimals is out of range.');
  }
  return szDecimals === 0 ? '1' : `0.${'0'.repeat(szDecimals - 1)}1`;
}

/** Snap `size` down to szDecimals. Throws when nothing is left. */
export function roundSize(size: string, szDecimals: number): string {
  if (!Number.isInteger(szDecimals) || szDecimals < 0 || szDecimals > MAX_DECIMALS.spot) {
    throw new HyperliquidRoundingError('HYPERLIQUID_ASSET_UNSUPPORTED', 'szDecimals is out of range.');
  }
  const snapped = rescale(parseDecimal(size), szDecimals, 'down');
  if (snapped.units === ZERO) {
    throw new HyperliquidRoundingError('HYPERLIQUID_SIZE_TOO_SMALL', "The size is below the asset's lot size.");
  }
  assertWireDigits(snapped);
  return formatDecimal(snapped);
}

/** Limit price of an IOC market order: reference * (1 +/- bps), rounded inward. */
export function slippagePrice(
  referencePrice: string,
  side: 'buy' | 'sell',
  slippageBps: number,
  options: { kind: MarketKind; szDecimals: number },
): string {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SLIPPAGE_BPS) {
    throw new HyperliquidRoundingError(
      'HYPERLIQUID_SLIPPAGE_INVALID',
      `Slippage must be an integer number of basis points in 0..${MAX_SLIPPAGE_BPS}.`,
    );
  }
  const reference = parseDecimal(referencePrice);
  const factor = side === 'buy' ? BPS_DENOMINATOR + BigInt(slippageBps) : BPS_DENOMINATOR - BigInt(slippageBps);
  const bounded: Decimal = { units: reference.units * factor, scale: reference.scale + 4 };
  const price = formatPriceValue(bounded, { ...options, direction: side === 'buy' ? 'down' : 'up' });
  if (slippageBps > 0) {
    const bound = parseDecimal(price);
    const scale = Math.max(bound.scale, reference.scale);
    const boundUnits = rescale(bound, scale, 'down').units;
    const referenceUnits = rescale(reference, scale, 'down').units;
    const beyond = side === 'buy' ? boundUnits > referenceUnits : boundUnits < referenceUnits;
    if (!beyond) {
      throw new HyperliquidRoundingError(
        'HYPERLIQUID_SLIPPAGE_BELOW_TICK',
        'The slippage bound rounds onto or past the reference on this tick size; approve a wider slippage.',
      );
    }
  }
  return price;
}
