# LP Lens API contract

The backend (`server.js`) serves a small JSON API. The frontend (built
separately) only needs these endpoints. All responses are JSON. Errors look
like `{"error": "message"}` with a non-200 status.

Base URL in development: `http://localhost:3000`. Same origin as the frontend,
so no CORS concerns. Start the backend with `node server.js`.

---

## 1. Search pools

`GET /api/search?q=<text>`

Finds Solana pools by token/pool name or symbol (CoinGecko onchain search).

Response: raw CoinGecko search payload. Use `data[]` (array of pools). The
fields the reference UI reads per pool:

```json
{
  "attributes": {
    "name": "SOL / USDC",
    "address": "Czfq3xZZ...",
    "reserve_in_usd": "14001725.68",
    "volume_usd": { "h24": "115175537.33" }
  },
  "relationships": { "dex": { "data": { "id": "orca" } } }
}
```

Example: `examples/search.json` (trimmed to 3 pools).

---

## 2. Pool detail

`GET /api/pools/<poolAddress>`

Raw CoinGecko pool payload (single pool). Rarely needed by the UI directly —
`/analysis` already includes the important fields.

---

## 3. Pool analysis (the core endpoint)

`GET /api/pools/<poolAddress>/analysis?fee=0.0025`

- `fee` (optional, default `0.0025`): pool fee tier as a **fraction**
  (0.0025 = 0.25%). Drives the fee-income estimates.

Response:

```json
{
  "pool": {
    "address": "Czfq3xZZ...",
    "name": "SOL / USDC",
    "dex": "orca",
    "tvlUsd": 14001725.69,
    "volumeH24Usd": 115175537.33,
    "feePct": null,
    "priceChangeH24": 9.665,
    "createdAt": "2026-05-01T00:00:06Z",
    "baseToken": "So11111111111111111111111111111111111111112",
    "quoteToken": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
  },
  "analysis": {
    "tvlUsd": 14001725.69,
    "feeTier": 0.0025,
    "candleCount": 120,
    "windows": {
      "7d":  { "...": "see WindowMetrics below" },
      "30d": { "...": "..." },
      "90d": { "...": "..." }
    },
    "series": [ { "t": 1786233600, "c": 76.05, "v": 38743282.26 } ]
  }
}
```

- `pool.feePct`: the pool's own fee tier in **percent** when CoinGecko knows
  it, otherwise `null` — then the UI should let the user set the fee.
- `analysis.series`: daily candles, oldest first. `t` = unix seconds,
  `c` = close price in USD, `v` = volume USD. For the price chart.

### WindowMetrics (one per window: `7d`, `30d`, `90d`; may be `null`)

| Field | Unit | Meaning |
|---|---|---|
| `days` | days | actual window length |
| `priceStart` / `priceEnd` | USD | pool price at window edges |
| `priceChangePct` | % | price move over the window |
| `ilPct` | % | impermanent loss vs 50/50 HODL (always ≤ 0) |
| `worstIlPct` | % | worst IL felt at any close mid-window |
| `feeAprPct` | % | estimated fee APR (avg daily volume × fee ÷ TVL × 365) |
| `feeReturnPct` | % | estimated fees earned over the window |
| `netReturnPct` | % | `feeReturnPct + ilPct` — the headline number |
| `volAnnPct` | % | annualized volatility of daily closes |
| `avgDailyVolumeUsd` | USD | average daily pool volume in the window |

IL assumes a full-range constant-product (x·y=k) position — the UI must say so
near any IL number.

Example: `examples/analysis.json` (series trimmed).

---

## 4. Compare pools of one token

`GET /api/tokens/<tokenAddress>/pools?fee=0.0025`

Used to compare venues for the same base token (e.g. after loading a pool,
pass its `pool.baseToken`).

```json
{
  "pools": [
    {
      "address": "...",
      "name": "SOL / USDC",
      "dex": "orca",
      "tvlUsd": 14001725.69,
      "volumeH24Usd": 115175537.33,
      "feePct": null,
      "priceChangeH24": 9.665,
      "createdAt": "...",
      "baseToken": "...",
      "quoteToken": "..."
    }
  ],
  "fee": 0.0025
}
```

Up to 10 pools, same summary shape as `pool` in `/analysis`. Clicking one in
the UI = call `/api/pools/<address>/analysis` for it.

Example: `examples/compare.json` (trimmed).

---

## Reference UI

`docs/` contains a working reference frontend that consumes exactly this API.
It is a stub for testing the data flow — the production UI is being built
separately and only has to honor this contract.
