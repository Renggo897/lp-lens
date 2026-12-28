// Static-mode fallback API (GitHub Pages live demo).
// When the site is served without the Node backend, /api/* calls are answered
// here instead: the browser talks directly to the free public CoinGecko /
// GeckoTerminal API (no key, no cost) and free public Solana RPC endpoints,
// and all LP math runs locally with the same planner module the server uses.
// Difference vs the server: the Metaplex on-chain metadata fallback in the
// wallet scan is skipped (it needs sync SHA-256); the coverageNote says so.

(function () {
  const GT = 'https://api.geckoterminal.com/api/v2';
  const CG = 'https://api.coingecko.com/api/v3';
  const planner = window.LPPlanner;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function gt(path) {
    // GeckoTerminal error responses (e.g. 429) carry no CORS headers, so a
    // rate limit surfaces as a failed fetch. Back off and retry twice.
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await fetch(GT + path, { headers: { Accept: 'application/json' } });
        if (res.ok) return res.json();
        if (res.status !== 429 || attempt === 3) {
          const err = new Error(`CoinGecko ${res.status}`);
          err.statusCode = res.status === 429 ? 429 : 502;
          throw err;
        }
      } catch (e) {
        if (attempt === 3 || (e.statusCode && e.statusCode !== 429)) throw e;
      }
      await sleep(2500 * (attempt + 1));
    }
  }

  const searchPools = (q) => gt(`/search/pools?query=${encodeURIComponent(q)}&network=solana&page=1&include=base_token,quote_token`);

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
        const d = await getMultiTokens(uniq.slice(i, i + 30));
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
  const getPool = (a) => gt(`/networks/solana/pools/${a}?include=base_token,quote_token`);
  const getPoolOhlcvDay = (a, n) => gt(`/networks/solana/pools/${a}/ohlcv/day?aggregate=1&currency=usd&limit=${n}`);
  const getPoolOhlcvHour = (a, n) => gt(`/networks/solana/pools/${a}/ohlcv/hour?aggregate=1&currency=usd&limit=${n}`);
  const getTokenInfo = (a) => gt(`/networks/solana/tokens/${a}/info`);
  const getTokenPools = (a) => gt(`/networks/solana/tokens/${a}/pools?page=1&include=base_token,quote_token`);
  const getMultiTokens = (mints) => gt(`/networks/solana/tokens/multi/${mints.slice(0, 30).map(encodeURIComponent).join(',')}`);

  async function getMovers() {
    const res = await fetch(`${CG}/coins/markets?vs_currency=usd&order=volume_desc&per_page=250&page=1&price_change_percentage=24h`, { headers: { Accept: 'application/json' } });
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

  // Free public Solana RPC endpoints, best-for-browser first. Which of these a
  // browser can actually use depends on the provider: several answer 403 when
  // the request carries an Origin header, and some allow cheap methods
  // (getBalance) while refusing heavier ones (getTokenAccountsByOwner). The RPC
  // radar measures that live instead of guessing.
  const RPCS = [
    'https://solana-rpc.publicnode.com',
    'https://api.mainnet-beta.solana.com',
    'https://api.mainnet.solana.com',
  ];

  async function rpcCall(endpoint, method, params) {
    const t0 = performance.now();
    const r = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const ms = Math.round(performance.now() - t0);
    const j = await r.json().catch(() => ({}));
    if (j.error) {
      const err = new Error(j.error.message || 'error');
      err.status = r.status;
      err.ms = ms;
      throw err;
    }
    return { result: j.result, ms, status: r.status };
  }

  async function rpc(method, params) {
    let lastErr = null;
    for (const endpoint of RPCS) {
      try {
        const { result } = await rpcCall(endpoint, method, params);
        return result;
      } catch (e) { lastErr = e; }
    }
    throw new Error(`Solana RPC unavailable: ${lastErr ? lastErr.message : 'all endpoints failed'}`);
  }

  // --- RPC radar: what a browser can actually reach --------------------------
  const RADAR_ENDPOINTS = [
    'https://solana-rpc.publicnode.com',
    'https://api.mainnet-beta.solana.com',
    'https://api.mainnet.solana.com',
    'https://solana.drpc.org',
    'https://solana.api.onfinality.io/public',
    'https://solana-mainnet.public.blastapi.io',
  ];
  // A wallet with real balances, used only to ask each endpoint for public data.
  const RADAR_ADDRESS = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';

  async function rpcRadar() {
    const rows = [];
    for (const endpoint of RADAR_ENDPOINTS) {
      const row = { endpoint, balance: 'fail', tokenAccounts: 'fail', ms: null, note: '' };
      try {
        const r = await rpcCall(endpoint, 'getBalance', [RADAR_ADDRESS]);
        row.balance = 'ok';
        row.ms = r.ms;
      } catch (e) {
        row.note = e.status === 403 ? 'HTTP 403' : (e.message || 'blocked');
      }
      try {
        await rpcCall(endpoint, 'getTokenAccountsByOwner',
          [RADAR_ADDRESS, { programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' }, { encoding: 'jsonParsed' }]);
        row.tokenAccounts = 'ok';
      } catch (e) {
        if (!row.note) row.note = e.status === 403 ? 'HTTP 403' : (e.message || 'blocked');
      }
      rows.push(row);
    }
    const usable = rows.filter((r) => r.balance === 'ok');
    const fastest = usable.slice().sort((a, b) => (a.ms == null ? 9e9 : a.ms) - (b.ms == null ? 9e9 : b.ms))[0];
    return {
      rows,
      usableCount: usable.length,
      walletScanUsable: rows.filter((r) => r.tokenAccounts === 'ok').length,
      best: fastest ? fastest.endpoint : null,
      checkedAt: new Date().toISOString(),
    };
  }

  function showBadge() {
    if (document.getElementById('static-badge')) return;
    const b = document.createElement('div');
    b.id = 'static-badge';
    b.textContent = 'LIVE STATIC DEMO - data fetched in your browser from the public CoinGecko API';
    b.style.cssText = 'position:fixed;bottom:10px;right:10px;z-index:9999;background:rgba(20,16,40,.85);color:#ffb3ec;border:1px solid rgba(255,179,236,.4);padding:6px 10px;border-radius:8px;font-size:11px;letter-spacing:.4px;pointer-events:none';
    document.body.appendChild(b);
  }

  async function walletPositions(addr) {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr)) throw new Error('not a valid Solana address');
    try {
      return await walletPositionsInner(addr);
    } catch (e) {
      // Token-account reads are the part free endpoints refuse to a browser;
      // getBalance usually still answers. Degrade to a balance-only scan
      // instead of failing the whole thing.
      let bal = null;
      try { bal = await rpc('getBalance', [addr]); } catch (_) { bal = null; }
      if (bal && typeof bal.value === 'number') {
        return {
          address: addr,
          partial: true,
          solBalance: Math.round((bal.value / 1e9) * 10000) / 10000,
          tokenAccounts: 0, scanned: 0, pricedCount: 0,
          positions: [], lpCount: 0, lpValueUsd: 0,
          coverageNote: 'Balance-only scan. Listing token balances needs getTokenAccountsByOwner, which the free public RPCs refuse for browser requests, so LP tokens are not shown here. Run the repo locally (node server.js) for the full scan, or check the RPC radar above to see which endpoints a browser can reach.',
          solscanUrl: `https://solscan.io/account/${addr}`,
        };
      }
      throw new Error('Wallet scan needs the full local version: free public Solana RPCs no longer accept direct browser requests. Run the repo locally (node server.js) and the same scan works, keyless, from the server side.');
    }
  }

  async function walletPositionsInner(addr) {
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
    const capped = holdings.sort((a, b) => b.amount - a.amount).slice(0, 60);
    const byMint = {};
    for (let i = 0; i < capped.length; i += 30) {
      const batch = capped.slice(i, i + 30);
      try {
        const data = await getMultiTokens(batch.map((h) => h.mint));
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
    const positions = capped.map((h) => {
      const meta = byMint[h.mint] || {};
      const label = `${meta.name || ''} ${meta.symbol || ''}`;
      const isLp = LP_RE.test(label);
      const valueUsd = meta.priceUsd != null ? h.amount * meta.priceUsd : null;
      return { mint: h.mint, name: meta.name || null, symbol: meta.symbol || null, image: meta.image || null, amount: h.amount, priceUsd: meta.priceUsd ?? null, valueUsd, isLp };
    });
    const lpPositions = positions.filter((x) => x.isLp);
    const lpValueUsd = lpPositions.reduce((a, x) => a + (x.valueUsd || 0), 0);
    return {
      address: addr,
      solBalance: Math.round(solBalance * 10000) / 10000,
      tokenAccounts: holdings.length,
      scanned: capped.length,
      pricedCount: positions.filter((x) => x.priceUsd != null).length,
      positions: positions.sort((a, b) => (b.valueUsd || 0) - (a.valueUsd || 0)),
      lpCount: lpPositions.length,
      lpValueUsd: Math.round(lpValueUsd * 100) / 100,
      coverageNote: 'Fungible LP tokens (e.g. Raydium CPMM, Meteora dynamic pools) are detected from CoinGecko data and valued when CoinGecko prices them. LP mints CoinGecko does not index may appear as unnamed balances (in this static demo the on-chain Metaplex metadata fallback is skipped; the full server version includes it). NFT-based concentrated-liquidity positions (Orca Whirlpools, Raydium CLMM, Meteora DLMM) cannot be read from free public data and are NOT included here.',
      solscanUrl: `https://solscan.io/account/${addr}`,
    };
  }

  async function route(path) {
    showBadge();
    const url = new URL(path, location.origin);
    const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]

    if (parts[1] === 'search') {
      const q = (url.searchParams.get('q') || '').trim();
      if (!q) throw new Error('missing q');
      const data = await searchPools(q);
      for (const p of data.data || []) {
        p.risk = planner.riskForPool(planner.poolSummary(p));
      }
      await attachPoolLogos((data.data || []).slice(0, 12), data);
      return data;
    }

    if (parts[1] === 'pools' && parts[2] && !parts[3]) {
      return getPool(parts[2]);
    }

    if (parts[1] === 'pools' && parts[2] && parts[3] === 'analysis') {
      const fee = parseFloat(url.searchParams.get('fee') || '0.0025');
      const [pool, ohlcv, ohlcvHour] = await Promise.all([
        getPool(parts[2]),
        getPoolOhlcvDay(parts[2], 120),
        getPoolOhlcvHour(parts[2], 72),
      ]);
      const candles = planner.normalizeOhlcv(ohlcv);
      const candlesHour = planner.normalizeOhlcv(ohlcvHour);
      const tvl = planner.poolTvlUsd(pool);
      const analysis = planner.analyzePool(candles, tvl, fee);
      const health = planner.poolHealth(candles);
      const summary = planner.poolSummary(pool.data);
      await attachSummaryLogos([summary], pool);
      let tokenInfo = null;
      if (summary.baseToken) {
        try {
          const ti = await getTokenInfo(summary.baseToken);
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
      return {
        pool: summary,
        analysis,
        health,
        tokenInfo,
        series24h: candlesHour.map((k) => ({ t: k.t, c: k.c, v: k.v })),
      };
    }

    if (parts[1] === 'tokens' && parts[2] && parts[3] === 'pools') {
      const fee = parseFloat(url.searchParams.get('fee') || '0.0025');
      const data = await getTokenPools(parts[2]);
      const pools = (data.data || []).slice(0, 10).map((p) => planner.poolSummary(p));
      await attachSummaryLogos(pools, data);
      const hidden = pools.filter((p) => p.risk.some((f) => f.level === 'danger')).length;
      return { pools, fee, dangerCount: hidden };
    }

    if (parts[1] === 'pools' && parts[2] && parts[3] === 'range') {
      const low = parseFloat(url.searchParams.get('low') || '0');
      const high = parseFloat(url.searchParams.get('high') || '0');
      const fee = parseFloat(url.searchParams.get('fee') || '0.0025');
      if (!(low > 0) || !(high > 0) || high <= low) throw new Error('need 0 < low < high');
      const [pool, ohlcv] = await Promise.all([
        getPool(parts[2]),
        getPoolOhlcvDay(parts[2], 40),
      ]);
      const candles = planner.normalizeOhlcv(ohlcv);
      if (candles.length < 8) throw new Error('not enough price history for a volatility estimate');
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
      if (!plan) throw new Error('invalid range');
      return { price, sigmaDailyPct: Math.round(sigmaDaily * 10000) / 100, plan };
    }

    if (parts[1] === 'compare2') {
      const a = url.searchParams.get('a');
      const b = url.searchParams.get('b');
      const fee = parseFloat(url.searchParams.get('fee') || '0.0025');
      if (!a || !b) throw new Error('need a and b');
      async function side(addr) {
        const [pool, ohlcv] = await Promise.all([
          getPool(addr),
          getPoolOhlcvDay(addr, 40),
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
      // sequential: two pools x two calls at once trips the public rate limit
      const sa = await side(a);
      const sb = await side(b);
      await attachSummaryLogos([sa.pool], sa._res);
      await attachSummaryLogos([sb.pool], sb._res);
      delete sa._res; delete sb._res;
      return { a: sa, b: sb, fee };
    }

    if (parts[1] === 'wallet' && parts[2] && parts[3] === 'positions') {
      return walletPositions(parts[2]);
    }

    if (parts[1] === 'rpc-radar') {
      return rpcRadar();
    }

    if (parts[1] === 'movers') {
      return getMovers();
    }

    throw new Error('unknown endpoint');
  }

  window.apiFallback = route;
})();
