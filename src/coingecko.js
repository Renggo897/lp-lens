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
  return get(`/search/pools?query=${encodeURIComponent(query)}&network=solana&page=1&include=base_token,quote_token`);
}

function getPool(address) {
  return get(`/networks/solana/pools/${address}?include=base_token,quote_token`);
}

function getPoolOhlcvDay(address, limit) {
  return get(`/networks/solana/pools/${address}/ohlcv/day?aggregate=1&currency=usd&limit=${limit}`);
}

function getPoolOhlcvHour(address, limit) {
  return get(`/networks/solana/pools/${address}/ohlcv/hour?aggregate=1&currency=usd&limit=${limit}`);
}

function getTokenInfo(address) {
  return get(`/networks/solana/tokens/${address}/info`);
}

// Batch token data (up to 30 mints per call): name, symbol, price_usd, fdv...
function getMultiTokens(mints) {
  const joined = mints.slice(0, 30).map(encodeURIComponent).join(',');
  return get(`/networks/solana/tokens/multi/${joined}`);
}

function getTokenPools(tokenAddress) {
  return get(`/networks/solana/tokens/${tokenAddress}/pools?page=1&include=base_token,quote_token`);
}

// Top gainers/losers (24h). Pro has a dedicated endpoint (top 30 each within
// the top-1000 coins); the public fallback sorts the top-250-by-volume list
// client-side. Returns { gainers, losers } of { name, symbol, price, changePct }.
async function getMovers() {
  const proRoot = 'https://pro-api.coingecko.com/api/v3';
  const pubRoot = 'https://api.coingecko.com/api/v3';
  const headers = { Accept: 'application/json' };
  if (KEY) headers['x-cg-pro-api-key'] = KEY;

  if (KEY) {
    const res = await fetch(`${proRoot}/coins/top_gainers_losers?vs_currency=usd`, { headers });
    if (res.ok) {
      const d = await res.json();
      const pick = (c) => ({
        name: c.name,
        symbol: (c.symbol || '').toUpperCase(),
        image: c.image || null,
        price: c.usd,
        changePct: c.usd_24h_change,
      });
      return { gainers: (d.top_gainers || []).slice(0, 5).map(pick), losers: (d.top_losers || []).slice(0, 5).map(pick), source: 'top-1000 by market cap' };
    }
    // fall through to markets list if the dedicated endpoint is unavailable
  }
  const res = await fetch(`${KEY ? proRoot : pubRoot}/coins/markets?vs_currency=usd&order=volume_desc&per_page=250&page=1&price_change_percentage=24h`, { headers });
  if (!res.ok) {
    const err = new Error(`CoinGecko ${res.status} for movers`);
    err.statusCode = res.status === 429 ? 429 : 502;
    throw err;
  }
  const list = (await res.json()).filter((c) => c.price_change_percentage_24h_in_currency != null);
  const pick = (c) => ({
    name: c.name,
    symbol: (c.symbol || '').toUpperCase(),
    image: c.image || null,
    price: c.current_price,
    changePct: c.price_change_percentage_24h_in_currency,
  });
  const sorted = [...list].sort((a, b) => b.price_change_percentage_24h_in_currency - a.price_change_percentage_24h_in_currency);
  return {
    gainers: sorted.slice(0, 5).map(pick),
    losers: sorted.slice(-5).reverse().map(pick),
    source: 'top-250 by 24h volume',
  };
}

module.exports = { searchPools, getMultiTokens, getPool, getPoolOhlcvDay, getPoolOhlcvHour, getTokenPools, getTokenInfo, getMovers, mode };
