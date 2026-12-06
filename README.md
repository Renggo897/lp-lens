# LP Lens — Solana LP position planner

LP Lens helps liquidity providers on Solana DEXes (Raydium, Orca, Meteora and
others) size up a position **before** depositing: it replays real pool history
and shows estimated fee income against impermanent loss, with the risk made
visible.

Built for the **Long Tail** hackathon (CoinGecko API × Superteam, Dec 1–15
2026), Trading & Financial Markets track.

## Live demo

**https://renggo897.github.io/lp-lens/** — hosted free on GitHub Pages. The
static build talks directly to the free public CoinGecko / GeckoTerminal API
from your browser: no API key, no backend, no cost. Everything works in the
static build except the wallet scan, because free public Solana RPCs reject
direct browser requests now. For the full version (server proxy with your own
CoinGecko key, the wallet scan, and its on-chain Metaplex metadata fallback),
run locally as below.

## What it does

- Search any Solana pool or token (21,000+ coins, 51M+ onchain tokens covered
  by CoinGecko).
- For a pool, shows 7 / 30 / 90-day replays:
  - estimated **fees earned** (average daily volume × fee tier ÷ TVL),
  - **impermanent loss** from the real price path, including the worst IL an
    LP would have felt mid-window,
  - **net return**, fee APR estimate, and annualized volatility.
- Position simulator: enter a USD amount and replay the window on it, versus a
  50/50 HODL reference, plus a **daily yield projection** (fees per day / per
  30 days at the window's fee APR).
- **Pool health**: compares the last 7 daily candles against the prior 7 and
  labels the pool healthy / cooling / dying. Catches the failure mode LPs
  actually get hurt by: volume drying up (fee income collapses) and dead
  pools (multiple zero-volume days).
- **Watchlist with entry marking**: save a pool with its current price, TVL
  and volume as your entry. When you come back, LP Lens shows price and
  estimated IL since entry and raises **exit warnings** when TVL, volume or
  risk flags break down versus your entry. Stored in the browser, no account
  needed.
- **Market movers**: top 5 gainers and losers of the last 24h (global market
  via CoinGecko), each tappable to search that token's Solana pools.
- **Swap cost check**: estimate what a swap of $X pays on this pool — pool
  fee plus price impact from a constant-product depth model (TVL ÷ 2 per
  side). The LP's fee income is the trader's cost; this shows both sides.
- **Risk-profile ranking**: the comparison table re-ranks for three LP
  profiles — conservative (deep TVL, pool age, sane turnover first),
  balanced, and degen (raw fee APR first) — and marks the best pool for the
  chosen profile. Scoring heuristics are transparent in the UI and the code.
- Pool comparison: other pools for the same base token, ranked by volume/TVL
  and estimated fee APR, so you can pick the better venue for the same pair.

- Pool health doubles as the honesty check from the "backtester that factors
  in dead pools" idea: when a replay window contains zero-volume days, the
  simulator says so and warns that fee estimates assume average volume.

IL figures assume a full-range constant-product (x·y=k) position. The numbers
must be right and the risk visible — the tool does not promise profits.

## CLMM range planner, watchlist ranges and wallet scan

- **CLMM range planner** (`/api/pools/:address/range`): pick a price range for a concentrated-liquidity position (Orca Whirlpools, Raydium CLMM, Meteora) and see the capital-efficiency multiplier vs full range, the probability the price exits the range in 7/30 days (estimated from the pool's own volatility), expected days in range, and an honest fee comparison. The same multiplier applies to IL and price sensitivity, and the verdict says when a range is too tight for the pool's volatility.
- **Watchlist exit warnings with ranges**: watch a pool with your CLMM range attached; the exit warning fires when TVL or volume break down vs your entry, a high-risk flag trips, the pool reads dying, or the price leaves your range.
- **Head-to-head compare** (`/api/compare2`): pick any pool from the compare table and pit it against the loaded pool over the same 30d window — TVL, volume, fee APR, net return, IL, worst IL, volatility, break-even, age, health and risk flags scored side by side with an overall verdict.
- **Verdict card (PNG)**: a shareable 1200x630 summary card of the current pool's numbers, generated locally in the browser. The label is derived from the data (fees vs IL, pool health, risk flags), never a buy/sell call.
- **Read-only wallet scan** (`/api/wallet/:address/positions`): paste any Solana address to see public balances and fungible LP tokens with USD values. No wallet connection, no signature, no key, no cost. It uses the free public Solana RPC (override with `SOLANA_RPC`) plus CoinGecko pricing, with on-chain Metaplex metadata as a name fallback. NFT-based CLMM positions (Whirlpools, Raydium CLMM, Meteora DLMM) cannot be read from free public data and are honestly out of scope; the UI links the wallet on Solscan instead.

## Risk flags

Long-tail DEX data includes spam and scam pools, so every pool is screened by
transparent heuristics and labeled in the UI (search results, pool header,
comparison table):

- **danger** — implausible TVL vs volume (≥ $100M TVL with under 2% daily
  turnover): likely fake reserves or a spoofed token. Hidden by default in the
  comparison table behind a "show high-risk pools" toggle.
- **warn** — extreme turnover (vol/TVL > 15×, possible wash trading), dust
  pool (< $5K TVL, easy to manipulate), or a very new pool (< 3 / < 14 days).

Flags are heuristics, not verdicts; the UI says so wherever they appear.

## How CoinGecko API is used

All market data comes from the CoinGecko API's onchain (GeckoTerminal)
endpoints on the `solana` network:

- `GET /search/pools` — pool/token search
- `GET /networks/solana/pools/{address}` — TVL, volume, price, pool metadata
- `GET /networks/solana/pools/{address}/ohlcv/day` — daily OHLCV + volume
  history that drives every fee/IL estimate
- `GET /networks/solana/tokens/{address}/pools` — pool comparison
- `GET /coins/top_gainers_losers` (Pro) or `GET /coins/markets` (public
  fallback) — the 24h market movers panel

With `COINGECKO_API_KEY` set, the server uses the Pro API
(`https://pro-api.coingecko.com/api/v3/onchain`, header `x-cg-pro-api-key`).
Without a key it falls back to the free public GeckoTerminal API
(`https://api.geckoterminal.com/api/v2`) — same data, lower rate limits.
The key is read only on the server and never reaches the browser or the repo.

## How Solana is used

The product is built entirely on **Solana onchain data**: every pool, price
candle, volume figure and token is a Solana DEX market served through
CoinGecko's onchain API (`network=solana`). The planner exists to answer a
Solana-specific LP question on Raydium, Orca and Meteora pools.

## Run it

Requires Node.js 18+. No dependencies to install.

```bash
cp .env.example .env   # optional: add your CoinGecko API key
export COINGECKO_API_KEY=your_key   # or set it in .env via direnv etc.
node server.js
# open http://localhost:3000
```

## Project layout

```
server.js          zero-dependency HTTP server: static UI + /api proxy
src/coingecko.js   CoinGecko client (Pro with key, public fallback)
src/planner.js     IL / fee / volatility math
docs/              web root: reference UI (stub) consuming /api
examples/          real API responses, trimmed, for frontend development
API.md             the backend/frontend contract
```

## Frontend split

The production UI is built separately (by the project owner, with Gemini)
against the API contract in `API.md`. `docs/` holds a functional reference
UI so the backend can be tried end to end: search a pool, read the 7/30/90-day
windows, run the simulator. Replace the files in `docs/` with the production
UI when it is ready; the backend does not change.

## Attribution

Market data provided by [CoinGecko](https://www.coingecko.com/). Estimates are
not financial advice.
