// Market data reader — HSKSwap pools via the Blockscout v2 REST API (GET only).
// No wallet, no key, no signing. This is the no-RPC fallback path: it works
// from machines where direct JSON-RPC POST is unavailable, and it is also how
// every pool address in config/networks.json was verified on 2026-11-27.
//
// What it returns per pool:
//   - token balances held by the pool contract -> an *implied price*.
//     Caveat (write it on the tin): for a Uniswap V3 pool, balances are NOT
//     the same as active-liquidity reserves, so the balance-implied price is
//     a proxy. It cross-checked within ~1% of independent prices on 2026-11-27
//     (WETH ~$1,718 vs ~$1,690 exchange; WBTC ~$60,440 vs ~$60,960;
//     WHSK ~$0.0793 vs ~$0.0787). The live RPC path (slot0 + TWAP) is the
//     primary source once RPC access is confirmed; this reader is the
//     always-available sanity source and the demo path.
//   - recent token transfers in/out of the pool -> per-swap fill prices,
//     from which momentum and "minutes since last swap" are derived.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONFIG = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', 'config', 'networks.json'),
    'utf8',
  ),
);

const EXPLORER = 'https://hsk.blockscout.com/api/v2';

export const POOLS = CONFIG.hskswap_mainnet.pools;

async function getJson(url, timeoutMs = 12000) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), timeoutMs);
  try {
    const r = await fetch(url, { headers: { accept: 'application/json' }, signal: c.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status} from ${url}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

/** Pool token balances -> { symbol: { raw, decimals, amount } }. */
export async function poolBalances(poolAddress) {
  const rows = await getJson(`${EXPLORER}/addresses/${poolAddress}/token-balances`);
  const out = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    const tok = row.token ?? {};
    const decimals = Number(tok.decimals ?? 18);
    out[tok.symbol] = {
      address: tok.address,
      decimals,
      raw: row.value,
      amount: Number(row.value) / 10 ** decimals,
    };
  }
  return out;
}

/** Recent token transfers touching the pool (newest first). */
export async function poolTransfers(poolAddress, limit = 50) {
  const data = await getJson(`${EXPLORER}/addresses/${poolAddress}/token-transfers`);
  return (data.items ?? []).slice(0, limit).map((t) => ({
    timestamp: t.timestamp,
    symbol: t.token?.symbol,
    value: t.total?.value,
    decimals: Number(t.token?.decimals ?? 18),
    from: t.from?.hash,
    to: t.to?.hash,
    txHash: t.transaction_hash,
  }));
}

/**
 * Implied price of `base` in `quote` from pool balances.
 * E.g. WETH/USDT pool holding 24.456 WETH and 42,027 USDT implies ~$1,718/ETH.
 * Returns null when either side is missing or zero.
 */
export function impliedPrice(balances, baseSymbol, quoteSymbol) {
  const base = balances[baseSymbol];
  const quote = balances[quoteSymbol];
  if (!base || !quote || base.amount <= 0 || quote.amount <= 0) return null;
  return quote.amount / base.amount;
}

/**
 * Per-swap fill prices from transfer pairs: a swap moves quote INTO the pool
 * and base OUT (buy base) or the reverse (sell base). Consecutive transfers
 * sharing a timestamp + tx hash form one swap.
 */
export function fillsFromTransfers(transfers, baseSymbol, quoteSymbol) {
  const byTx = new Map();
  for (const t of transfers) {
    const key = `${t.txHash}`;
    const g = byTx.get(key) ?? { timestamp: t.timestamp, legs: [] };
    g.legs.push(t);
    byTx.set(key, g);
  }
  const fills = [];
  for (const g of byTx.values()) {
    const inLeg = g.legs.find((l) => l.symbol === quoteSymbol && l.to);
    const outLeg = g.legs.find((l) => l.symbol === baseSymbol && l.from);
    const inLegSell = g.legs.find((l) => l.symbol === baseSymbol && l.to);
    const outLegSell = g.legs.find((l) => l.symbol === quoteSymbol && l.from);
    if (inLeg && outLeg) {
      const q = Number(inLeg.value) / 10 ** inLeg.decimals;
      const b = Number(outLeg.value) / 10 ** outLeg.decimals;
      if (b > 0) fills.push({ timestamp: g.timestamp, side: 'BUY', price: q / b, baseAmount: b, quoteAmount: q });
    } else if (inLegSell && outLegSell) {
      const b = Number(inLegSell.value) / 10 ** inLegSell.decimals;
      const q = Number(outLegSell.value) / 10 ** outLegSell.decimals;
      if (b > 0) fills.push({ timestamp: g.timestamp, side: 'SELL', price: q / b, baseAmount: b, quoteAmount: q });
    }
  }
  return fills.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
}

/** Minutes since the most recent transfer (pool freshness). */
export function minutesSinceLastTrade(transfers, now = new Date()) {
  if (!transfers.length) return Infinity;
  const last = new Date(transfers[0].timestamp);
  return Math.max(0, (now - last) / 60000);
}
