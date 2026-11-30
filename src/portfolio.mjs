// Paper portfolio — the agent's own ledger. Paper first: every trade the
// signal engine proposes is recorded here with its entry, and exits are
// graded against live prices. Nothing here touches a chain; the executor
// (Day 3) mirrors these entries 1:1 onto testnet swaps.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class PaperPortfolio {
  constructor(startingUsd = 1000, file = null) {
    this.startingUsd = startingUsd;
    this.cashUsd = startingUsd;
    this.positions = {}; // asset -> { side, entryPrice, notionalUsd, openedAt }
    this.trades = []; // { asset, side, price, notionalUsd, at, kind }
    this.dayPnlUsd = 0;
    this.tradesToday = 0;
    this.lastStopAt = null;
    this.halted = false;
    this.file = file;
    if (file && existsSync(file)) this.load();
  }

  load() {
    const d = JSON.parse(readFileSync(this.file, 'utf8'));
    Object.assign(this, d);
  }

  save() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this, null, 2));
  }

  /** Mark-to-market value of all positions at `prices` { asset: price }. */
  value(prices) {
    let total = this.cashUsd;
    for (const [asset, p] of Object.entries(this.positions)) {
      const px = prices[asset];
      if (!px) continue;
      const units = p.notionalUsd / p.entryPrice;
      // Cash already moved at open() (BUY spent it, SELL received the
      // short-sale proceeds), so a position contributes only its current
      // signed market value.
      total += units * px * (p.side === 'BUY' ? 1 : -1);
    }
    return total;
  }

  pnlUsd(prices) {
    return this.value(prices) - this.startingUsd;
  }

  open(asset, side, price, notionalUsd) {
    const now = new Date().toISOString();
    // Cash actually moves at open: a BUY spends the notional, a SELL
    // (short) receives it as sale proceeds. close() settles against this,
    // so summary P&L and dayPnlUsd always agree.
    this.cashUsd += side === 'BUY' ? -notionalUsd : notionalUsd;
    this.positions[asset] = { side, entryPrice: price, notionalUsd, openedAt: now };
    this.trades.push({ asset, side, price, notionalUsd, at: now, kind: 'OPEN' });
    this.tradesToday += 1;
    this.save();
    return this.positions[asset];
  }

  close(asset, price, reason) {
    const pos = this.positions[asset];
    if (!pos) return null;
    const units = pos.notionalUsd / pos.entryPrice;
    const pnl = (price - pos.entryPrice) * units * (pos.side === 'BUY' ? 1 : -1);
    // Settle against the cash moved at open(): a long sells back for
    // notional + pnl; a short buys back for notional - pnl.
    this.cashUsd += pos.side === 'BUY' ? pos.notionalUsd + pnl : pnl - pos.notionalUsd;
    this.dayPnlUsd += pnl;
    if (reason === 'STOP') this.lastStopAt = new Date().toISOString();
    this.trades.push({ asset, side: pos.side === 'BUY' ? 'SELL' : 'BUY', price, notionalUsd: pos.notionalUsd, at: new Date().toISOString(), kind: `CLOSE:${reason}`, pnlUsd: pnl });
    delete this.positions[asset];
    this.save();
    return { pnlUsd: pnl, reason };
  }

  summary(prices) {
    const lines = [];
    lines.push(`cash $${this.cashUsd.toFixed(2)} | value $${this.value(prices).toFixed(2)} | P&L $${this.pnlUsd(prices).toFixed(2)} (${((this.pnlUsd(prices) / this.startingUsd) * 100).toFixed(2)}%)`);
    lines.push(`day P&L $${this.dayPnlUsd.toFixed(2)} | trades today ${this.tradesToday} | halted: ${this.halted}`);
    for (const [asset, p] of Object.entries(this.positions)) {
      const px = prices[asset];
      const pnlPct = px ? (((px - p.entryPrice) / p.entryPrice) * 100 * (p.side === 'BUY' ? 1 : -1)) : null;
      lines.push(`  ${asset} ${p.side} $${p.notionalUsd} @ ${p.entryPrice} -> ${px ?? '?'} (${pnlPct === null ? '?' : pnlPct.toFixed(2) + '%'}) opened ${p.openedAt}`);
    }
    if (!Object.keys(this.positions).length) lines.push('  (no open positions)');
    return lines.join('\n');
  }
}
