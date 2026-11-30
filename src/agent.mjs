// Agent loop — Day 3 deliverable. Polls the pool, runs the deterministic
// signal engine, gates every order through the risk manager, and executes
// approved trades on HSK **testnet** through src/executor.mjs.
//
//   node src/agent.mjs [--poll-sec 30] [--duration-sec 0] \
//       [--fair-price 3000] [--momentum-window-min 240] \
//       [--state-file logs/agent-state.json] [--log-file logs/agent.log]
//
// Fair value: on mainnet this is the CEX reference price (Gate.io). The
// testnet mock pool has no CEX pair, so the reference is the pool's anchor
// price (the 1 sWETH = 3000 sUSDT it was initialized at) — the agent trades
// mean reversion against that anchor, exactly the premium logic, with the
// reference swapped. Momentum feed window defaults to the signal engine's
// 240 min (tuned for quiet mainnet pools); on the fast testnet pool a
// shorter window can be passed — it only selects which fills the engine
// sees, it does not change the engine's math.
//
// Stop conditions: --duration-sec elapsed, kill-switch (state.halted),
// daily trade budget / loss limit (enforced by the risk manager), SIGINT.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { decide } from './signals.mjs';
import { checkOrder, checkExits, sizeFor } from './risk.mjs';
import { PaperPortfolio } from './portfolio.mjs';
import { connect, getPoolState, getRecentSwaps, executeSwap, TESTNET } from './executor.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
};
const POLL_SEC = Number(arg('poll-sec', 30));
const DURATION_SEC = Number(arg('duration-sec', 0));
const FAIR_PRICE = Number(arg('fair-price', 3000));
const MOMENTUM_WINDOW_MIN = Number(arg('momentum-window-min', 240));
const STATE_FILE = arg('state-file', path.join(root, 'logs', 'agent-state.json'));
const LOG_FILE = arg('log-file', null);
const ASSET = 'sWETH';

fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
if (LOG_FILE) fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });

function log(...parts) {
  const line = `[${new Date().toISOString()}] ${parts.join(' ')}`;
  console.log(line);
  if (LOG_FILE) fs.appendFileSync(LOG_FILE, line + '\n');
}

const ctx = connect();
const portfolio = new PaperPortfolio(1000, STATE_FILE);
const agentTxs = [];
let stopped = false;
process.on('SIGINT', () => { stopped = true; log('SIGINT — stopping after this poll'); });
process.on('SIGTERM', () => { stopped = true; log('SIGTERM — stopping after this poll'); });

// Fill cache: every pool swap we have ever seen this run (for freshness +
// momentum). Seeded with a lookback so a cold start still knows the pool's
// last trade time.
let fillsCache = [];
let lastSeenBlock = 0;
async function seedFills() {
  const now = await ctx.provider.getBlockNumber();
  lastSeenBlock = Math.max(0, now - 3000); // ~100 min at 2s blocks
  fillsCache = await getRecentSwaps(ctx, lastSeenBlock, now);
  lastSeenBlock = now;
  log(`seeded ${fillsCache.length} historical fills (lookback to block ${now - 3000})`);
}
async function refreshFills() {
  const now = await ctx.provider.getBlockNumber();
  if (now > lastSeenBlock) {
    const fresh = await getRecentSwaps(ctx, lastSeenBlock + 1, now);
    if (fresh.length) log(`observed ${fresh.length} new pool swap(s)`);
    fillsCache.push(...fresh);
    lastSeenBlock = now;
  }
}

function riskState() {
  return {
    positions: portfolio.positions,
    dayPnlUsd: portfolio.dayPnlUsd,
    tradesToday: portfolio.tradesToday,
    lastStopAt: portfolio.lastStopAt,
    halted: portfolio.halted,
  };
}

async function closePosition(exit, price) {
  const pos = portfolio.positions[ASSET];
  const units = BigInt(portfolio.execUnits ?? '0');
  if (!pos || units <= 0n) {
    log(`exit ${exit.exit} signalled but no executable units recorded — paper close only`);
    portfolio.close(ASSET, price, exit.exit === 'STOP' ? 'STOP' : 'TAKE_PROFIT');
    return;
  }
  let r;
  if (pos.side === 'BUY') {
    // Long sWETH -> sell the units back for sUSDT.
    r = await executeSwap(ctx, { tokenIn: TESTNET.sWETH, amountIn: units });
  } else {
    // Short sWETH -> buy the units back with sUSDT (10% headroom over spot;
    // the executor's own minOut still caps slippage at 120 bps).
    const costRaw = BigInt(Math.round((Number(units) / 1e18) * price * 1.1 * 1e6));
    r = await executeSwap(ctx, { tokenIn: TESTNET.sUSDT, amountIn: costRaw });
  }
  agentTxs.push(r.txHash);
  const closed = portfolio.close(ASSET, price, exit.exit === 'STOP' ? 'STOP' : 'TAKE_PROFIT');
  portfolio.execUnits = null;
  log(
    `EXIT ${exit.exit}: ${exit.reason} | closed ${pos.side} @ ${price.toFixed(2)} | pnl $${closed.pnlUsd.toFixed(2)} | tx ${r.txHash}`
  );
}

