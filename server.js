// LP Lens - Solana LP position planner.
// Zero-dependency Node server: serves the static UI and proxies CoinGecko
// onchain (GeckoTerminal) API calls so the API key stays server-side.
//
// Run:  COINGECKO_API_KEY=your_key node server.js
//       (without a key it falls back to the free public GeckoTerminal API)

const http = require('http');
const fs = require('fs');
const path = require('path');

// Minimal .env loader (no dependency): KEY=VALUE per line, # comments.
try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !line.trim().startsWith('#') && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch (_) { /* no .env, fine */ }

const cg = require('./src/coingecko');
const planner = require('./src/planner');

// Token logos come from the `included` token resources GeckoTerminal
// returns when a pool endpoint is called with include=base_token,quote_token
// (no extra request). If a response lacks included data, one batched
// multi-tokens call fills the gap. Broken image URLs fall back to letter
// circles in the UI.
function logosFromIncluded(res) {
  const byMint = {};
  for (const t of res?.included || []) {
    if (t.type === 'token') byMint[t.id.replace('solana_', '')] = t.attributes?.image_url || null;
  }
  return byMint;
}
async function fetchLogoMap(mints) {
  const uniq = [...new Set(mints.filter(Boolean))];
  const byMint = {};
  for (let i = 0; i < uniq.length; i += 30) {
    try {
      const d = await cg.getMultiTokens(uniq.slice(i, i + 30));
      for (const t of d.data || []) {
        byMint[t.id.replace('solana_', '')] = t.attributes?.image_url || null;
      }
    } catch (_) { /* logos unavailable - letter fallback */ }
  }
  return byMint;
}
const rawPairMints = (p) => [p.relationships?.base_token?.data?.id, p.relationships?.quote_token?.data?.id]
  .filter(Boolean).map((s) => s.replace('solana_', ''));
