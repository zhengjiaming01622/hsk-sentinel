// Day 1: deploy mock tokens + create + initialize + fund our own Uniswap V3
// pool on HSK **testnet** (chainId 133) via the busiest community factory.
//
// Wallet: ~/.hsk/wallet.json (testnet-only key; never printed, never in repo).
// Needs tHSK for gas — get it from https://faucet.hsk.xyz (reCAPTCHA-gated web
// UI; see 进度.md). If the balance is too low this script exits with
// INSUFFICIENT_FUNDS before sending anything.
//
// Run: node scripts/deploy_mock_pool.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import {
  getSqrtRatioAtTick,
  getLiquidityForAmounts,
  sqrtPriceX96FromRatio,
} from './v3math.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RPC = 'https://testnet.hsk.xyz';
const FACTORY = '0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0';
const FEE = 3000;
const TICK_LOWER = -887220; // full range for tick spacing 60
const TICK_UPPER = 887220;
const PRICE_USDT_PER_WETH = 3000n; // mock price: 1 sWETH = 3000 sUSDT

const walletFile = path.join(process.env.HOME, '.hsk', 'wallet.json');
const { privateKey } = JSON.parse(fs.readFileSync(walletFile, 'utf8'));

const provider = new ethers.JsonRpcProvider(RPC, 133, { staticNetwork: true });
const wallet = new ethers.Wallet(privateKey, provider);

const balance = await provider.getBalance(wallet.address);
console.log('wallet:', wallet.address);
console.log('tHSK balance:', ethers.formatEther(balance));
if (balance < ethers.parseEther('0.02')) {
  console.log('INSUFFICIENT_FUNDS: top up from https://faucet.hsk.xyz first.');
  process.exit(2);
}

const load = (n) =>
  JSON.parse(fs.readFileSync(path.join(root, 'contracts', 'out', `${n}.json`), 'utf8'));
const erc20Artifact = load('MockERC20');
const helperArtifact = load('V3LiquidityHelper');

const txs = {};
async function deploy(artifact, args, label) {
  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, wallet);
  const c = await factory.deploy(...args);
  await c.waitForDeployment();
  const addr = await c.getAddress();
  txs[label] = c.deploymentTransaction().hash;
  console.log(label, 'deployed:', addr, 'tx:', txs[label]);
  return c;
}

// 1) Mock tokens
const sWETH = await deploy(erc20Artifact, ['Sentinel Wrapped Ether', 'sWETH', 18], 'sWETH');
const sUSDT = await deploy(erc20Artifact, ['Sentinel USD Tether', 'sUSDT', 6], 'sUSDT');
const sWETHaddr = await sWETH.getAddress();
const sUSDTaddr = await sUSDT.getAddress();

await (await sWETH.mint(wallet.address, ethers.parseEther('1000'))).wait();
await (await sUSDT.mint(wallet.address, 3000000n * 10n ** 6n)).wait();
console.log('minted 1000 sWETH + 3,000,000 sUSDT to wallet');

// 2) Create pool on the busiest testnet factory
const factoryAbi = [
  'function createPool(address,address,uint24) returns (address)',
  'function getPool(address,address,uint24) view returns (address)',
];
const factory = new ethers.Contract(FACTORY, factoryAbi, wallet);
let poolAddr = await factory.getPool(sWETHaddr, sUSDTaddr, FEE);
if (poolAddr === ethers.ZeroAddress) {
  const tx = await factory.createPool(sWETHaddr, sUSDTaddr, FEE);
  const rc = await tx.wait();
  txs.createPool = rc.hash;
  poolAddr = await factory.getPool(sWETHaddr, sUSDTaddr, FEE);
  console.log('pool created:', poolAddr, 'tx:', rc.hash);
} else {
  console.log('pool already exists:', poolAddr);
}

