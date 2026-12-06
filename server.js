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
      const [pool, ohlcv] = await Promise.all([
        cg.getPool(parts[2]),
        cg.getPoolOhlcvDay(parts[2], 120),
      ]);
      const candles = planner.normalizeOhlcv(ohlcv);
      const tvl = planner.poolTvlUsd(pool);
      const analysis = planner.analyzePool(candles, tvl, fee);
      return sendJson(res, 200, { pool: planner.poolSummary(pool.data), analysis });
    }

    // GET /api/tokens/:address/pools?fee=0.0025  (compare pools of one token)
    if (parts[1] === 'tokens' && parts[2] && parts[3] === 'pools') {
      const fee = parseFloat(url.searchParams.get('fee') || '0.0025');
      const data = await cg.getTokenPools(parts[2]);
      const pools = (data.data || []).slice(0, 10).map((p) => planner.poolSummary(p));
      const hidden = pools.filter((p) => p.risk.some((f) => f.level === 'danger')).length;
      return sendJson(res, 200, { pools, fee, dangerCount: hidden });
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
