// Conversational interface — the chat front-end the track requires.
// Minimal on purpose for the scaffold: a readline CLI that answers the four
// questions the judges will ask it (positions, P&L, why, change settings).
// A web UI can wrap the same `answer()` function on Day 4.
//
//   $ node src/chat.mjs
//   > status            -> portfolio value, P&L, open positions
//   > positions         -> open positions with entry vs live price
//   > pnl               -> total + day P&L
//   > why WETH          -> last signal + reasons for that asset
//   > set size 50       -> max trade notional $50 (risk cap, <= $100)
//   > set maxloss 20    -> daily loss limit $20
//   > pause / resume    -> kill-switch
//   > help / quit
import * as readline from 'node:readline';
import { RISK } from './risk.mjs';
import { PaperPortfolio } from './portfolio.mjs';

export function makeChat({ portfolio, pricesFn, lastSignals }) {
  const state = { maxTradeUsd: RISK.MAX_TRADE_USD, dailyLossUsd: RISK.DAILY_LOSS_LIMIT_USD };

  function answer(input) {
    const [cmd, ...rest] = input.trim().split(/\s+/);
    const arg = rest.join(' ');
    switch ((cmd ?? '').toLowerCase()) {
      case 'status':
      case 'positions':
      case 'pnl': {
        const prices = pricesFn();
        return portfolio.summary(prices);
      }
      case 'why': {
        const asset = (arg || '').toUpperCase();
        const s = lastSignals[asset];
        if (!s) return `No signal recorded yet for ${asset || '(?)'}. Traded assets: WETH, WBTC, WHSK.`;
        return `${asset}: ${s.action} (score ${s.score.toFixed(2)})\n  - ${s.reasons.join('\n  - ')}`;
      }
      case 'set': {
        const [key, val] = rest;
        const n = Number(val);
        if (key === 'size' && Number.isFinite(n) && n > 0 && n <= RISK.MAX_TRADE_USD) {
          state.maxTradeUsd = n;
          return `Max trade size set to $${n}. (Hard cap $${RISK.MAX_TRADE_USD} — cannot be raised above it.)`;
        }
        if (key === 'maxloss' && Number.isFinite(n) && n > 0) {
          state.dailyLossUsd = n;
          return `Daily loss limit set to $${n}. (Trading halts for the day at -$${n}.)`;
        }
        return 'Usage: set size <usd<=100> | set maxloss <usd>';
      }
      case 'pause':
        portfolio.halted = true;
        portfolio.save();
        return 'Paused. No new trades will open; open positions are still monitored for stop-loss.';
      case 'resume':
        portfolio.halted = false;
        portfolio.save();
        return 'Resumed.';
      case 'help':
        return 'Commands: status | positions | pnl | why <ASSET> | set size <usd> | set maxloss <usd> | pause | resume | help | quit';
      case 'quit':
      case 'exit':
        return null;
      default:
        return `Unknown command "${cmd}". Type "help".`;
    }
  }

  return { answer, state };
}

// Standalone mode: demo portfolio with no live prices (prices = last close).
if (import.meta.url === `file://${process.argv[1]}`) {
  const portfolio = new PaperPortfolio(1000, new URL('../data/paper.json', import.meta.url).pathname);
  const lastSignals = {};
  const chat = makeChat({ portfolio, pricesFn: () => ({}), lastSignals });
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '> ' });
  console.log('HSK Sentinel — chat. Type "help". (Demo portfolio, no live prices yet.)');
  rl.prompt();
  rl.on('line', (line) => {
    const out = chat.answer(line);
    if (out === null) { rl.close(); return; }
    console.log(out);
    rl.prompt();
  });
}