async function attachPoolLogos(pools, res) {
  let byMint = logosFromIncluded(res);
  if (!Object.keys(byMint).length) byMint = await fetchLogoMap(pools.flatMap(rawPairMints));
  for (const p of pools) {
    const [b, q] = rawPairMints(p);
    p.logoBase = b ? byMint[b] || null : null;
    p.logoQuote = q ? byMint[q] || null : null;
  }
}
async function attachSummaryLogos(summaries, res) {
  let byMint = logosFromIncluded(res);
  if (!Object.keys(byMint).length) byMint = await fetchLogoMap(summaries.flatMap((s) => [s.baseToken, s.quoteToken]));
  for (const s of summaries) {
    s.logoBase = s.baseToken ? byMint[s.baseToken] || null : null;
    s.logoQuote = s.quoteToken ? byMint[s.quoteToken] || null : null;
  }
}

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'docs');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function serveStatic(req, res, urlPath) {
  let filePath = path.join(PUBLIC_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  try {
    // GET /api/search?q=SOL
    if (parts[1] === 'search') {
      const q = (url.searchParams.get('q') || '').trim();
      if (!q) return sendError(res, 400, 'missing q');
      const data = await cg.searchPools(q);
      // attach risk flags to each result (raw payload otherwise untouched)
      for (const p of data.data || []) {
        p.risk = planner.riskForPool(planner.poolSummary(p));
      }
      await attachPoolLogos((data.data || []).slice(0, 12), data);
      return sendJson(res, 200, data);
    }

    // GET /api/pools/:address
    if (parts[1] === 'pools' && parts[2] && !parts[3]) {
      const data = await cg.getPool(parts[2]);
      return sendJson(res, 200, data);
    }

    // GET /api/pools/:address/analysis?days=90&fee=0.0025
    if (parts[1] === 'pools' && parts[2] && parts[3] === 'analysis') {
      const fee = parseFloat(url.searchParams.get('fee') || '0.0025');
      const [pool, ohlcv, ohlcvHour] = await Promise.all([
        cg.getPool(parts[2]),
        cg.getPoolOhlcvDay(parts[2], 120),
        cg.getPoolOhlcvHour(parts[2], 72),
      ]);
      const candles = planner.normalizeOhlcv(ohlcv);
      const candlesHour = planner.normalizeOhlcv(ohlcvHour);
      const tvl = planner.poolTvlUsd(pool);
      const analysis = planner.analyzePool(candles, tvl, fee);
      const health = planner.poolHealth(candles);
      const summary = planner.poolSummary(pool.data);
      await attachSummaryLogos([summary], pool);
      // Token trust signals (CoinGecko score, holders, concentration) for the
      // base token; non-fatal if unavailable.
      let tokenInfo = null;
      if (summary.baseToken) {
        try {
          const ti = await cg.getTokenInfo(summary.baseToken);
          const a = ti?.data?.attributes || {};
          tokenInfo = {
            image: a.image_url || null,
            name: a.name || null,
            symbol: a.symbol || null,
            gtScore: a.gt_score != null ? Math.round(a.gt_score * 10) / 10 : null,
            holders: a.holders?.count ?? null,
            top10Pct: a.holders?.distribution_percentage?.top_10 != null
              ? parseFloat(a.holders.distribution_percentage.top_10) : null,
          };
        } catch (_) { /* token info unavailable - fine */ }
      }
      return sendJson(res, 200, {
        pool: summary,
        analysis,
        health,
        tokenInfo,
        series24h: candlesHour.map((k) => ({ t: k.t, c: k.c, v: k.v })),
      });
    }

    // GET /api/tokens/:address/pools?fee=0.0025  (compare pools of one token)
    if (parts[1] === 'tokens' && parts[2] && parts[3] === 'pools') {
      const fee = parseFloat(url.searchParams.get('fee') || '0.0025');
      const data = await cg.getTokenPools(parts[2]);
      const pools = (data.data || []).slice(0, 10).map((p) => planner.poolSummary(p));
      await attachSummaryLogos(pools, data);
      const hidden = pools.filter((p) => p.risk.some((f) => f.level === 'danger')).length;
      return sendJson(res, 200, { pools, fee, dangerCount: hidden });
    }


    // GET /api/pools/:address/range?low=&high=&fee=0.0025
    // CLMM range plan: fee boost vs full range + odds of leaving the range,
    // volatility taken from the pool's own 30d daily candles.
    if (parts[1] === 'pools' && parts[2] && parts[3] === 'range') {
      const low = parseFloat(url.searchParams.get('low') || '0');
      const high = parseFloat(url.searchParams.get('high') || '0');
      const fee = parseFloat(url.searchParams.get('fee') || '0.0025');
      if (!(low > 0) || !(high > 0) || high <= low) {
        return sendError(res, 400, 'need 0 < low < high');
      }
      const [pool, ohlcv] = await Promise.all([
        cg.getPool(parts[2]),
        cg.getPoolOhlcvDay(parts[2], 40),
      ]);
      const candles = planner.normalizeOhlcv(ohlcv);
      if (candles.length < 8) return sendError(res, 422, 'not enough price history for a volatility estimate');
      const price = candles[candles.length - 1].c;
      const rets = [];
      for (let i = 1; i < candles.length; i++) {
        if (candles[i - 1].c > 0 && candles[i].c > 0) rets.push(Math.log(candles[i].c / candles[i - 1].c));
      }
      const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
      const sigmaDaily = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length);
      const tvl = planner.poolTvlUsd(pool);
      const win30 = planner.analyzeWindow(candles.slice(-31), tvl, fee);
      const plan = planner.clmmPlan({
        price, low, high, sigmaDaily,
        feeAprFullPct: win30 && win30.feeAprPct != null ? win30.feeAprPct : null,
      });
      if (!plan) return sendError(res, 400, 'invalid range');
      return sendJson(res, 200, { price, sigmaDailyPct: Math.round(sigmaDaily * 10000) / 100, plan });
    }

    // GET /api/wallet/:address/positions
    // Read-only public-data wallet scan: SOL balance + fungible SPL holdings
    // priced via CoinGecko, with LP tokens flagged. No key, no signature, no
    // cost. NFT-based CLMM positions (Orca Whirlpools, Raydium CLMM) are NOT
    // visible this way; the response says so and points to Solscan.
    if (parts[1] === 'wallet' && parts[2] && parts[3] === 'positions') {
      const addr = parts[2];
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr)) {
        return sendError(res, 400, 'not a valid Solana address');
      }
      // Free public RPCs only, tried in order (the main public endpoint
      // rate-limits aggressively; SOLANA_RPC env overrides the whole list).
      const RPCS = process.env.SOLANA_RPC
        ? [process.env.SOLANA_RPC]
        : ['https://api.mainnet-beta.solana.com', 'https://api.mainnet.solana.com'];
      async function rpc(method, params) {
        let lastErr = null;
        for (const endpoint of RPCS) {
          try {
            const r = await fetch(endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
            });
            if (r.status === 429) { lastErr = new Error('rate limited'); continue; }
            const j = await r.json().catch(() => ({}));
            if (j.error) { lastErr = new Error(`Solana RPC: ${j.error.message || 'error'}`); continue; }
            return j.result;
          } catch (e) { lastErr = e; }
        }
        const err = new Error(`Solana RPC unavailable: ${lastErr ? lastErr.message : 'all endpoints failed'}`);
        err.statusCode = 502;
        throw err;
      }
      const programs = [
        'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', // SPL Token
        'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', // Token-2022
      ];
      const [balRes, ...acctRes] = await Promise.all([
        rpc('getBalance', [addr]),
        ...programs.map((pid) => rpc('getTokenAccountsByOwner', [addr, { programId: pid }, { encoding: 'jsonParsed' }])),
      ]);
      const solBalance = (balRes?.value || 0) / 1e9;
      const holdings = [];
      for (const res2 of acctRes) {
        for (const a of res2?.value || []) {
          const info = a.account?.data?.parsed?.info;
          const amt = info?.tokenAmount;
          if (!info || !amt || !(amt.uiAmount > 0)) continue;
          holdings.push({ mint: info.mint, amount: amt.uiAmount });
        }
      }
      // Cap at 60 largest-amount mints to respect API limits.
      const capped = holdings.sort((a, b) => b.amount - a.amount).slice(0, 60);
      const byMint = {};
      for (let i = 0; i < capped.length; i += 30) {
        const batch = capped.slice(i, i + 30);
        try {
          const data = await cg.getMultiTokens(batch.map((h) => h.mint));
          for (const t of data.data || []) {
            const a2 = t.attributes || {};
            byMint[t.id.replace('solana_', '')] = {
              name: a2.name || null,
              symbol: a2.symbol || null,
              image: a2.image_url || null,
              priceUsd: a2.price_usd != null ? parseFloat(a2.price_usd) : null,
            };
          }
        } catch (_) { /* pricing batch failed; amounts still shown */ }
      }
      const LP_RE = /(\blp\b|liquidity|raydium|meteora|orca|cpmm|\bamm\b|whirlpool)/i;
      // On-chain Metaplex metadata fallback for mints CoinGecko does not
      // index (many LP mints, e.g. Raydium CPMM LP tokens). One batched
      // getMultipleAccounts call; best-effort.
      const unknown = capped.filter((h) => !byMint[h.mint]);
      if (unknown.length) {
        try {
          const sol = require('./src/solana');
          const pdas = unknown.map((h) => sol.b58encode(sol.metadataPda(h.mint)));
          const multi = await rpc('getMultipleAccounts', [pdas, { encoding: 'base64' }]);
          (multi?.value || []).forEach((acct, i) => {
            if (!acct) return;
            const m = sol.parseMetadata(Buffer.from(acct.data[0], 'base64'));
            if (m && (m.name || m.symbol)) {
              byMint[unknown[i].mint] = { name: m.name, symbol: m.symbol, priceUsd: null, onChain: true };
            }
          });
        } catch (_) { /* metadata fallback unavailable - fine */ }
      }
      const positions = capped.map((h) => {
        const meta = byMint[h.mint] || {};
        const label = `${meta.name || ''} ${meta.symbol || ''}`;
        const isLp = LP_RE.test(label);
        const valueUsd = meta.priceUsd != null ? h.amount * meta.priceUsd : null;
        return { mint: h.mint, name: meta.name || null, symbol: meta.symbol || null, image: meta.image || null, amount: h.amount, priceUsd: meta.priceUsd ?? null, valueUsd, isLp };
      });
      const lpPositions = positions.filter((x) => x.isLp);
      const lpValueUsd = lpPositions.reduce((a, x) => a + (x.valueUsd || 0), 0);
      return sendJson(res, 200, {
        address: addr,
        solBalance: Math.round(solBalance * 10000) / 10000,
        tokenAccounts: holdings.length,
        scanned: capped.length,
        pricedCount: positions.filter((x) => x.priceUsd != null).length,
        positions: positions.sort((a, b) => (b.valueUsd || 0) - (a.valueUsd || 0)),
        lpCount: lpPositions.length,
        lpValueUsd: Math.round(lpValueUsd * 100) / 100,
        coverageNote: 'Fungible LP tokens (e.g. Raydium CPMM, Meteora dynamic pools) are detected from CoinGecko data or on-chain metadata, and valued when CoinGecko prices them. LP mints with neither (some legacy Raydium AMM LP tokens) may appear as unnamed balances. NFT-based concentrated-liquidity positions (Orca Whirlpools, Raydium CLMM, Meteora DLMM) cannot be read from free public data and are NOT included here.',
        solscanUrl: `https://solscan.io/account/${addr}`,
      });
    }


    // GET /api/compare2?a=<addr>&b=<addr>&fee=0.0025
    // Head-to-head: both pools analyzed over the same 30d window so an LP can
    // pick a venue with both sides computed the same way.
    if (parts[1] === 'compare2') {
      const a = url.searchParams.get('a');
      const b = url.searchParams.get('b');
      const fee = parseFloat(url.searchParams.get('fee') || '0.0025');
      if (!a || !b) return sendError(res, 400, 'need a and b');
      async function side(addr) {
        const [pool, ohlcv] = await Promise.all([
          cg.getPool(addr),
          cg.getPoolOhlcvDay(addr, 40),
        ]);
        const candles = planner.normalizeOhlcv(ohlcv);
        const tvl = planner.poolTvlUsd(pool);
        const summary = planner.poolSummary(pool.data);
        return {
          pool: summary,
          window30: planner.analyzeWindow(candles.slice(-31), tvl, fee),
          health: planner.poolHealth(candles),
          price: candles.length ? candles[candles.length - 1].c : null,
          _res: pool,
        };
      }
      const [sa, sb] = await Promise.all([side(a), side(b)]);
      await attachSummaryLogos([sa.pool], sa._res);
      await attachSummaryLogos([sb.pool], sb._res);
      delete sa._res; delete sb._res;
      return sendJson(res, 200, { a: sa, b: sb, fee });
    }

    // GET /api/movers — top 5 gainers & losers, 24h (global market)
    if (parts[1] === 'movers') {
      const data = await cg.getMovers();
      return sendJson(res, 200, data);
    }

    sendError(res, 404, 'unknown endpoint');
  } catch (err) {
    sendError(res, err.statusCode || 502, err.message || 'upstream error');
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url);
  } else if (req.method === 'GET') {
    serveStatic(req, res, decodeURIComponent(url.pathname));
  } else {
    res.writeHead(405);
    res.end('Method not allowed');
  }
});

server.listen(PORT, () => {
  console.log(`LP Lens running at http://localhost:${PORT}`);
  console.log(`CoinGecko mode: ${cg.mode()}`);
});
