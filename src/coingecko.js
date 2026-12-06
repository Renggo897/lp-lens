// CoinGecko API client.
// With COINGECKO_API_KEY set: CoinGecko Pro API, onchain (GeckoTerminal) endpoints.
// Without a key: the free public GeckoTerminal API (same data, lower limits).

const KEY = process.env.COINGECKO_API_KEY || '';
const PRO_BASE = 'https://pro-api.coingecko.com/api/v3/onchain';
const PUBLIC_BASE = 'https://api.geckoterminal.com/api/v2';

function base() {
  return KEY ? PRO_BASE : PUBLIC_BASE;
}

function mode() {
  return KEY ? 'CoinGecko Pro (Analyst)' : 'GeckoTerminal public (no key)';
}

async function get(pathWithQuery) {
  const url = `${base()}${pathWithQuery}`;
  const headers = { Accept: 'application/json' };
  if (KEY) headers['x-cg-pro-api-key'] = KEY;
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const err = new Error(`CoinGecko ${res.status} for ${pathWithQuery}`);
    err.statusCode = res.status === 429 ? 429 : 502;
    throw err;
  }
  return res.json();
}

function searchPools(query) {
  return get(`/search/pools?query=${encodeURIComponent(query)}&network=solana&page=1`);
}

function getPool(address) {
  return get(`/networks/solana/pools/${address}`);
}

function getPoolOhlcvDay(address, limit) {
  return get(`/networks/solana/pools/${address}/ohlcv/day?aggregate=1&currency=usd&limit=${limit}`);
}

function getTokenPools(tokenAddress) {
  return get(`/networks/solana/tokens/${tokenAddress}/pools?page=1`);
}

module.exports = { searchPools, getPool, getPoolOhlcvDay, getTokenPools, mode };
