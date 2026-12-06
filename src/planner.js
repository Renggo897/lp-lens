// LP math: impermanent loss, fee income estimates, risk metrics.
// All IL figures assume a full-range constant-product (x*y=k) position,
// the common baseline for Raydium/Orca/Meteora pools. The UI says so
// wherever a number depends on it.

function mean(xs) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

function stdev(xs) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
}

// GeckoTerminal returns OHLCV newest-first: [ts, open, high, low, close, volume]
function normalizeOhlcv(ohlcvResponse) {
  const list = ohlcvResponse?.data?.attributes?.ohlcv_list || [];
  return list
    .map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
    .sort((a, b) => a.t - b.t);
}

function poolTvlUsd(poolResponse) {
  return parseFloat(poolResponse?.data?.attributes?.reserve_in_usd || '0');
}

function poolSummary(pool) {
  const a = pool.attributes || {};
  const s = {
    address: a.address,
    name: a.name,
    dex: pool.relationships?.dex?.data?.id?.replace('solana_', '') || null,
    tvlUsd: parseFloat(a.reserve_in_usd || '0'),
    volumeH24Usd: parseFloat(a.volume_usd?.h24 || '0'),
    feePct: a.pool_fee_percentage != null ? parseFloat(a.pool_fee_percentage) : null,
    priceChangeH24: parseFloat(a.price_change_percentage?.h24 || '0'),
    createdAt: a.pool_created_at,
    baseToken: pool.relationships?.base_token?.data?.id?.replace('solana_', '') || null,
    quoteToken: pool.relationships?.quote_token?.data?.id?.replace('solana_', '') || null,
  };
  s.risk = riskForPool(s);
  return s;
}

// Heuristic risk flags for long-tail pools. Transparent rules, shown to the
// user next to every pool. level: 'danger' (hidden by default in compare
// tables) or 'warn' (badge only). These catch common spam patterns: fake
// reserves (huge TVL, no volume), dust pools, brand-new pools, wash-trading
// turnover. Heuristics can misfire; the UI labels them as warnings, not facts.
function riskForPool(p, now = Date.now()) {
  const flags = [];
  const ratio = p.tvlUsd > 0 ? p.volumeH24Usd / p.tvlUsd : 0;
  if (p.tvlUsd >= 100e6 && ratio < 0.02) {
    flags.push({ level: 'danger', text: 'Implausible TVL vs volume — likely fake reserves or a spoofed token' });
  }
  if (ratio > 15) {
    flags.push({ level: 'warn', text: 'Extreme turnover (vol/TVL > 15×) — could be wash trading or a very hot pool' });
  }
  if (p.tvlUsd > 0 && p.tvlUsd < 5000) {
    flags.push({ level: 'warn', text: 'Dust pool (< $5K TVL) — prices are easy to manipulate' });
  }
  if (p.createdAt) {
    const ageDays = (now - Date.parse(p.createdAt)) / 86400000;
    if (ageDays < 3) flags.push({ level: 'warn', text: `Pool created ${Math.max(ageDays, 0.1).toFixed(1)} days ago — very new` });
    else if (ageDays < 14) flags.push({ level: 'warn', text: 'Pool is under 2 weeks old' });
  }
  return flags;
}

// Impermanent loss vs 50/50 HODL for a full-range position when the price
// ratio moves by r = P_end / P_start. Always <= 0.
function ilFromRatio(r) {
  if (r <= 0) return -1;
  return (2 * Math.sqrt(r)) / (1 + r) - 1;
}

// Analyze one candle window (ascending candles) into planner metrics.
function analyzeWindow(candles, tvlUsd, feeTier) {
  if (candles.length < 2) return null;
  const start = candles[0];
  const end = candles[candles.length - 1];
  const r = end.c / start.c;
  const days = Math.max((end.t - start.t) / 86400, 1 / 24);

  const ilNow = ilFromRatio(r);

  // Worst IL an LP would have felt mid-window (entered at window start).
  let worstIl = 0;
  for (const k of candles) {
    const x = ilFromRatio(k.c / start.c);
    if (x < worstIl) worstIl = x;
  }

  // Fee income estimate: pool-wide daily fee revenue = volume * fee tier;
  // a position's share is its slice of TVL, so fee APR is position-size
  // independent: feeApr = avgDailyVolume * fee / TVL * 365.
  const avgDailyVolume = mean(candles.map((k) => k.v));
  const feeApr = tvlUsd > 0 ? (avgDailyVolume * feeTier * 365) / tvlUsd : null;
  const feeReturn = feeApr != null ? (feeApr * days) / 365 : null;
  const netReturn = feeReturn != null ? feeReturn + ilNow : null;

  // Annualized volatility of daily log returns.
  const rets = [];
  for (let i = 1; i < candles.length; i++) {
    if (candles[i - 1].c > 0 && candles[i].c > 0) {
      rets.push(Math.log(candles[i].c / candles[i - 1].c));
    }
  }
  const volAnn = stdev(rets) * Math.sqrt(365);

  return {
    days: Math.round(days * 10) / 10,
    priceStart: start.c,
    priceEnd: end.c,
    priceChangePct: (r - 1) * 100,
    ilPct: ilNow * 100,
    worstIlPct: worstIl * 100,
    feeAprPct: feeApr != null ? feeApr * 100 : null,
    feeReturnPct: feeReturn != null ? feeReturn * 100 : null,
    netReturnPct: netReturn != null ? netReturn * 100 : null,
    volAnnPct: volAnn * 100,
    avgDailyVolumeUsd: avgDailyVolume,
  };
}

function sliceDays(candles, days) {
  if (!candles.length) return [];
  const cutoff = candles[candles.length - 1].t - days * 86400;
  const sliced = candles.filter((k) => k.t >= cutoff);
  return sliced.length >= 2 ? sliced : candles.slice(-2);
}

function analyzePool(candles, tvlUsd, feeTier) {
  return {
    tvlUsd,
    feeTier,
    candleCount: candles.length,
    windows: {
      '7d': analyzeWindow(sliceDays(candles, 7), tvlUsd, feeTier),
      '30d': analyzeWindow(sliceDays(candles, 30), tvlUsd, feeTier),
      '90d': analyzeWindow(sliceDays(candles, 90), tvlUsd, feeTier),
    },
    // daily closes for charting (ascending)
    series: candles.map((k) => ({ t: k.t, c: k.c, v: k.v })),
  };
}

module.exports = {
  normalizeOhlcv,
  poolTvlUsd,
  poolSummary,
  riskForPool,
  ilFromRatio,
  analyzePool,
  analyzeWindow,
};
