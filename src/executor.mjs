// Executor — real testnet swaps against our own mock pool via SwapRouter02.
//
// Day 2 deliverable. Everything here is HSK **testnet** (chainId 133) only:
// the wallet is the testnet-only key in ~/.hsk/wallet.json (never printed,
// never in this repo), the tokens are our own mock sWETH/sUSDT, and the pool
// is the one Day 1 deployed on the community testnet factory. No mainnet
// code path exists in this file.
//
// Swap math: the pool's only liquidity position is our full-range one, so
// active liquidity L is constant across the traded range and the exact
// Uniswap V3 single-range formulas below are exact, not approximations.
// amountOutMinimum is derived from that quote minus the risk manager's
// slippage cap (RISK.MAX_SLIPPAGE_BPS), so an unexpectedly bad fill reverts
// on-chain instead of filling.
import fs from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';
import { RISK } from './risk.mjs';

export const TESTNET = {
  rpc: 'https://testnet.hsk.xyz',
  chainId: 133,
  factory: '0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0',
  router: '0xa6914E66690c6794244B5f66a09eAEbf66254237',
  pool: '0xE0d3f5523422f8B82B26a464c3A454F65a676532',
  sWETH: '0x655510D2C3fc7eE5d36b5e2e20ab40435f4018a8',
  sUSDT: '0xC51A768121D205D7D5783CeD33E1dc004DbfD6e1',
  fee: 3000,
  explorer: 'https://testnet-explorer.hskchain.net',
};

const ERC20_ABI = [
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
];
const POOL_ABI = [
  'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint32 feeProtocol, bool unlocked)',
  'function liquidity() view returns (uint128)',
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)',
];
const ROUTER_ABI = [
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96)) payable returns (uint256 amountOut)',
];

const Q96 = 2n ** 96n;

export function connect() {
  const walletFile = path.join(process.env.HOME, '.hsk', 'wallet.json');
  const { privateKey } = JSON.parse(fs.readFileSync(walletFile, 'utf8'));
  const provider = new ethers.JsonRpcProvider(TESTNET.rpc, TESTNET.chainId, { staticNetwork: true });
  const wallet = new ethers.Wallet(privateKey, provider);
  return {
    provider,
    wallet,
    pool: new ethers.Contract(TESTNET.pool, POOL_ABI, wallet),
    router: new ethers.Contract(TESTNET.router, ROUTER_ABI, wallet),
    tokens: {
      [TESTNET.sWETH]: new ethers.Contract(TESTNET.sWETH, ERC20_ABI, wallet),
      [TESTNET.sUSDT]: new ethers.Contract(TESTNET.sUSDT, ERC20_ABI, wallet),
    },
  };
}

/** Human price of token0 in token1 (sUSDT per sWETH) from a sqrtPriceX96. */
export function priceFromSqrt(sqrtPriceX96, dec0 = 18, dec1 = 6) {
  const ratio = Number(sqrtPriceX96) / Number(Q96);
  return ratio * ratio * 10 ** (dec0 - dec1);
}

async function withRetry(fn, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
  }
  throw last;
}

export async function getPoolState(ctx) {
  const [slot0, liquidity, bal0, bal1] = await withRetry(() =>
    Promise.all([
      ctx.pool.slot0(),
      ctx.pool.liquidity(),
      ctx.tokens[TESTNET.sWETH].balanceOf(TESTNET.pool),
      ctx.tokens[TESTNET.sUSDT].balanceOf(TESTNET.pool),
    ])
  );
  // token0 = sWETH, token1 = sUSDT (verified at deploy time, Day 1).
  return {
    sqrtPriceX96: slot0.sqrtPriceX96,
    tick: Number(slot0.tick),
    liquidity,
    price: priceFromSqrt(slot0.sqrtPriceX96),
    balances: { sWETH: bal0, sUSDT: bal1 },
  };
}

