# HSK Sentinel — AI Agent Trading on HSKSwap

**Event:** HSK Chain Horizon Hackathon · Seoul — Track 1: AI Agent Trading
**Submission deadline:** 2026-12-03 12:00 CST (13:00 KST) · **Demo Day:** 2026-12-05, Seoul
**Prize (Track 1):** $6,000 USDT (1st $3,000 / 2nd $2,000 / 3rd $1,000).
Winners must deploy on HSK Chain mainnet to claim the prize (after winning only —
nothing here touches mainnet, spends money, or holds a private key).

## What it is

An AI trading agent for HSKSwap (a Uniswap V3 fork on HSK Chain) that:

1. **Monitors** the three real HSKSwap pools — WETH/USDT, WBTC/USDT, WHSK/USDT —
   plus pool activity (recent swaps, freshness).
2. **Analyzes on-chain data** into one explainable number: the pool-vs-exchange
   premium (basis points), gated by momentum, freshness, and liquidity.
3. **Executes** on testnet via the V3 `SwapRouter02` — live and verified
   (see Testnet evidence below) — only when the premium clears twice the
   round-trip cost, with hard risk limits enforced before every order.
4. **Talks**: a chat interface shows positions and P&L live and lets the user
   change size / risk appetite / target assets (`node src/chat.mjs`).

**Status (2026-11-30): all core components are built and exercised on HSK
testnet with real transactions** — mock pool deployed, executor validated in
both directions, and a full agent run (38 poll rounds) that opened a position
on a premium signal and later exited it by automatic stop-loss. Evidence
links are in the Testnet evidence section below; nothing here claims the
strategy is profitable — the measured run's realized P&L was **−$1.98** (the
stop-loss doing its job), reported as-is.

## Architecture

```
                ┌──────────────────────────────┐
                │  Fair value: Gate.io tickers │  (keyless public API)
                │  (+ HashKey Global, Day 1)   │
                └──────────────┬───────────────┘
                               ▼
┌────────────┐   ┌───────────────────────┐   ┌──────────────────┐
│ HSKSwap    │──▶│  Signal engine        │──▶│  Risk manager    │
│ V3 pools   │   │  src/signals.mjs      │   │  src/risk.mjs    │
│ (slot0/    │   │  premium + momentum + │   │  caps, stop-loss │
│  TWAP via  │   │  freshness gates      │   │  daily halt,     │
│  RPC;      │   └───────────┬───────────┘   │  cooldown        │
│  balances/ │               ▼               └────────┬─────────┘
│  transfers │   ┌───────────────────────┐            ▼
│  via       │   │  Paper portfolio      │   ┌──────────────────┐
│  Blockscout│   │  src/portfolio.mjs    │──▶│  Executor ✅     │
│  REST)     │   │  positions, P&L, log  │   │  testnet swaps   │
└────────────┘   └───────────┬───────────┘   │  via SwapRouter02│
                             ▼               └──────────────────┘
                ┌───────────────────────┐
                │  Chat  src/chat.mjs   │
                │  status / why / set / │
                │  pause / resume       │
                └───────────────────────┘
```

**Design decisions (and why):**

- **Deterministic signals, LLM as explainer, not calculator.** The numbers are
  pure functions (`src/signals.mjs`); the same snapshot always yields the same
  signal, so every trade is auditable. A fellow team trading these exact pools
  (Avow, public record) measured 100–445 bps pool-vs-exchange gaps — but also
  found one-sided strategies *lose* after the 0.30% fee + gas. So we only trade
  premiums above 120 bps (2× round-trip cost) and size tiny. The LLM words the
  reasoning and triages; it never does price arithmetic.
- **Two data paths.** Primary: direct RPC reads (`slot0`, TWAP, liquidity) via
  ethers v6. Fallback (works anywhere, no RPC needed): Blockscout v2 REST —
  pool balances + recent transfers. The demo runs on the fallback today.
- **Paper-graded, then executed.** Every proposed trade is graded in
  `src/portfolio.mjs` and mirrored 1:1 by the executor onto testnet swaps.
  The executor (`src/executor.mjs`) quotes with the exact single-range V3
  formula, sets `amountOutMinimum = quote × (1 − 120 bps)`, and measures
  fills by balance delta rather than trusting router return values.
