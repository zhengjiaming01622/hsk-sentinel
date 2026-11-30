// Risk manager — hard limits, enforced in code before any trade is sized.
// These are not suggestions: `checkOrder` returns a rejection reason, and
// the executor must refuse to trade when one is returned. A later on-chain
// vault (Day 4, if time) will mirror the same limits so the contract, not
// just the bot, is the final word.
//
// All money figures are USD notional on the paper portfolio.
export const RISK = {
  /** Max notional of one trade. */
  MAX_TRADE_USD: 100,
  /** Max notional held in one asset. */
  MAX_POSITION_USD: 500,
  /** Stop-loss per position, vs its entry price. */
  STOP_LOSS_PCT: 1.5,
  /** Take-profit per position, vs its entry price. */
  TAKE_PROFIT_PCT: 3.0,
  /** Max slippage accepted on a fill (matches the 1.20% bound used by the
   *  most careful team on these pools). */
  MAX_SLIPPAGE_BPS: 120,
  /** Daily loss limit: halt all trading for the rest of the day. */
  DAILY_LOSS_LIMIT_USD: 30,
  /** Max trades per day (keeps gas + fee bleed bounded). */
  MAX_TRADES_PER_DAY: 10,
  /** Cooldown after a stop-loss triggers. */
  STOP_COOLDOWN_MIN: 60,
};

/**
 * @param order { asset, side, notionalUsd }
 * @param state { positions: {asset: {notionalUsd, entryPrice}}, dayPnlUsd,
 *   tradesToday, lastStopAt, halted }
 * @returns null (approved) or a rejection string.
 */
export function checkOrder(order, state, now = new Date()) {
  if (state.halted) return 'halted: kill-switch is on';
  if (state.dayPnlUsd <= -RISK.DAILY_LOSS_LIMIT_USD) {
    return `daily loss limit hit ($${state.dayPnlUsd.toFixed(2)} <= -$${RISK.DAILY_LOSS_LIMIT_USD})`;
  }
  if (state.tradesToday >= RISK.MAX_TRADES_PER_DAY) {
    return `trade budget spent (${state.tradesToday}/${RISK.MAX_TRADES_PER_DAY} today)`;
  }
  if (order.notionalUsd > RISK.MAX_TRADE_USD) {
    return `trade $${order.notionalUsd} exceeds max $${RISK.MAX_TRADE_USD}`;
  }
  const pos = state.positions?.[order.asset];
  const held = pos ? pos.notionalUsd : 0;
  if (order.side === 'BUY' && held + order.notionalUsd > RISK.MAX_POSITION_USD) {
    return `position cap: holding $${held} + $${order.notionalUsd} > $${RISK.MAX_POSITION_USD} in ${order.asset}`;
  }
  if (state.lastStopAt && now - new Date(state.lastStopAt) < RISK.STOP_COOLDOWN_MIN * 60000) {
    return `cooling down after stop-loss (${RISK.STOP_COOLDOWN_MIN} min)`;
  }
  return null;
}

/**
 * Position monitor: given live prices, report exits (stop / take-profit).
 * @param positions { asset: { side, entryPrice, notionalUsd } }
 * @param prices { asset: currentPrice }
 * @returns [{ asset, exit, reason, pnlPct }]
 */
export function checkExits(positions, prices) {
  const exits = [];
  for (const [asset, pos] of Object.entries(positions)) {
    const price = prices[asset];
    if (!price || !pos.entryPrice) continue;
    const pnlPct = ((price - pos.entryPrice) / pos.entryPrice) * 100 * (pos.side === 'BUY' ? 1 : -1);
    if (pnlPct <= -RISK.STOP_LOSS_PCT) {
      exits.push({ asset, exit: 'STOP', reason: `stop-loss at ${pnlPct.toFixed(2)}%`, pnlPct });
    } else if (pnlPct >= RISK.TAKE_PROFIT_PCT) {
      exits.push({ asset, exit: 'TAKE_PROFIT', reason: `take-profit at ${pnlPct.toFixed(2)}%`, pnlPct });
    }
  }
  return exits;
}

/** Position size for a signal: small, fixed, and never above the cap. */
export function sizeFor(signalScore, portfolioUsd) {
  const conviction = Math.min(1, Math.abs(signalScore));
  const usd = Math.min(RISK.MAX_TRADE_USD, portfolioUsd * 0.05 * conviction);
  return Math.max(0, Math.round(usd * 100) / 100);
}