/**
 * Exact V3 quote for a single-range (constant-L) pool.
 * token0In: true when selling token0 (sWETH) for token1 (sUSDT).
 */
export function quoteExactIn({ sqrtPriceX96, liquidity }, token0In, amountIn, fee = TESTNET.fee) {
  const amtLessFee = (amountIn * BigInt(1_000_000 - fee)) / 1_000_000n;
  const L = liquidity;
  const s = sqrtPriceX96;
  if (token0In) {
    const sNext = (L * Q96 * s) / (L * Q96 + amtLessFee * s);
    return (L * (s - sNext)) / Q96;
  }
  const sNext = s + (amtLessFee * Q96) / L;
  return (L * Q96 * (sNext - s)) / (s * sNext);
}

/**
 * Execute one exactInputSingle swap. Returns full evidence for the log:
 * hashes, actual vs expected amounts (actual measured by balance delta,
 * not by trusting the router's return value), prices before/after.
 */
export async function executeSwap(ctx, { tokenIn, amountIn, slippageBps = RISK.MAX_SLIPPAGE_BPS }) {
  const tokenOut = tokenIn === TESTNET.sWETH ? TESTNET.sUSDT : TESTNET.sWETH;
  const inContract = ctx.tokens[tokenIn];
  const outContract = ctx.tokens[tokenOut];

  const before = await getPoolState(ctx);
  const expected = quoteExactIn(before, tokenIn === TESTNET.sWETH, amountIn);
  const minOut = (expected * BigInt(10_000 - slippageBps)) / 10_000n;
  if (expected <= 0n) throw new Error('quote is zero — refusing to swap');

  const allowance = await inContract.allowance(ctx.wallet.address, TESTNET.router);
  if (allowance < amountIn) {
    const atx = await inContract.approve(TESTNET.router, amountIn * 10n);
    await atx.wait();
  }

  const balBefore = await outContract.balanceOf(ctx.wallet.address);
  const tx = await ctx.router.exactInputSingle([
    tokenIn,
    tokenOut,
    TESTNET.fee,
    ctx.wallet.address,
    amountIn,
    minOut,
    0n,
  ]);
  const rc = await tx.wait();
  if (rc.status !== 1) throw new Error(`swap tx reverted: ${rc.hash}`);
  const balAfter = await outContract.balanceOf(ctx.wallet.address);
  const after = await getPoolState(ctx);

  return {
    txHash: rc.hash,
    explorer: `${TESTNET.explorer}/tx/${rc.hash}`,
    blockNumber: rc.blockNumber,
    tokenIn,
    tokenOut,
    amountIn: amountIn.toString(),
    amountOut: (balAfter - balBefore).toString(),
    expectedOut: expected.toString(),
    minOut: minOut.toString(),
    slippageBps,
    priceBefore: before.price,
    priceAfter: after.price,
    gasUsed: rc.gasUsed.toString(),
  };
}

/** Recent pool Swap events as signal-engine fills: [{ timestamp, price, txHash }]. */
export async function getRecentSwaps(ctx, fromBlock, toBlock = 'latest') {
  const events = await withRetry(() => ctx.pool.queryFilter(ctx.pool.filters.Swap(), fromBlock, toBlock));
  const fills = [];
  const blockTs = new Map();
  for (const ev of events) {
    if (!blockTs.has(ev.blockNumber)) {
      const b = await withRetry(() => ctx.provider.getBlock(ev.blockNumber));
      blockTs.set(ev.blockNumber, b.timestamp);
    }
    fills.push({
      timestamp: new Date(blockTs.get(ev.blockNumber) * 1000).toISOString(),
      price: priceFromSqrt(ev.args.sqrtPriceX96),
      amount0: ev.args.amount0.toString(),
      amount1: ev.args.amount1.toString(),
      txHash: ev.transactionHash,
      blockNumber: ev.blockNumber,
    });
  }
  return fills;
}
