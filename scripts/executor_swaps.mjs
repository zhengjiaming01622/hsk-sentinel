// Day 2: executor validation — real testnet swaps through SwapRouter02
// against our own mock pool, in both directions.
//
//   node scripts/executor_swaps.mjs                  -> 3 validation swaps
//   node scripts/executor_swaps.mjs --displace-sell 0.4   -> one sWETH->sUSDT swap
//   node scripts/executor_swaps.mjs --displace-buy 1500   -> one sUSDT->sWETH swap
//        (displace modes exist so a scenario driver can move the pool price
//         while the agent loop watches; they use the same executor + caps)
//
// Evidence is appended to research/day2_swaps.json. Testnet only.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { connect, getPoolState, executeSwap, TESTNET } from '../src/executor.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outFile = path.join(root, 'research', 'day2_swaps.json');

function record(entry) {
  let all = [];
  if (fs.existsSync(outFile)) all = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  all.push({ at: new Date().toISOString(), ...entry });
  fs.writeFileSync(outFile, JSON.stringify(all, null, 2));
}

const ctx = connect();
const state = await getPoolState(ctx);
console.log('pool price (sUSDT per sWETH):', state.price.toFixed(4));
console.log('pool liquidity:', state.liquidity.toString());
const tHSK = await ctx.provider.getBalance(ctx.wallet.address);
console.log('wallet tHSK:', ethers.formatEther(tHSK));

const args = process.argv.slice(2);

async function one(label, tokenIn, amountIn) {
  const r = await executeSwap(ctx, { tokenIn, amountIn });
  console.log(
    `${label}: ${r.txHash}\n  in ${r.amountIn} -> out ${r.amountOut} (expected ${r.expectedOut}, min ${r.minOut})\n` +
      `  price ${r.priceBefore.toFixed(4)} -> ${r.priceAfter.toFixed(4)} | gas ${r.gasUsed} | block ${r.blockNumber}\n  ${r.explorer}`
  );
  record({ label, ...r });
  return r;
}

if (args[0] === '--displace-sell') {
  await one('displace-sell', TESTNET.sWETH, ethers.parseEther(args[1]));
} else if (args[0] === '--displace-buy') {
  await one('displace-buy', TESTNET.sUSDT, BigInt(Math.round(Number(args[1]) * 1e6)));
} else {
  // Validation set: both directions, small amounts, each inside the
  // risk manager's 120 bps slippage cap (enforced on-chain via minOut).
  await one('validate-1 sell sWETH->sUSDT', TESTNET.sWETH, ethers.parseEther('0.05'));
  await one('validate-2 buy sUSDT->sWETH', TESTNET.sUSDT, 150n * 10n ** 6n);
  await one('validate-3 sell sWETH->sUSDT', TESTNET.sWETH, ethers.parseEther('0.05'));
  const end = await getPoolState(ctx);
  console.log('final pool price:', end.price.toFixed(4));
}
console.log('SWAPS_DONE');
