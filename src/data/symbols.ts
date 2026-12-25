// ─── The names of markets ───
// Hyperliquid writes 'BTC', 'kPEPE' and 'xyz:SILVER'. Inside MATS a market is
// always looked up by the name this function makes of it, so that 'btc' and
// 'BTC' are the same market. For Hyperliquid itself use `markets.officialName`.

export function normalizeSymbol(symbol: string): string {
  const colon = symbol.indexOf(':');
  return colon < 0 ? symbol.toLowerCase() : symbol.slice(0, colon).toLowerCase() + symbol.slice(colon);
}