const poolAbi = [
  'function initialize(uint160)',
  'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint32, bool unlocked)',
  'function liquidity() view returns (uint128)',
  'function token0() view returns (address)',
  'function token1() view returns (address)',
];
const pool = new ethers.Contract(poolAddr, poolAbi, wallet);
const token0 = await pool.token0();
const token1 = await pool.token1();
console.log('pool token0:', token0, 'token1:', token1);

// 3) Initialize price: 1 sWETH = 3000 sUSDT
const slot0 = await pool.slot0();
if (slot0.sqrtPriceX96 === 0n) {
  const rawPerWeth = PRICE_USDT_PER_WETH * 10n ** 6n; // sUSDT raw units per 1 sWETH
  const rawWeth = 10n ** 18n;
  const [num, den] =
    token0.toLowerCase() === sWETHaddr.toLowerCase()
      ? [rawPerWeth, rawWeth] // price = token1(sUSDT) / token0(sWETH)
      : [rawWeth, rawPerWeth]; // price = token1(sWETH) / token0(sUSDT)
  const sqrtPriceX96 = sqrtPriceX96FromRatio(num, den);
  const tx = await pool.initialize(sqrtPriceX96);
  const rc = await tx.wait();
  txs.initialize = rc.hash;
  console.log('pool initialized, sqrtPriceX96:', sqrtPriceX96.toString(), 'tx:', rc.hash);
} else {
  console.log('pool already initialized, sqrtPriceX96:', slot0.sqrtPriceX96.toString());
}

// 4) Add full-range liquidity via the helper (no NPM exists for this factory)
const helper = await deploy(helperArtifact, [], 'helper');
const helperAddr = await helper.getAddress();

const desiredWeth = ethers.parseEther('10'); // 10 sWETH
const desiredUsdt = 30000n * 10n ** 6n; // 30,000 sUSDT
const [token0Contract, token1Contract, amount0Desired, amount1Desired] =
  token0.toLowerCase() === sWETHaddr.toLowerCase()
    ? [sWETH, sUSDT, desiredWeth, desiredUsdt]
    : [sUSDT, sWETH, desiredUsdt, desiredWeth];

await (await token0Contract.approve(helperAddr, amount0Desired * 2n)).wait();
await (await token1Contract.approve(helperAddr, amount1Desired * 2n)).wait();

const sqrtP = (await pool.slot0()).sqrtPriceX96;
const sqrtA = getSqrtRatioAtTick(TICK_LOWER);
const sqrtB = getSqrtRatioAtTick(TICK_UPPER);
const liquidity = getLiquidityForAmounts(sqrtP, sqrtA, sqrtB, amount0Desired, amount1Desired);
console.log('computed liquidity:', liquidity.toString());

const mintTx = await helper.mint(poolAddr, token0, token1, TICK_LOWER, TICK_UPPER, liquidity);
const mintRc = await mintTx.wait();
txs.mintLiquidity = mintRc.hash;
console.log('liquidity minted, tx:', mintRc.hash);

const finalLiquidity = await pool.liquidity();
const bal0 = await token0Contract.balanceOf(poolAddr);
const bal1 = await token1Contract.balanceOf(poolAddr);
console.log('pool liquidity():', finalLiquidity.toString());
console.log('pool balance token0:', bal0.toString(), 'token1:', bal1.toString());

const result = {
  network: 'HSK testnet (chainId 133)',
  wallet: wallet.address,
  factory: FACTORY,
  fee: FEE,
  sWETH: sWETHaddr,
  sUSDT: sUSDTaddr,
  pool: poolAddr,
  helper: helperAddr,
  liquidity: finalLiquidity.toString(),
  poolBalances: { token0: bal0.toString(), token1: bal1.toString() },
  txs,
  explorer: `https://testnet-explorer.hskchain.net/address/${poolAddr}`,
};
fs.writeFileSync(
  path.join(root, 'research', 'day1_deploy_result.json'),
  JSON.stringify(result, null, 2)
);
console.log(JSON.stringify(result, null, 2));
console.log('DEPLOY_DONE');