- **Risk as code, not policy.** Caps, stop-loss (1.5%), take-profit (3%),
  daily-loss halt ($30), 10 trades/day, 60-min post-stop cooldown — all
  enforced in `src/risk.mjs` before the executor is called, and all observed
  firing in the 2026-11-30 testnet run (stop-loss exit + cooldown rejection
  of a fresh BUY signal). A vault contract mirroring the same limits
  on-chain remains a stretch goal, not part of this submission.
- **token-radar reuse: pattern, not model.** Our token-radar (pre-token implied
  value, DeFiLlama) answers a different question and is *not* reused as a
  signal here. What carries over is its discipline: explainable scoring from
  verifiable public data, snapshot-in/snapshot-out, no keys, `--live`/`--mock`
  modes. The demo mirrors that shape deliberately.

## Verified resources (all checked 2026-11-27)

| Item | Value | Source |
|---|---|---|
| Chain | HSK Chain, EVM, mainnet chain ID **177**, testnet **133**, 2s blocks | docs.hskchain.net; Chainlink CCIP directory; viem/wagmi chain defs |
| Mainnet RPC | `https://mainnet.hsk.xyz` (+ `https://hashkey.drpc.org`, `https://177.rpc.thirdweb.com`) | chainlist.org registry |
| Testnet RPC | `https://testnet.hsk.xyz` (+ `https://hashkey-testnet.drpc.org`, `https://hashkeychain-testnet.alt.technology`) | chainlist.org |
| Faucet (official) | `https://faucet.hsk.xyz` | docs.hskchain.net → Tools → Faucet |
| Bridge | `https://testnet-bridge.hashkeychain.net` | docs.hskchain.net |
| Explorer | `https://hsk.blockscout.com` (alias `explorer.hsk.xyz`); testnet `https://testnet-explorer.hskchain.net` | chainlist.org; live API checks |
| HSKSwap factory | `0x972cA9D1662F5e029cD18327D29026532E84c742` (canonical UniswapV3Factory, verified) | decoded from a live adapter's constructor args + Blockscout |
| WETH/USDT 0.3% pool | `0xb92b79ed6b370d5cfee2e14b1d0983c258304c16` — ~$84k TVL, price ~$1,718 (27 Nov) | factory `PoolCreated` logs |
| WBTC/USDT 0.3% pool | `0xd9ea2ce468957ba49ccc38c4758ed6ecd561449a` — ~$90k TVL, price ~$60,440 | factory `PoolCreated` logs |
| WHSK/USDT 0.3% pool | `0x4ff515761864e7838b0adb8b5b2b8b7a068905dc` — ~$831k TVL, price ~$0.0793 | factory `PoolCreated` logs |
| Mainnet gas | ~500 gwei (27 Nov) — expensive vs testnet ~1.39 gwei | Blockscout `/stats` |
| Testnet factory (busiest) | `0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0`, 50 pools | testnet Blockscout search + logs |
| Testnet routers | `0xa6914E66690c6794244B5f66a09eAEbf66254237`, `0x46cBccE3c74E95d1761435d52B0b9Abc9e2FEAC0` (SwapRouter02, active) | testnet Blockscout |
| DoraHacks page | https://dorahacks.io/hackathon/hskchainseoul/detail | official event page |
| HSP | Track 2 only. **No public HSP API docs found** (see Risks). Not needed for Track 1. | search 2026-11-27 |

Pool prices above were cross-checked against independent exchange prices
(Gate.io / CoinGecko) within ~1% on 2026-11-27, and recent swaps were observed
live (e.g. WETH/USDT pool, ~$82–100 trades within hours of the check).

## Testnet evidence (all live on HSK testnet, chain 133, 2026-11-30)

Our own mock market on the busiest testnet factory (no official HSKSwap
exists on testnet — see Risks):

