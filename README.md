# LP Lens — Solana LP position planner

LP Lens helps liquidity providers on Solana DEXes (Raydium, Orca, Meteora and
others) size up a position **before** depositing: it replays real pool history
and shows estimated fee income against impermanent loss, with the risk made
visible.

Built for the **Long Tail** hackathon (CoinGecko API × Superteam, Dec 1–15
2026), Trading & Financial Markets track.

## What it does

- Search any Solana pool or token (21,000+ coins, 51M+ onchain tokens covered
  by CoinGecko).
- For a pool, shows 7 / 30 / 90-day replays:
  - estimated **fees earned** (average daily volume × fee tier ÷ TVL),
  - **impermanent loss** from the real price path, including the worst IL an
    LP would have felt mid-window,
  - **net return**, fee APR estimate, and annualized volatility.
- Position simulator: enter a USD amount and replay the window on it, versus a
  50/50 HODL reference.
- Pool comparison: other pools for the same base token, ranked by volume/TVL
  and estimated fee APR, so you can pick the better venue for the same pair.

IL figures assume a full-range constant-product (x·y=k) position. The numbers
must be right and the risk visible — the tool does not promise profits.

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