async function openPosition(decision, price) {
  const notional = sizeFor(decision.score, portfolio.value({ [ASSET]: price }));
  if (notional < 5) {
    log(`size $${notional} below $5 floor — skip`);
    return;
  }
  const rejection = checkOrder({ asset: ASSET, side: decision.action, notionalUsd: notional }, riskState());
  if (rejection) {
    log(`risk rejected ${decision.action} $${notional}: ${rejection}`);
    return;
  }
  let r;
  let entryPrice;
  let units;
  if (decision.action === 'BUY') {
    const amountIn = BigInt(Math.round(notional * 1e6)); // sUSDT raw
    const bal = await ctx.tokens[TESTNET.sUSDT].balanceOf(ctx.wallet.address);
    if (bal < amountIn) { log('insufficient sUSDT balance — skip'); return; }
    r = await executeSwap(ctx, { tokenIn: TESTNET.sUSDT, amountIn });
    units = BigInt(r.amountOut); // sWETH raw received
    entryPrice = notional / (Number(units) / 1e18);
  } else {
    units = BigInt(Math.round((notional / price) * 1e18)); // sWETH raw to sell
    const bal = await ctx.tokens[TESTNET.sWETH].balanceOf(ctx.wallet.address);
    if (bal < units) { log('insufficient sWETH balance — skip'); return; }
    r = await executeSwap(ctx, { tokenIn: TESTNET.sWETH, amountIn: units });
    entryPrice = (Number(r.amountOut) / 1e6) / (Number(units) / 1e18);
  }
  agentTxs.push(r.txHash);
  portfolio.open(ASSET, decision.action, entryPrice, notional);
  portfolio.execUnits = units.toString();
  portfolio.save();
  log(
    `OPEN ${decision.action} $${notional} @ ${entryPrice.toFixed(2)} (score ${decision.score.toFixed(2)}) | tx ${r.txHash} | ${r.explorer}`
  );
}

log(
  `agent start | poll ${POLL_SEC}s | duration ${DURATION_SEC || '∞'}s | fair ${FAIR_PRICE} | ` +
    `momentum window ${MOMENTUM_WINDOW_MIN} min | state ${STATE_FILE}`
);
await seedFills();
const startedAt = Date.now();
let polls = 0;

while (!stopped) {
  polls += 1;
  try {
    await refreshFills();
    const state = await getPoolState(ctx);
    const price = state.price;
    const tvlUsd =
      (Number(state.balances.sWETH) / 1e18) * price + Number(state.balances.sUSDT) / 1e6;
    const lastFill = fillsCache[fillsCache.length - 1];
    const minutesSinceTrade = lastFill
      ? (Date.now() - new Date(lastFill.timestamp).getTime()) / 60000
      : Infinity;
    const windowFills = fillsCache.filter(
      (f) => Date.now() - new Date(f.timestamp).getTime() <= MOMENTUM_WINDOW_MIN * 60000
    );
    const snapshot = { poolPrice: price, fairPrice: FAIR_PRICE, fills: windowFills, minutesSinceTrade, tvlUsd };
    log(
      `poll #${polls} | price ${price.toFixed(2)} | premium ${(((price - FAIR_PRICE) / FAIR_PRICE) * 10000).toFixed(0)} bps | ` +
        `TVL $${Math.round(tvlUsd)} | last trade ${Number.isFinite(minutesSinceTrade) ? minutesSinceTrade.toFixed(1) + ' min ago' : 'never'} | fills in window ${windowFills.length}`
    );

    // 1) Exits first — stop-loss / take-profit are never optional.
    const exits = checkExits(portfolio.positions, { [ASSET]: price });
    for (const exit of exits) {
      if (exit.asset === ASSET) await closePosition(exit, price);
    }

    // 2) Entries — one position per asset; the signal engine decides.
    if (!portfolio.positions[ASSET]) {
      const decision = decide(snapshot);
      log(`decision: ${decision.action} (score ${decision.score.toFixed(2)}) — ${decision.reasons.join('; ')}`);
      if (decision.action !== 'HOLD') await openPosition(decision, price);
    } else {
      const p = portfolio.positions[ASSET];
      log(`holding ${p.side} $${p.notionalUsd} @ ${p.entryPrice.toFixed(2)} — monitoring exits`);
    }
    portfolio.save();
  } catch (e) {
    log(`poll error: ${e.message}`);
  }

  if (DURATION_SEC && Date.now() - startedAt >= DURATION_SEC * 1000) break;
  if (portfolio.halted) { log('kill-switch on — stopping'); break; }
  await new Promise((r) => setTimeout(r, POLL_SEC * 1000));
}

const finalState = await getPoolState(ctx);
log(`agent stop after ${polls} polls | final price ${finalState.price.toFixed(2)}`);
log(portfolio.summary({ [ASSET]: finalState.price }));
log(`agent-executed txs (${agentTxs.length}): ${agentTxs.join(', ') || 'none'}`);
log('AGENT_DONE');