| Item | Address |
|---|---|
| Wallet (testnet only) | `0x7372F16F079aB96c0922a3C5f6A6eBe2Ac33D6EE` |
| Factory | `0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0` |
| Pool sWETH/sUSDT (fee 3000, init 1 = 3000) | `0xE0d3f5523422f8B82B26a464c3A454F65a676532` |
| sWETH / sUSDT | `0x655510D2C3fc7eE5d36b5e2e20ab40435f4018a8` / `0xC51A768121D205D7D5783CeD33E1dc004DbfD6e1` |
| Liquidity helper | `0xa128D3762BEdcCAe444D190524597e830aAB3D68` |
| Router (SwapRouter02, factory-verified) | `0xa6914E66690c6794244B5f66a09eAEbf66254237` |

**Executor validation — 3 swaps, both directions, received exactly the
quoted amount every time** (`research/day2_swaps.json`):
[sell 0.05 sWETH → 148.808191 sUSDT](https://testnet-explorer.hskchain.net/tx/0xa659d978dc52ad667ca12bbe5e1182700658cbb953a05398e25e8e19c909bab6) ·
[buy 150 sUSDT → 0.050097 sWETH](https://testnet-explorer.hskchain.net/tx/0x3437ecb3c9d47196bda1abb4387cccaae6a003dddc5bd86ef8f54b22623dec60) ·
[sell 0.05 sWETH → 148.815532 sUSDT](https://testnet-explorer.hskchain.net/tx/0x31e20a085bfdd37b3142c9130bbc9233a365ef7166463d9bd1367a887f79ccf5)

**Agent run — one full decision chain** (`logs/agent-2026-11-30-run1.log`,
38 poll rounds, 8 s interval, fair value = pool anchor 3000 on testnet):

1. Premium −98 bps inside the ±120 bps dead band → **HOLD**.
2. An external displacement sell pushed the pool to −840 bps; the
   **momentum veto blocked the agent for 7 straight rounds** ("don't catch
   a falling knife") even though the premium screamed BUY.
3. Once the displacement fills aged out of the momentum window, the signal
   fired → **real open BUY $35 @ 2759.65**,
   [tx 0x6331…710f4](https://testnet-explorer.hskchain.net/tx/0x63312f32ee9c75397a53c8a3e1ee73cf7eeeb3ac35cd82b1a33142a2166710f4).
4. A second displacement sell drove the position to −5.66%, past the
   −1.5% stop → **automatic stop-loss exit**,
   [tx 0x4899…1ffb](https://testnet-explorer.hskchain.net/tx/0x489967aa11b77dba3cb24f4461edfff58c65b51304cfa2db61d05b177eee1ffb),
   realized P&L **−$1.98**.
5. The signal immediately wanted back in; the risk manager **rejected it
   with the 60-min post-stop cooldown**, and kept rejecting until the run
   ended on schedule.

> **P&L accounting note.** The state file saved by that run
> (`logs/agent-state-2026-11-30.json`) was written before a portfolio
> accounting fix: `open()` did not move cash, so the file's `cashUsd`
> ($1,033.02) overstates equity. The fix is in `src/portfolio.mjs` (cash
> moves at open, settles at close; unit-checked: summary P&L now equals
> day P&L exactly). For the 2026-11-30 run the correct figure is the
> per-trade / day P&L: **−$1.98**. Always cite `dayPnlUsd`, never the old
> file's cash figure.

## Quickstart

```bash
npm install                 # ethers v6 (RPC path); demo needs no deps
node scripts/demo.mjs --live   # real pools + Gate.io fair value -> signal
node scripts/demo.mjs --mock   # canned snapshot, no network
node scripts/rpc_probe.mjs     # check RPC reachability
node src/chat.mjs              # conversational interface
# Testnet (needs the testnet key in ~/.hsk/wallet.json, outside this repo):
node scripts/deploy_mock_pool.mjs   # deploy mock tokens + pool + liquidity
node scripts/executor_swaps.mjs     # 3 validation swaps through the router
node src/agent.mjs --poll-sec 8 --duration-sec 360 --fair-price 3000 \
    --momentum-window-min 2         # the 2026-11-30 evidence run's shape
```

## Milestones to 2026-12-03 12:00 CST

| Day | Date | Goal | Done when… |
|---|---|---|---|
| 0 | 27 Nov | Research + scaffold (this repo) | ✅ demo prints a real live signal; all addresses verified |
| 1 | 28–30 Nov | Testnet wallet/faucet + deploy mock pool | ✅ wallet funded (0.1 tHSK); own pool live on the busiest testnet factory (see evidence) |
| 2 | 30 Nov | Executor: `exactInputSingle` via testnet router, paper→real mapping, first testnet swaps | ✅ 3 validation swaps landed, both directions, received = quoted to the wei |
| 3 | 30 Nov | Agent loop + paper grading vs live prices + stop-loss firing in a live run | ✅ 38-round run: momentum-veto HOLDs → premium open → automatic stop-loss exit → cooldown rejection |
| 4 | 1 Dec | (Stretch — cut if time is short) Vault contract + web chat UI | not in submission scope; CLI chat ships instead |
| 5 | 1–2 Dec | Demo video (3 min), README polish, DoraHacks project page | in progress |
| 6 | 3 Dec AM | Final check, submit before 12:00 CST | submission confirmed on DoraHacks |

## Risks (honest list)

1. **No official HSKSwap on testnet.** The mainnet factory/pools do not exist on
   testnet. Teams are expected to bring their own mock-token pools (Leash and
   Ballast already do). Mitigation: Day 1 deploys our own pool; the agent
   treats "which factory/pool" as config, so mainnet HSKSwap plugs in by
   changing addresses.
2. **RPC reachability was environment-dependent — resolved.** Early checks
   from this sandbox timed out on the official endpoints; since 2026-11-30
   direct JSON-RPC to `https://testnet.hsk.xyz` (chain 133) and the mainnet
   endpoint (chain 177, read-only) works from here, and all testnet
   deployment/execution above went through it. The Blockscout REST fallback
   remains for environments where RPC is blocked.
3. **Pools are thin and quiet.** TVLs ~$84k–$90k (WETH/WBTC) with swaps hours
   apart; WBTC went 225 min without a trade on 27 Nov. Signals will be rare
   and often HOLD — that is correct behavior, but the demo video must show a
   full decision trace, not just "HOLD".
4. **Mainnet gas ~500 gwei.** Real mainnet trades are expensive; the paper
   portfolio assumes testnet gas (~1.39 gwei). Do not extrapolate paper P&L
   to mainnet.
5. **HSP docs not public.** Irrelevant for Track 1, but do not promise any
   Track 2 crossover. If the team later wants HSP, the DoraHacks page points
   to "HSP API documentation" (link target not exposed in page text) and the
   HSP user manual "in the top menu at HashFans" — both unverified.
6. **Competition is real and good.** 15 builds / 86 hackers already (27 Nov),
   including Avow (live on mainnet with graded vaults) and AgentSettle
   (Track 2, mainnet contract deployed). Differentiation: explainable
   deterministic signals + hard on-chain risk limits + full decision audit
   trail — not another black-box LLM trader.
7. **No private keys in this repo, ever.** The testnet-only key lives in
   `~/.hsk/wallet.json` (mode 600) outside this repo; code reads it at
   runtime and never prints it. The wallet address is public and listed in
   the evidence table. There is no mainnet key anywhere in this project.

## Layout

```
config/networks.json   verified chain / DEX / token addresses
src/market.mjs         Blockscout REST reader (balances, transfers, fills)
src/signals.mjs        deterministic signal engine (premium/momentum/gates)
src/risk.mjs           hard risk limits (caps, stop-loss, cooldown)
src/portfolio.mjs      paper portfolio + P&L ledger (mirrors executor 1:1)
src/executor.mjs       testnet executor: exact V3 quotes, SwapRouter02 swaps
src/agent.mjs          agent loop: poll -> decide -> risk gate -> execute
src/chat.mjs           conversational interface (CLI; web UI wraps answer())
scripts/demo.mjs       minimal demo: live pools -> signal
scripts/rpc_probe.mjs  RPC reachability probe
scripts/deploy_mock_pool.mjs  mock tokens + pool + liquidity on testnet
scripts/executor_swaps.mjs    3 validation swaps (evidence in research/)
scripts/derive_pools.mjs  CREATE2 pool derivation (reference; logs are truth)
contracts/             MockERC20 + V3LiquidityHelper (testnet mock market)
logs/                  agent run log + portfolio state (submission evidence)
research/              raw verification artefacts (factory ABI, PoolCreated
                       logs, pool list, demo outputs, swap receipts)
```
