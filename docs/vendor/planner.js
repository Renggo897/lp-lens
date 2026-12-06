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
    priceChangeD7: a.price_change_percentage?.h7d != null ? parseFloat(a.price_change_percentage.h7d) : null,
    transactionsH24: a.transactions?.h24
      ? { buys: a.transactions.h24.buys || 0, sells: a.transactions.h24.sells || 0, traders: a.transactions.h24.buyers + a.transactions.h24.sellers || null }
      : null,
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

  // Break-even horizon: how many days of estimated fee income it takes to
  // recover the worst IL felt in this window. Null when fees are zero or
  // there was no IL to recover.
  let breakEvenDays = null;
  if (worstIl < 0 && feeApr != null && feeApr > 0) {
    breakEvenDays = Math.round((Math.abs(worstIl) / (feeApr / 365)) * 10) / 10;
  }

  return {
    breakEvenDays,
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

// --- Pool health: is this pool alive, cooling, or dying? -------------------
// Compares the most recent 7 daily candles against the 7 before them.
// A Solana LP cares about this more than any single-day number: fee income
// collapses when volume dries up, and a quiet pool with a drifting price is
// where IL accumulates with no fees to offset it.
function poolHealth(candles) {
  if (!candles || candles.length < 14) return null;
  const last = candles.slice(-7);
  const prev = candles.slice(-14, -7);
  const volLast = mean(last.map((k) => k.v));
  const volPrev = mean(prev.map((k) => k.v));
  const volTrendPct = volPrev > 0 ? (volLast / volPrev - 1) * 100 : null;
  const priceStart = prev[0].c;
  const priceEnd = last[last.length - 1].c;
  const priceTrendPct = priceStart > 0 ? (priceEnd / priceStart - 1) * 100 : null;
  const zeroVolDays = last.filter((k) => !k.v || k.v <= 0).length;

  const flags = [];
  let status = 'healthy';
  if (zeroVolDays >= 3) {
    status = 'dying';
    flags.push({ level: 'danger', text: `${zeroVolDays} of the last 7 days had zero volume — the pool looks dead` });
  }
  if (volTrendPct != null && volTrendPct <= -50 && status !== 'dying') {
    status = 'cooling';
    flags.push({ level: 'warn', text: `Volume down ${Math.abs(volTrendPct).toFixed(0)}% vs the prior week — fee income is drying up` });
  }
  if (volTrendPct != null && volTrendPct >= 100) {
    flags.push({ level: 'info', text: `Volume up ${volTrendPct.toFixed(0)}% vs the prior week — activity is picking up` });
  }
  return { status, volTrendPct, priceTrendPct, zeroVolDays, flags };
}

// --- Daily yield projection --------------------------------------------------
// Turns an estimated fee APR into concrete dollars per day/week/month for a
// given deposit. Simple linear projection of fee income only; the UI pairs it
// with the window's realized IL so both sides of the trade are visible.
function yieldProjection(feeAprPct, depositUsd) {
  if (feeAprPct == null || !(depositUsd > 0)) return null;
  const perDay = (depositUsd * (feeAprPct / 100)) / 365;
  return { perDay, perWeek: perDay * 7, perMonth: perDay * 30, perYear: perDay * 365 };
}


// --- CLMM range planner ------------------------------------------------------
// Concentrated-liquidity math for Orca Whirlpools / Raydium CLMM / Meteora
// DLMM-style ranges. All figures are estimates and labeled as such in the UI.

// Standard normal CDF via Abramowitz-Stegun erf approximation.
function normCdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp(-(x * x) / 2);
  const poly = t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const cdf = 1 - d * poly;
  return x >= 0 ? cdf : 1 - cdf;
}

// Probability that a driftless GBM with daily vol sigmaDaily exits [low, high]
// within `days`, starting at price. Two-sided barrier approximation:
// P(touch H) = 2 * (1 - Phi(ln(H/S) / (sigma*sqrt(T)))), mirrored for the low.
function exitProbability(price, low, high, sigmaDaily, days) {
  if (!(sigmaDaily > 0) || !(days > 0)) return null;
  const sd = sigmaDaily * Math.sqrt(days);
  const pUp = 2 * (1 - normCdf(Math.log(high / price) / sd));
  const pDown = 2 * (1 - normCdf(Math.log(price / low) / sd));
  return Math.min(1, Math.max(0, pUp + pDown));
}

