// Signal engine — pure, deterministic, explainable functions.
// No network, no LLM, no randomness: the same snapshot always yields the
// same signal, so every trade can be audited after the fact.
//
// Design note (learned from the field, not from a textbook): a fellow
// hackathon project trading these exact pools (Avow, public record at
// avow.world) measured 100–445 bps pool-vs-exchange gaps that close within
// ~12h, yet found one-sided strategies LOSE after the 0.30% pool fee + gas.
// So the engine only trades a premium that clears *twice* the round-trip
// cost, sizes small, and always carries a stop. The LLM's job is wording
// and triage, never price arithmetic: the numbers below are the law, the
// model only explains them.
//
// Signals (each returns a { score, reason } pair; score in [-1, +1]):
//   1. premium — pool price vs CEX fair value (mean reversion).
//      Positive premium (pool expensive) -> lean SHORT / sell base.
//      Negative premium (pool cheap)   -> lean LONG / buy base.
//   2. momentum — fill-price drift over the recent window.
//   3. freshness — no signal at all when the pool is stale (no swap in 3h)
//      or too thin (implied TVL below the floor).
// The final decision is premium-first: momentum may veto, never initiate.

export const SIGNAL = {
  /** Trade only when |premium| clears 2x the round-trip cost. */
  MIN_PREMIUM_BPS: 120, // 0.30% pool fee each way + gas + buffer
  /** Pools with less implied TVL than this are untradable (slippage). */
  MIN_TVL_USD: 10_000,
  /** No swap in this long -> pool is stale, no signal. */
  STALE_MINUTES: 180,
  /** Momentum window for fill prices. */
  MOMENTUM_WINDOW_MIN: 240,
};

export function premiumBps(poolPrice, fairPrice) {
  if (!poolPrice || !fairPrice || fairPrice <= 0) return null;
  return ((poolPrice - fairPrice) / fairPrice) * 10_000;
}

/** Premium signal: -1 (sell base) .. +1 (buy base). Zero inside the dead band. */
export function premiumSignal(poolPrice, fairPrice, minPremiumBps = SIGNAL.MIN_PREMIUM_BPS) {
  const prem = premiumBps(poolPrice, fairPrice);
  if (prem === null) return { score: 0, reason: 'no fair value', premiumBps: null };
  if (Math.abs(prem) < minPremiumBps) {
    return { score: 0, reason: `premium ${prem.toFixed(0)} bps inside dead band ±${minPremiumBps}`, premiumBps: prem };
  }
  // Scale: 120 bps -> 0.5, 400+ bps -> 1.0. Sign: pool cheap -> buy (+1).
  const strength = Math.min(1, Math.abs(prem) / 400);
  const score = (prem < 0 ? 1 : -1) * (0.5 + 0.5 * strength);
  return {
    score,
    reason: `pool ${prem > 0 ? 'expensive' : 'cheap'} by ${Math.abs(prem).toFixed(0)} bps vs fair value`,
    premiumBps: prem,
  };
}

/** Momentum signal from fill prices within the window. */
export function momentumSignal(fills, windowMin = SIGNAL.MOMENTUM_WINDOW_MIN) {
  if (!fills || fills.length < 2) return { score: 0, reason: 'fewer than 2 fills in window' };
  const now = new Date(fills[fills.length - 1].timestamp);
  const recent = fills.filter((f) => now - new Date(f.timestamp) <= windowMin * 60000);
  if (recent.length < 2) return { score: 0, reason: 'fewer than 2 fills in window' };
  const first = recent[0].price;
  const last = recent[recent.length - 1].price;
  if (!first || first <= 0) return { score: 0, reason: 'bad first price' };
  const driftBps = ((last - first) / first) * 10_000;
  const score = Math.max(-1, Math.min(1, driftBps / 200));
  return { score, reason: `fill-price drift ${driftBps.toFixed(0)} bps over ${recent.length} fills`, driftBps };
}

/** Freshness / liquidity gate: returns a veto reason or null (pass). */
export function freshnessGate({ minutesSinceTrade, tvlUsd }) {
  if (!Number.isFinite(minutesSinceTrade) || minutesSinceTrade > SIGNAL.STALE_MINUTES) {
    return `stale pool: no swap in ${Number.isFinite(minutesSinceTrade) ? minutesSinceTrade.toFixed(0) : '∞'} min`;
  }
  if (tvlUsd !== null && tvlUsd !== undefined && tvlUsd < SIGNAL.MIN_TVL_USD) {
    return `too thin: implied TVL $${Math.round(tvlUsd)} < $${SIGNAL.MIN_TVL_USD}`;
  }
  return null;
}

/**
 * Combine into one decision.
 *   snapshot: { poolPrice, fairPrice, fills, minutesSinceTrade, tvlUsd }
 * Returns { action: 'BUY'|'SELL'|'HOLD', score, reasons[] }.
 * HOLD unless premium clears the dead band AND no gate vetoes AND momentum
 * does not contradict the premium direction.
 */
export function decide(snapshot) {
  const reasons = [];
  const veto = freshnessGate(snapshot);
  if (veto) return { action: 'HOLD', score: 0, reasons: [`veto: ${veto}`] };

  const prem = premiumSignal(snapshot.poolPrice, snapshot.fairPrice);
  reasons.push(prem.reason);
  if (prem.score === 0) return { action: 'HOLD', score: 0, reasons };

  const mom = momentumSignal(snapshot.fills);
  reasons.push(`momentum: ${mom.reason}`);
  // Momentum may veto a premium trade, never initiate one.
  if (Math.sign(mom.score) !== 0 && Math.sign(mom.score) !== Math.sign(prem.score)) {
    reasons.push('veto: momentum contradicts premium');
    return { action: 'HOLD', score: 0, reasons };
  }

  const score = prem.score * 0.7 + mom.score * 0.3;
  return { action: score > 0 ? 'BUY' : 'SELL', score, reasons };
}