// Capital efficiency of a range vs a full-range position: the same dollars
// cover a smaller price interval, so each dollar earns ~E times the fees
// while the price stays in range. E = 1 / (1 - sqrt(Pa/Pb)), the standard
// symmetric approximation (exact when price sits at the geometric mid).
function capitalEfficiency(low, high) {
  if (!(low > 0) || !(high > low)) return null;
  return 1 / (1 - Math.sqrt(low / high));
}

// Full CLMM plan. sigmaDaily = stdev of daily log returns (from pool history).
// feeAprFullPct = the pool's full-range fee APR estimate (same units in/out).
function clmmPlan({ price, low, high, sigmaDaily, feeAprFullPct }) {
  if (!(price > 0) || !(low > 0) || !(high > 0) || !(high > low)) return null;
  const inRangeNow = price >= low && price <= high;
  const eff = capitalEfficiency(low, high);
  const widthPct = ((high / low - 1) * 100);
  const distLowPct = (price / low - 1) * 100;   // room to fall before exit
  const distHighPct = (high / price - 1) * 100; // room to rise before exit

  let pExit7 = null, pExit30 = null, medianDaysToExit = null;
  if (sigmaDaily > 0 && inRangeNow) {
    pExit7 = exitProbability(price, low, high, sigmaDaily, 7);
    pExit30 = exitProbability(price, low, high, sigmaDaily, 30);
    // Median days until the NEARER barrier is hit (rough): solve the one-sided
    // hitting prob = 0.5 -> ln(barrier) = 0.6745 * sigma * sqrt(t).
    const nearer = Math.min(Math.log(price / low), Math.log(high / price));
    if (nearer > 0) {
      medianDaysToExit = Math.round((nearer / (0.6745 * sigmaDaily)) ** 2);
    }
  }

  // Expected days actually spent in range over the next 30 (rough: capped at
  // the median exit time). Fee expectation = full-range daily fee rate x
  // expected in-range days x capital efficiency. The same efficiency also
  // multiplies IL and price sensitivity - the UI shows both sides.
  const expectedDaysInRange30 = medianDaysToExit != null
    ? Math.min(medianDaysToExit, 30)
    : (pExit30 != null && pExit30 < 0.5 ? 30 : null);
  const fee30dFullPct = feeAprFullPct != null ? (feeAprFullPct / 365) * 30 : null;
  const fee30dClmmPct = feeAprFullPct != null && expectedDaysInRange30 != null
    ? (feeAprFullPct / 365) * expectedDaysInRange30 * eff : null;

  let verdict = null;
  if (!inRangeNow) {
    verdict = { tone: 'danger', text: 'Current price is already outside this range - the position would start as a single-asset position and earn no fees until price re-enters.' };
  } else if (pExit30 != null && pExit30 >= 0.6) {
    verdict = { tone: 'danger', text: 'Very likely out of range within a month at this volatility. Expect frequent rebalancing (each rebalance costs swap fees and realizes IL).' };
  } else if (pExit30 != null && pExit30 >= 0.35) {
    verdict = { tone: 'warn', text: 'Coin-flip or worse to stay in range for a month. Higher fee rate, but plan to rebalance.' };
  } else if (eff < 1.5) {
    verdict = { tone: 'info', text: 'Wide range - behavior is close to a full-range position, with only mildly higher fees.' };
  } else {
    verdict = { tone: 'good', text: 'Balanced: meaningful fee boost with a good chance of staying in range this month.' };
  }

  return {
    inRangeNow,
    capitalEfficiency: Math.round(eff * 100) / 100,
    widthPct: Math.round(widthPct * 10) / 10,
    distLowPct: Math.round(distLowPct * 10) / 10,
    distHighPct: Math.round(distHighPct * 10) / 10,
    pExit7Pct: pExit7 != null ? Math.round(pExit7 * 1000) / 10 : null,
    pExit30Pct: pExit30 != null ? Math.round(pExit30 * 1000) / 10 : null,
    medianDaysToExit,
    feeAprFullPct: feeAprFullPct != null ? Math.round(feeAprFullPct * 100) / 100 : null,
    expectedDaysInRange30,
    fee30dFullPct: fee30dFullPct != null ? Math.round(fee30dFullPct * 100) / 100 : null,
    fee30dClmmPct: fee30dClmmPct != null ? Math.round(fee30dClmmPct * 100) / 100 : null,
    verdict,
  };
}

window.LPPlanner = {
  normalizeOhlcv,
  poolTvlUsd,
  poolSummary,
  riskForPool,
  ilFromRatio,
  analyzePool,
  analyzeWindow,
  poolHealth,
  yieldProjection,
  clmmPlan,
  exitProbability,
  capitalEfficiency,
};
