// LP Lens front-end. Talks only to same-origin /api endpoints.

const $ = (sel) => document.querySelector(sel);

let currentPool = null; // pool summary
let currentAnalysis = null;
let currentHealth = null;
let currentTokenInfo = null;
let currentSeries24h = [];
let comparePools = []; // last fetched compare set, re-ranked client-side

// --- Watchlist (localStorage): mark an entry, get exit warnings later ------
const WATCH_KEY = 'lplens-watch-v1';

function watchList() {
  try { return JSON.parse(localStorage.getItem(WATCH_KEY)) || []; } catch (_) { return []; }
}

function saveWatchList(list) {
  localStorage.setItem(WATCH_KEY, JSON.stringify(list));
}

function watchEntry(addr) {
  return watchList().find((w) => w.addr === addr) || null;
}

function fmtAgo(ts) {
  const d = (Date.now() - ts) / 86400000;
  if (d < 1 / 24) return 'just now';
  if (d < 1) return `${Math.round(d * 24)}h ago`;
  return `${d.toFixed(1)}d ago`;
}

function ilFromRatioClient(r) {
  if (r <= 0) return -1;
  return (2 * Math.sqrt(r)) / (1 + r) - 1;
}

function fmtUsd(x) {
  if (x == null || isNaN(x)) return '—';
  if (x >= 1e9) return '$' + (x / 1e9).toFixed(2) + 'B';
  if (x >= 1e6) return '$' + (x / 1e6).toFixed(2) + 'M';
  if (x >= 1e3) return '$' + (x / 1e3).toFixed(1) + 'K';
  return '$' + x.toFixed(2);
}

function fmtPct(x, digits = 2) {
  if (x == null || isNaN(x)) return '—';
  return x.toFixed(digits) + '%';
}

// Token logos: image URLs are attached by the API layer (GeckoTerminal /
// CoinGecko images). A missing or broken logo falls back to a letter circle.
function logoHtml(url, sym) {
  const l = (sym || '?').replace(/[^A-Za-z0-9$]/g, '').slice(0, 3).toUpperCase() || '?';
  const img = url ? `<img src="${url}" alt="" loading="lazy" onerror="this.remove()">` : '';
  return `<span class="token-logo"><span class="logo-letter">${l}</span>${img}</span>`;
}
function poolSymbols(name) {
  const parts = String(name || '').split('/').map((s) => s.trim());
  return [parts[0] || '?', parts[1] || ''];
}
function pairLogosHtml(name, logoBase, logoQuote, size) {
  const [bs, qs] = poolSymbols(name);
  return `<span class="token-pair${size ? ' token-pair-' + size : ''}">${logoHtml(logoBase, bs)}${logoHtml(logoQuote, qs)}</span>`;
}

function cls(x) {
  return x == null ? '' : x >= 0 ? 'good' : 'bad';
}

function riskBadges(risk) {
  if (!risk || !risk.length) return '';
  return risk
    .map((f) => `<span class="badge badge-${f.level}" title="${f.text}">⚠ ${f.level === 'danger' ? 'high risk' : 'caution'}</span>`)
    .join(' ');
}

function riskBanner(risk) {
  if (!risk || !risk.length) return '';
  const items = risk.map((f) => `<li class="${f.level}">${f.text}</li>`).join('');
  return `<div class="risk-banner"><b>Risk flags (heuristics, not facts):</b><ul>${items}</ul></div>`;
}

// Static hosting (GitHub Pages) has no /api backend: skip the probe and go
// straight to the in-browser fallback (fallback.js).
let STATIC_MODE = location.hostname.endsWith('.github.io');
async function api(path) {
  if (!STATIC_MODE) {
    let res = null;
    try {
      res = await fetch(path);
    } catch (_) {
      STATIC_MODE = true; // backend unreachable
    }
    if (res && res.ok) return res.json();
    if (res && !STATIC_MODE) {
      const data = await res.json().catch(() => ({}));
      // A static host answers /api/* with a plain 404 page; the real backend
      // always answers JSON with an error field.
      if (res.status === 404 && !data.error) STATIC_MODE = true;
      else throw new Error(data.error || `HTTP ${res.status}`);
    }
  }
  if (window.apiFallback) return window.apiFallback(path);
  throw new Error('backend unavailable');
}

async function doSearch() {
  const q = $('#search-input').value.trim();
  if (!q) return;
  const box = $('#search-results');
  box.innerHTML = '<p class="hint">Searching…</p>';
  try {
    const data = await api('/api/search?q=' + encodeURIComponent(q));
    const pools = (data.data || []).slice(0, 12);
    if (!pools.length) {
      box.innerHTML = '<p class="hint">No pools found.</p>';
      return;
    }
    box.innerHTML = '';
    for (const p of pools) {
      const a = p.attributes;
      const row = document.createElement('div');
      row.className = 'pool-row';
      const tvl = parseFloat(a.reserve_in_usd || '0');
      const vol = parseFloat(a.volume_usd?.h24 || '0');
      const dex = p.relationships?.dex?.data?.id || '';
      row.innerHTML = `${pairLogosHtml(a.name, p.logoBase, p.logoQuote)}<div class="pool-row-text"><div><b>${a.name}</b> <span class="meta">${dex}</span> ${riskBadges(p.risk)}</div>
        <div class="meta">TVL ${fmtUsd(tvl)} · 24h vol ${fmtUsd(vol)}</div></div>`;
      row.onclick = () => loadPool(a.address);
      box.appendChild(row);
    }
  } catch (e) {
    box.innerHTML = `<p class="error">${e.message}</p>`;
  }
}

async function loadPool(address) {
  // clamp the fee tier: 0%..10%, anything else becomes 0
  const feeRaw = parseFloat($('#fee-input').value);
  const fee = Math.min(Math.max(isNaN(feeRaw) ? 0 : feeRaw, 0), 10) / 100;
  let data;
  try {
    data = await api(`/api/pools/${address}/analysis?days=90&fee=${fee}`);
  } catch (e) {
    $('#search-results').innerHTML = `<p class="error">${e.message}</p>`;
    return;
  }
  currentPool = data.pool;
  history.replaceState(null, '', '#pool=' + address);
  currentAnalysis = data.analysis;
  currentHealth = data.health || null;
  currentTokenInfo = data.tokenInfo || null;
  currentSeries24h = data.series24h || [];
  if (currentPool.feePct != null) $('#fee-input').value = currentPool.feePct;
  renderDashboard();
  $('#dashboard').classList.remove('hidden');
  $('#dashboard').scrollIntoView({ behavior: 'smooth' });
}

function renderDashboard() {
  const p = currentPool;
  const series = currentAnalysis.series;
  const w30 = currentAnalysis.windows['30d'];
  const traders = p.transactionsH24 && p.transactionsH24.traders != null ? p.transactionsH24.traders : null;
  $('#pool-header').innerHTML = `
    <div class="crumb">WORKSPACE / POOL OVERVIEW</div>
    <h2 class="pool-title">${pairLogosHtml(p.name, p.logoBase, p.logoQuote, 'lg')} ${p.name}</h2>
    <div class="addr">${p.address}</div>
    <div class="stats">
      <div class="stat"><b>${fmtUsd(p.tvlUsd)}</b><span>TVL</span></div>
      <div class="stat"><b>${fmtUsd(p.volumeH24Usd)}</b><span>24h volume</span><canvas class="spark" id="spark-vol"></canvas></div>
      <div class="stat"><b class="${cls(p.priceChangeH24)}">${fmtPct(p.priceChangeH24)}</b><span>24h price</span><canvas class="spark" id="spark-price"></canvas></div>
      <div class="stat"><b>${p.dex || '—'}</b><span>DEX</span></div>
      <div class="stat"><b>${p.createdAt ? p.createdAt.slice(0, 10) : '—'}</b><span>Pool created</span></div>
      <div class="stat"><b>${traders != null ? traders.toLocaleString() : '—'}</b><span>24h traders</span></div>
      <div class="stat"><b>${w30 && w30.feeAprPct != null ? fmtPct(w30.feeAprPct, 1) : '—'}</b><span>Fee APR (30d est.)</span></div>
    </div>
    ${tokenTrustHtml(currentTokenInfo)}
    ${riskBanner(p.risk)}`;
  const clmmDex = (p.dex || '').toLowerCase();
  $('#clmm-hint').textContent = ['orca', 'meteora', 'raydium'].some((d) => clmmDex.includes(d))
    ? `${p.dex} pools can be concentrated-liquidity (CLMM): a tight range earns more fees than these full-range estimates, with bigger IL. Plan your range accordingly.`
    : '';
  sparkline($('#spark-vol'), series.map((s) => s.v), 'rgba(255,255,255,0.9)');
  sparkline($('#spark-price'), series.map((s) => s.c), p.priceChangeH24 >= 0 ? '#6ee7b7' : '#fda4af');

  renderHealth();
  renderWatchRow();
  renderShareRow();
  renderEntryPanel();
  renderScenarios();

  const cards = $('#window-cards');
  cards.innerHTML = '';
  for (const [label, w] of Object.entries(currentAnalysis.windows)) {
    if (!w) continue;
    const card = document.createElement('div');
    card.className = 'card';
    const netCls = w.netReturnPct == null ? '' : w.netReturnPct >= 0 ? 'chip-good' : 'chip-bad';
    card.innerHTML = `
      <h4>Last ${label}</h4>
      <div class="big ${cls(w.netReturnPct)}">${fmtPct(w.netReturnPct)} net<span class="chip ${netCls}">${w.netReturnPct >= 0 ? '↗' : '↘'} fees ${fmtPct(w.feeReturnPct)}</span></div>
      <dl>
        <dt>Fees earned (est.)</dt><dd class="${cls(w.feeReturnPct)}">+${fmtPct(w.feeReturnPct)}</dd>
        <dt>Impermanent loss</dt><dd class="${cls(w.ilPct)}">${fmtPct(w.ilPct)}</dd>
        <dt>Worst IL mid-window</dt><dd class="bad">${fmtPct(w.worstIlPct)}</dd>
        <dt>Price move</dt><dd class="${cls(w.priceChangePct)}">${fmtPct(w.priceChangePct)}</dd>
        <dt>Fee APR (est.)</dt><dd>${fmtPct(w.feeAprPct, 1)}</dd>
        <dt>Fees recover worst IL in</dt><dd>${w.breakEvenDays != null ? '~' + w.breakEvenDays + ' days' : (w.worstIlPct < 0 ? 'not in window' : '—')}</dd>
        <dt>Volatility (ann.)</dt><dd>${fmtPct(w.volAnnPct, 0)}</dd>
        <dt>Avg daily volume</dt><dd>${fmtUsd(w.avgDailyVolumeUsd)}</dd>
      </dl>`;
    cards.appendChild(card);
  }

  drawPriceChart(chartSeriesFor(chartDays));
  renderChartTabs();
  drawIlChart();
  initRangeSection();
  loadCompare();
}

// What-if scenarios: IL + estimated 30d fees at standard price moves.
// Uses the 30d window's fee APR; honest because both sides are shown.
function renderScenarios() {
  const box = $('#scenarios');
  const w = currentAnalysis?.windows?.['30d'];
  if (!box) return;
  if (!w || w.feeAprPct == null) { box.innerHTML = '<p class="hint">Load a pool with enough history to see scenarios.</p>'; return; }
  const moves = [-50, -25, 0, 25, 50, 100];
  const fee30 = (w.feeAprPct / 365) * 30;
  const rows = moves.map((m) => {
    const il = ilFromRatioClient(1 + m / 100) * 100;
    const net = fee30 + il;
    return `<tr>
      <td class="${cls(m)}">${m >= 0 ? '+' : ''}${m}%</td>
      <td class="bad">${fmtPct(il)}</td>
      <td class="good">+${fmtPct(fee30)}</td>
      <td class="${cls(net)}"><b>${fmtPct(net)}</b></td>
    </tr>`;
  }).join('');
  box.innerHTML = `<table>
    <tr><th>Price move (30d)</th><th>IL</th><th>Fees (est.)</th><th>Net</th></tr>
    ${rows}</table>
  <p class="hint">Fees assume the 30d-average volume and current TVL hold for a month; IL is exact for a full-range position at that move.</p>`;
}

// Pool health banner: volume trend over the last 14 days of candles.
function renderHealth() {
  const box = $('#health-banner');
  const h = currentHealth;
  if (!h) { box.innerHTML = ''; return; }
  const label = { healthy: 'Healthy', cooling: 'Cooling down', dying: 'Dying / dead' }[h.status] || h.status;
  const vol = h.volTrendPct != null ? `${h.volTrendPct >= 0 ? '+' : ''}${h.volTrendPct.toFixed(0)}%` : '—';
  const price = h.priceTrendPct != null ? `${h.priceTrendPct >= 0 ? '+' : ''}${h.priceTrendPct.toFixed(1)}%` : '—';
  const items = h.flags.map((f) => `<li class="${f.level}">${f.text}</li>`).join('');
  box.innerHTML = `<div class="health health-${h.status}">
    <b>Pool health: ${label}</b>
    <span class="meta">7d volume trend ${vol} · 14d price drift ${price}</span>
    ${items ? `<ul>${items}</ul>` : ''}
  </div>`;
}

// Watch row: mark entry / unwatch.
function renderWatchRow() {
  const box = $('#watch-row');
  const w = watchEntry(currentPool.address);
  if (w) {
    box.innerHTML = `<div class="watch-row"><span class="chip chip-good">Watching since ${new Date(w.ts).toISOString().slice(0, 10)} (${fmtAgo(w.ts)})</span>
      <button id="unwatch-btn" class="link-btn">Remove from watchlist</button></div>`;
    $('#unwatch-btn').onclick = () => {
      saveWatchList(watchList().filter((x) => x.addr !== currentPool.address));
      renderWatchRow();
      renderEntryPanel();
      renderWatchlist();
    };
  } else {
    box.innerHTML = `<div class="watch-row"><button id="watch-btn">☆ Watch &amp; mark entry</button>
      <span class="hint">Saves today's price, TVL and volume as your entry; you get exit warnings when they break down.</span></div>`;
    $('#watch-btn').onclick = () => {
      const series = currentAnalysis.series;
      const entryPrice = series.length ? series[series.length - 1].c : null;
      const list = watchList().filter((x) => x.addr !== currentPool.address);
      list.push({
        addr: currentPool.address,
        name: currentPool.name,
        dex: currentPool.dex,
        logoBase: currentPool.logoBase || null,
        logoQuote: currentPool.logoQuote || null,
        entryPrice,
        tvlUsd: currentPool.tvlUsd,
        volumeH24Usd: currentPool.volumeH24Usd,
        rangeLow: pendingWatchRange ? pendingWatchRange.low : null,
        rangeHigh: pendingWatchRange ? pendingWatchRange.high : null,
        ts: Date.now(),
      });
      pendingWatchRange = null;
      saveWatchList(list);
      renderWatchRow();
      renderEntryPanel();
      renderWatchlist();
    };
  }
}

// Entry panel + exit alerts for a watched pool.
function renderEntryPanel() {
  const box = $('#entry-panel');
  const w = watchEntry(currentPool.address);
  if (!w) { box.innerHTML = ''; return; }
  const series = currentAnalysis.series;
  const nowPrice = series.length ? series[series.length - 1].c : null;
  const alerts = [];

  // Metric breakdowns vs the saved entry snapshot.
  if (w.tvlUsd > 0 && currentPool.tvlUsd / w.tvlUsd - 1 <= -0.3) {
    alerts.push(`TVL down ${Math.abs((currentPool.tvlUsd / w.tvlUsd - 1) * 100).toFixed(0)}% since your entry — liquidity is leaving`);
  }
  if (w.volumeH24Usd > 0 && currentPool.volumeH24Usd / w.volumeH24Usd - 1 <= -0.6) {
    alerts.push(`24h volume down ${Math.abs((currentPool.volumeH24Usd / w.volumeH24Usd - 1) * 100).toFixed(0)}% since your entry — fee income collapsed`);
  }
  if (currentPool.risk.some((f) => f.level === 'danger')) {
    alerts.push('A high-risk flag is active on this pool right now');
  }
  if (currentHealth && currentHealth.status === 'dying') {
    alerts.push('Pool health reads dying: multiple zero-volume days this week');
  }
  if (w.rangeLow != null && w.rangeHigh != null && nowPrice != null) {
    if (nowPrice < w.rangeLow) {
      alerts.push(`Price $${nowPrice.toPrecision(4)} is BELOW your range ($${w.rangeLow.toPrecision(4)} - $${w.rangeHigh.toPrecision(4)}) - a CLMM position here is earning no fees and sitting in one asset`);
    } else if (nowPrice > w.rangeHigh) {
      alerts.push(`Price $${nowPrice.toPrecision(4)} is ABOVE your range ($${w.rangeLow.toPrecision(4)} - $${w.rangeHigh.toPrecision(4)}) - a CLMM position here is earning no fees and sitting in one asset`);
    }
  }

  let perf = '';
  if (w.entryPrice && nowPrice) {
    const move = (nowPrice / w.entryPrice - 1) * 100;
    const il = ilFromRatioClient(nowPrice / w.entryPrice) * 100;
    perf = `<div class="stats entry-stats">
      <div class="stat"><b class="${cls(move)}">${fmtPct(move, 1)}</b><span>price since entry</span></div>
      <div class="stat"><b class="${cls(il)}">${fmtPct(il, 2)}</b><span>est. IL since entry</span></div>
      <div class="stat"><b>${fmtUsd(w.tvlUsd)} → ${fmtUsd(currentPool.tvlUsd)}</b><span>TVL then → now</span></div>
    </div>`;
  }

  const alertHtml = alerts.length
    ? `<div class="risk-banner exit-banner"><b>Exit warning — consider reviewing this position:</b><ul>${alerts.map((a) => `<li class="danger">${a}</li>`).join('')}</ul></div>`
    : '<p class="hint">No exit signals: TVL, volume and risk flags are holding vs your entry.</p>';

  const rangeLine = w.rangeLow != null && w.rangeHigh != null
    ? `<p class="hint">Saved CLMM range: $${w.rangeLow.toPrecision(4)} - $${w.rangeHigh.toPrecision(4)}${nowPrice != null ? (nowPrice >= w.rangeLow && nowPrice <= w.rangeHigh ? ' · price inside range now' : ' · price OUTSIDE range now') : ''}</p>`
    : '';
  box.innerHTML = `<div class="entry-panel"><h3>Your entry (${fmtAgo(w.ts)})</h3>${rangeLine}${perf}${alertHtml}</div>`;
}

// Home watchlist: refetch each pool's headline numbers, flag breakdowns.
async function renderWatchlist() {
  const section = $('#watchlist-section');
  const box = $('#watchlist');
  const list = watchList();
  if (!list.length) { section.classList.add('hidden'); return; }
  section.classList.remove('hidden');
  box.innerHTML = '<p class="hint">Checking watched pools…</p>';
  const rows = [];
  for (const w of list) {
    try {
      const data = await api(`/api/pools/${w.addr}`);
      const a = data.data.attributes;
      const tvl = parseFloat(a.reserve_in_usd || '0');
      const vol = parseFloat(a.volume_usd?.h24 || '0');
      const priceNow = a.base_token_price_usd != null ? parseFloat(a.base_token_price_usd) : null;
      const alerts = [];
      if (w.tvlUsd > 0 && tvl / w.tvlUsd - 1 <= -0.3) alerts.push(`TVL ${Math.abs((tvl / w.tvlUsd - 1) * 100).toFixed(0)}%↓`);
      if (w.volumeH24Usd > 0 && vol / w.volumeH24Usd - 1 <= -0.6) alerts.push(`vol ${Math.abs((vol / w.volumeH24Usd - 1) * 100).toFixed(0)}%↓`);
      if (tvl > 0 && tvl < 5000) alerts.push('dust TVL');
      if (w.rangeLow != null && w.rangeHigh != null && priceNow != null && (priceNow < w.rangeLow || priceNow > w.rangeHigh)) {
        alerts.push('price out of range');
      }
      rows.push({ w, tvl, vol, alerts });
    } catch (_) {
      rows.push({ w, tvl: null, vol: null, alerts: ['pool unreachable'] });
    }
  }
  box.innerHTML = rows.map(({ w, tvl, vol, alerts }) => {
    const warn = alerts.length ? `<span class="badge badge-warn">⚠ ${alerts.join(' · ')}</span>` : '<span class="chip chip-good">holding</span>';
    return `<div class="pool-row" data-addr="${w.addr}">
      ${pairLogosHtml(w.name, w.logoBase, w.logoQuote)}<div class="pool-row-text"><div><b>${w.name}</b> <span class="meta">${w.dex || ''}</span> ${warn}</div>
      <div class="meta">TVL ${tvl != null ? fmtUsd(tvl) : '—'} · 24h vol ${vol != null ? fmtUsd(vol) : '—'} · entry ${fmtAgo(w.ts)}</div></div>
    </div>`;
  }).join('');
  box.querySelectorAll('.pool-row').forEach((r) => { r.onclick = () => loadPool(r.dataset.addr); });
}

// Token trust signals from CoinGecko token info: GT score, holders,
// top-10 concentration (high concentration = dump risk for the LP).
function tokenTrustHtml(ti) {
  if (!ti || ti.gtScore == null) return '';
  const holders = ti.holders != null ? ti.holders.toLocaleString() : '—';
  const top10 = ti.top10Pct != null ? ti.top10Pct.toFixed(1) + '%' : '—';
  const scoreTone = ti.gtScore >= 70 ? 'chip-good' : ti.gtScore >= 40 ? 'chip-warn' : 'chip-bad';
  const concWarn = ti.top10Pct != null && ti.top10Pct >= 50
    ? ` <span class="badge badge-warn" title="Top-10 wallets hold ${ti.top10Pct.toFixed(1)}% of supply">concentrated</span>` : '';
  return `<div class="token-trust">
    <span class="chip ${scoreTone}">CoinGecko score ${ti.gtScore}</span>
    <span class="meta">${ti.name || ''} · ${holders} holders · top-10 hold ${top10}</span>${concWarn}
  </div>`;
}

// Tiny sparkline on a canvas (values oldest-first).
function sparkline(canvas, values, color) {
  if (!canvas || !values || values.length < 2) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width = 120, h = canvas.height = 28;
  const min = Math.min(...values), max = Math.max(...values);
  ctx.clearRect(0, 0, w, h);
  ctx.beginPath();
  values.forEach((v, i) => {
    const x = (i / (values.length - 1)) * w;
    const y = h - 2 - ((v - min) / (max - min || 1)) * (h - 4);
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

// Chart tab state: slice the price series to the selected window.
let chartDays = 30;

function sliceSeriesDays(series, days) {
  if (!series.length) return series;
  const cutoff = series[series.length - 1].t - days * 86400;
  const sliced = series.filter((k) => k.t >= cutoff);
  return sliced.length >= 2 ? sliced : series.slice(-2);
}

function chartSeriesFor(days) {
  if (days === 1) return currentSeries24h.length >= 2 ? currentSeries24h : sliceSeriesDays(currentAnalysis.series, 2);
  return sliceSeriesDays(currentAnalysis.series, days);
}

function renderChartTabs() {
  document.querySelectorAll('.chart-tab').forEach((b) => {
    b.classList.toggle('active', parseInt(b.dataset.days, 10) === chartDays);
    b.onclick = () => {
      chartDays = parseInt(b.dataset.days, 10);
      drawPriceChart(chartSeriesFor(chartDays));
      renderChartTabs();
    };
  });
}

function drawAxes(ctx, w, h, pad) {
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad, pad);
  ctx.lineTo(pad, h - pad);
  ctx.lineTo(w - pad, h - pad);
  ctx.stroke();
}

function drawPriceChart(series) {
  const c = $('#price-chart');
  const ctx = c.getContext('2d');
  const w = c.width, h = c.height, pad = 34;
  ctx.clearRect(0, 0, w, h);
  if (!series || series.length < 2) return;
  const closes = series.map((s) => s.c);
  const min = Math.min(...closes), max = Math.max(...closes);
  const x = (i) => pad + (i / (closes.length - 1)) * (w - 2 * pad);
  const y = (v) => h - pad - ((v - min) / (max - min || 1)) * (h - 2 * pad);
  drawAxes(ctx, w, h, pad);
  const grad = ctx.createLinearGradient(0, pad, 0, h - pad);
  grad.addColorStop(0, 'rgba(255,255,255,0.28)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.beginPath();
  closes.forEach((v, i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))));
  ctx.lineTo(x(closes.length - 1), h - pad);
  ctx.lineTo(x(0), h - pad);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  closes.forEach((v, i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))));
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.font = '11px sans-serif';
  ctx.fillText(max.toPrecision(4), 4, y(max) + 4);
  ctx.fillText(min.toPrecision(4), 4, y(min) + 4);
}

function drawIlChart() {
  const c = $('#il-chart');
  const ctx = c.getContext('2d');
  const w = c.width, h = c.height, pad = 34;
  ctx.clearRect(0, 0, w, h);
  drawAxes(ctx, w, h, pad);
  // x axis: price move -80% .. +400% (log-ish spacing via ratio r in [0.2, 5])
  const rMin = 0.2, rMax = 5;
  const ilMax = 0.0;
  const ilMin = -0.45;
  const x = (r) => pad + ((Math.log(r) - Math.log(rMin)) / (Math.log(rMax) - Math.log(rMin))) * (w - 2 * pad);
  const y = (il) => pad + ((ilMax - il) / (ilMax - ilMin)) * (h - 2 * pad);
  ctx.strokeStyle = '#fda4af';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i <= 100; i++) {
    const r = Math.exp(Math.log(rMin) + (i / 100) * (Math.log(rMax) - Math.log(rMin)));
    const il = (2 * Math.sqrt(r)) / (1 + r) - 1;
    const px = x(r), py = y(Math.max(il, ilMin));
    i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.font = '11px sans-serif';
  ctx.fillText('-80%', x(0.2) - 8, h - 10);
  ctx.fillText('0%', x(1) - 6, h - 10);
  ctx.fillText('+400%', x(5) - 16, h - 10);
  ctx.fillText('price move →', w / 2 - 26, h - 10 + 0);
  ctx.fillText('0%', 6, y(0) + 4);
  ctx.fillText('-45%', 6, y(-0.45) + 4);
}

async function loadCompare() {
  const box = $('#compare-table');
  if (!currentPool.baseToken) {
    box.innerHTML = '<p class="hint">No base token info.</p>';
    return;
  }
  box.innerHTML = '<p class="hint">Loading…</p>';
  try {
    const fee = (parseFloat($('#fee-input').value) || 0) / 100;
    const data = await api(`/api/tokens/${currentPool.baseToken}/pools?fee=${fee}`);
    if (!data.pools.length) {
      box.innerHTML = '<p class="hint">No other pools.</p>';
      return;
    }
    for (const p of data.pools) {
      p._feeApr = p.tvlUsd > 0 ? ((p.volumeH24Usd * (p.feePct != null ? p.feePct / 100 : fee)) / p.tvlUsd) * 365 * 100 : null;
      p._ageDays = p.createdAt ? (Date.now() - Date.parse(p.createdAt)) / 86400000 : 0;
    }
    comparePools = data.pools;
    renderCompare(data.dangerCount);
  } catch (e) {
    box.innerHTML = `<p class="error">${e.message}</p>`;
  }
}

// Profile scoring: transparent heuristics, re-ranks the compare table.
// conservative = survive first (size, age, sane turnover); degen = raw fee yield.
function profileScore(p, profile) {
  if (p.risk.some((f) => f.level === 'danger')) return -Infinity;
  const warns = p.risk.filter((f) => f.level === 'warn').length;
  const tvlScore = p.tvlUsd > 0 ? Math.log10(p.tvlUsd) : 0;
  const feeApr = p._feeApr || 0;
  const ratio = p.tvlUsd > 0 ? p.volumeH24Usd / p.tvlUsd : 0;
  const ageScore = Math.min(p._ageDays, 90) / 15;
  if (profile === 'conservative') {
    return tvlScore * 2 + ageScore + Math.min(feeApr, 60) / 30 - warns * 3 - (ratio > 8 ? 4 : 0);
  }
  if (profile === 'degen') {
    return feeApr / 10 + Math.min(ratio, 20) - warns * 1;
  }
  // balanced
  return Math.min(feeApr, 150) / 15 + tvlScore + ageScore / 2 - warns * 2 - (ratio > 12 ? 3 : 0);
}

const PROFILE_EXPLAIN = {
  conservative: 'Ranks by survival: deep TVL, pool age, sane turnover; fee yield is a tiebreaker.',
  balanced: 'Blends fee yield with TVL, age and risk flags.',
  degen: 'Ranks by raw fee APR and turnover; expects high risk. High-risk pools stay hidden.',
};

// Donut: TVL share by DEX across the compare set (composition of venues).
const DONUT_COLORS = ['#38bdf8', '#34d399', '#a78bfa', '#fbbf24', '#f472b6', '#94a3b8'];

function drawDexDonut(pools) {
  const c = $('#dex-donut');
  if (!c) return;
  const ctx = c.getContext('2d');
  const w = c.width, h = c.height;
  ctx.clearRect(0, 0, w, h);
  const live = pools.filter((p) => p.tvlUsd > 0 && !p.risk.some((f) => f.level === 'danger'));
  const legendEl = $('#dex-donut-legend');
  if (!live.length) { if (legendEl) legendEl.innerHTML = ''; return; }
  const byDex = {};
  for (const p of live) byDex[p.dex || 'other'] = (byDex[p.dex || 'other'] || 0) + p.tvlUsd;
  const entries = Object.entries(byDex).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((a, [, v]) => a + v, 0);
  const cx = w / 2, cy = h / 2, r = Math.min(w, h) / 2 - 8, inner = r * 0.62;
  let angle = -Math.PI / 2;
  entries.forEach(([dex, v], i) => {
    const span = (v / total) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(cx, cy, r, angle, angle + span);
    ctx.arc(cx, cy, inner, angle + span, angle, true);
    ctx.closePath();
    ctx.fillStyle = DONUT_COLORS[i % DONUT_COLORS.length];
    ctx.fill();
    angle += span;
  });
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 16px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(live.length + ' pools', cx, cy - 2);
  ctx.font = '11px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.fillText('by DEX TVL', cx, cy + 14);
  ctx.textAlign = 'left';
  const legend = legendEl;
  if (legend) {
    legend.innerHTML = entries.map(([dex, v], i) =>
      `<div class="legend-row"><span class="dot" style="background:${DONUT_COLORS[i % DONUT_COLORS.length]}"></span>${dex} <span class="meta">${((v / total) * 100).toFixed(0)}% · ${fmtUsd(v)}</span></div>`
    ).join('');
  }
}

function renderCompare(dangerCount) {
  const box = $('#compare-table');
  const profile = $('#profile-select').value;
  $('#profile-explainer').textContent = PROFILE_EXPLAIN[profile] || '';
  const sorted = [...comparePools].sort((a, b) => profileScore(b, profile) - profileScore(a, profile));
  drawDexDonut(comparePools);
  let bestShown = false;
  const rows = sorted
    .map((p) => {
      const ratio = p.tvlUsd > 0 ? p.volumeH24Usd / p.tvlUsd : 0;
      const danger = p.risk.some((f) => f.level === 'danger');
      let best = '';
      if (!danger && !bestShown) { best = ' <span class="chip chip-good">best for profile</span>'; bestShown = true; }
      const vs = p.address !== currentPool.address ? ` <button class="vs-btn" data-addr="${p.address}" title="Compare head-to-head with the loaded pool">VS</button>` : '';
      return `<tr class="clickable${danger ? ' danger-row hidden-danger' : ''}" data-addr="${p.address}" title="${p.risk.map((f) => f.text).join(' · ')}">
        <td>${pairLogosHtml(p.name, p.logoBase, p.logoQuote)} ${p.name} <span class="meta">(${p.dex || ''})</span>${best} ${riskBadges(p.risk)}${vs}</td>
        <td>${fmtUsd(p.tvlUsd)}</td>
        <td>${fmtUsd(p.volumeH24Usd)}</td>
        <td>${(ratio * 100).toFixed(1)}%</td>
        <td>${p.feePct != null ? p.feePct + '%' : '—'}</td>
        <td>${p._feeApr != null ? p._feeApr.toFixed(1) + '%' : '—'}</td>
        <td class="${cls(p.priceChangeD7)}">${p.priceChangeD7 != null ? fmtPct(p.priceChangeD7, 1) : '—'}</td>
      </tr>`;
    })
    .join('');
  const dangerNote = dangerCount
    ? `<label class="show-danger"><input type="checkbox" id="show-danger"> Show ${dangerCount} high-risk pool${dangerCount > 1 ? 's' : ''} (hidden: likely fake reserves)</label>`
    : '';
  box.innerHTML = `${dangerNote}<table>
    <tr><th>Pool</th><th>TVL</th><th>24h vol</th><th>Vol/TVL</th><th>Fee</th><th>Fee APR est.</th><th>7d chg</th></tr>
    ${rows}</table>`;
  const tgl = box.querySelector('#show-danger');
  if (tgl) tgl.onchange = () => box.querySelectorAll('.hidden-danger').forEach((r) => r.classList.toggle('danger-show', tgl.checked));
  box.querySelectorAll('tr.clickable').forEach((tr) => {
    tr.onclick = (e) => {
      if (e.target.classList && e.target.classList.contains('vs-btn')) return;
      loadPool(tr.dataset.addr);
    };
  });
  box.querySelectorAll('.vs-btn').forEach((b) => { b.onclick = () => runH2H(b.dataset.addr); });
}

function runSim() {
  let amount = parseFloat($('#sim-amount').value);
  if (!(amount > 0)) amount = 1000; // 0, negative or NaN -> sane default
  const win = $('#sim-window').value;
  const w = currentAnalysis?.windows?.[win];
  const out = $('#sim-output');
  if (!w) {
    out.innerHTML = '<p class="error">Load a pool first.</p>';
    return;
  }
  const fees = (w.feeReturnPct || 0) / 100 * amount;
  const ilLoss = w.ilPct / 100 * amount;
  const lpValue = amount + fees + ilLoss;
  const hodlValue = amount * (1 + w.priceChangePct / 200); // 50/50 HODL of the pair
  // Honesty check (bukanpamanmu's rule: results must not be too pretty):
  // if the window contains dead days, fee income there was ~0 for everyone.
  let deadNote = '';
  if (currentHealth && (currentHealth.status === 'dying' || currentHealth.zeroVolDays > 0)) {
    deadNote = `<p class="error">Caution: this pool had ${currentHealth.zeroVolDays} zero-volume day(s) in the last week. Fee estimates assume window-average volume; realized fees on dead days are ~0 and future volume may not return.</p>`;
  }
  // Daily yield projection from the window's fee APR (fees only, linear).
  let yieldRows = '';
  if (w.feeAprPct != null) {
    const perDay = (amount * (w.feeAprPct / 100)) / 365;
    yieldRows = `<tr><td>Projected fees per day</td><td class="good">+$${perDay.toFixed(2)}</td><td class="good">${fmtPct(w.feeAprPct, 1)} APR</td></tr>
    <tr><td>Projected fees per 30 days</td><td class="good">+$${(perDay * 30).toFixed(2)}</td><td></td></tr>`;
  }
  out.innerHTML = `<table>
    <tr><th>$${amount.toLocaleString()} full-range LP, ${win} replay</th><th>USD</th><th>%</th></tr>
    <tr><td>Estimated fees earned</td><td class="good">+$${fees.toFixed(2)}</td><td class="good">+${fmtPct(w.feeReturnPct)}</td></tr>
    <tr><td>Impermanent loss vs HODL</td><td class="bad">$${ilLoss.toFixed(2)}</td><td class="bad">${fmtPct(w.ilPct)}</td></tr>
    <tr><td><b>LP position value now (est.)</b></td><td><b>$${lpValue.toFixed(2)}</b></td><td class="${cls(w.netReturnPct)}"><b>${fmtPct(w.netReturnPct)}</b></td></tr>
    <tr><td>50/50 HODL value (reference)</td><td>$${hodlValue.toFixed(2)}</td><td>${fmtPct(w.priceChangePct / 2)}</td></tr>
    <tr><td>Your share of the pool</td><td colspan="2">${currentPool.tvlUsd > 0 ? (amount / currentPool.tvlUsd * 100).toFixed(4) + '% of TVL' : '—'}</td></tr>
    ${yieldRows}
  </table>
  <p class="hint">Replay of the last ${win}: enters at the window's first daily close and holds to the latest close. Fees are estimated from average daily volume × fee tier ÷ TVL. Daily projections assume volume and TVL stay at window averages.</p>${deadNote}`;
}

// Swap cost check: price impact of a swap of $x on a constant-product pool
// with ~TVL/2 depth per side, plus the pool fee. Impact = x / (depth + x).
// This is what a trader pays before routing through this pool - and what the
// LP earns the fee side of. Spot reference: current TVL, both sides in USD.
function runSwapCost() {
  const out = $('#swap-output');
  if (!currentPool) {
    out.innerHTML = '<p class="error">Load a pool first.</p>';
    return;
  }
  const x = parseFloat($('#swap-amount').value) || 0;
  const depth = currentPool.tvlUsd / 2;
  if (!(x > 0) || !(depth > 0)) {
    out.innerHTML = '<p class="error">Need a positive swap size and pool TVL.</p>';
    return;
  }
  const impactPct = (x / (depth + x)) * 100;
  const feeInput = parseFloat($('#fee-input').value);
  const feePct = currentPool.feePct != null ? currentPool.feePct : Math.min(Math.max(isNaN(feeInput) ? 0 : feeInput, 0), 10);
  const feeTier = feePct / 100;
  const feeUsd = x * feeTier;
  const impactUsd = (x * impactPct) / 100;
  const total = feeUsd + impactUsd;
  const tone = impactPct >= 5 ? 'bad' : impactPct >= 1 ? 'warn-text' : 'good';
  out.innerHTML = `<table>
    <tr><th>Swap $${x.toLocaleString()} on ${currentPool.name}</th><th>Cost</th></tr>
    <tr><td>Pool fee (${(feeTier * 100).toFixed(2)}%)</td><td>$${feeUsd.toFixed(2)}</td></tr>
    <tr><td>Price impact (slippage, est.)</td><td class="${tone}">$${impactUsd.toFixed(2)} (${impactPct.toFixed(2)}%)</td></tr>
    <tr><td><b>Total swap cost</b></td><td><b>$${total.toFixed(2)} (${((total / x) * 100).toFixed(2)}%)</b></td></tr>
  </table>
  <p class="hint">Constant-product estimate with $${Math.round(depth).toLocaleString()} depth per side (TVL ÷ 2). Real routers may split across pools; CLMM pools concentrate depth, so their impact can be lower near the current price.</p>`;
}

// Fee presets: the tiers Solana LPs actually pick (Orca whirlpools, Raydium,
// Meteora). One tap sets the tier and recalculates.
document.querySelectorAll('.fee-preset').forEach((b) => {
  b.onclick = () => {
    $('#fee-input').value = b.dataset.fee;
    if (currentPool) loadPool(currentPool.address);
  };
});

$('#search-btn').onclick = doSearch;
$('#search-input').addEventListener('keydown', (e) => e.key === 'Enter' && doSearch());
$('#fee-apply').onclick = () => currentPool && loadPool(currentPool.address);
$('#sim-run').onclick = runSim;
$('#swap-run').onclick = runSwapCost;
$('#profile-select').onchange = () => { if (comparePools.length) renderCompare(comparePools.filter((p) => p.risk.some((f) => f.level === 'danger')).length); };


// --- CLMM range planner -----------------------------------------------------
// Server does the math (volatility from this pool's own candles); the UI
// presets ranges around the current price and can save the range into a
// watch entry so exit warnings fire when the price leaves it.
let pendingWatchRange = null; // {low, high} staged for the next Watch click
let lastRangePrice = null;

function currentPoolPrice() {
  const series = currentAnalysis?.series || [];
  return series.length ? series[series.length - 1].c : null;
}

function setRangeInputs(low, high) {
  $('#range-low').value = low != null ? Number(low.toPrecision(6)) : '';
  $('#range-high').value = high != null ? Number(high.toPrecision(6)) : '';
}

async function runRange() {
  const out = $('#range-output');
  if (!currentPool) { out.innerHTML = '<p class="error">Load a pool first.</p>'; return; }
  const low = parseFloat($('#range-low').value);
  const high = parseFloat($('#range-high').value);
  if (!(low > 0) || !(high > 0) || high <= low) {
    out.innerHTML = '<p class="error">Enter a range with 0 &lt; low &lt; high (USD price of the base token).</p>';
    return;
  }
  out.innerHTML = '<p class="hint">Estimating from pool volatility…</p>';
  try {
    const fee = (parseFloat($('#fee-input').value) || 0) / 100;
    const d = await api(`/api/pools/${currentPool.address}/range?low=${low}&high=${high}&fee=${fee}`);
    const pl = d.plan;
    lastRangePrice = d.price;
    const verdictChip = pl.verdict ? `<span class="chip chip-${pl.verdict.tone === 'danger' ? 'bad' : pl.verdict.tone === 'warn' ? 'warn' : pl.verdict.tone === 'good' ? 'good' : 'warn'}">${pl.verdict.tone}</span>` : '';
    const row = (k, v, c) => `<tr><td>${k}</td><td class="${c || ''}"><b>${v}</b></td></tr>`;
    const feeRows = pl.fee30dClmmPct != null
      ? row('Est. fees next 30d, full range', '+' + fmtPct(pl.fee30dFullPct), 'good')
        + row(`Est. fees next 30d, your range (~${pl.expectedDaysInRange30} of 30 days in range)`, '+' + fmtPct(pl.fee30dClmmPct), 'good')
      : row('Est. fees next 30d', '— (no fee estimate for this pool)');
    out.innerHTML = `
      <div class="risk-banner range-verdict"><b>Range verdict:</b> ${verdictChip} ${pl.verdict ? pl.verdict.text : ''}</div>
      <table>
        <tr><th>Range $${low.toPrecision(4)} - $${high.toPrecision(4)} (price now $${d.price.toPrecision(4)})</th><th></th></tr>
        ${row('Capital efficiency vs full range', '~' + pl.capitalEfficiency + '×')}
        ${row('Range width', fmtPct(pl.widthPct, 1))}
        ${row('Room before exit', `-${pl.distLowPct}% / +${pl.distHighPct}%`)}
        ${row('Daily volatility (30d history)', fmtPct(d.sigmaDailyPct, 1))}
        ${row('Chance price leaves range in 7d', pl.pExit7Pct != null ? fmtPct(pl.pExit7Pct, 0) : '—', pl.pExit7Pct != null && pl.pExit7Pct >= 50 ? 'bad' : '')}
        ${row('Chance price leaves range in 30d', pl.pExit30Pct != null ? fmtPct(pl.pExit30Pct, 0) : '—', pl.pExit30Pct != null && pl.pExit30Pct >= 50 ? 'bad' : '')}
        ${row('Median days until exit (estimate)', pl.medianDaysToExit != null ? '~' + pl.medianDaysToExit + ' days' : '—')}
        ${feeRows}
      </table>
      <div class="watch-row">
        <button id="range-watch-btn">☆ Watch this pool with this range</button>
        <span class="hint">Adds to your watchlist with the range attached, so the exit warning fires when the price leaves it. Each rebalance in reality costs swap fees and realizes IL.</span>
      </div>
      <p class="hint">Estimates only: fees use the pool's 30d average volume and current TVL; exit odds assume volatility stays near its recent level and price follows a random walk. The efficiency multiplier applies to IL and price sensitivity too, not just fees.</p>`;
    $('#range-watch-btn').onclick = () => {
      pendingWatchRange = { low, high };
      const w = watchEntry(currentPool.address);
      if (w) {
        const list = watchList().map((x) => x.addr === currentPool.address ? { ...x, rangeLow: low, rangeHigh: high } : x);
        saveWatchList(list);
        pendingWatchRange = null;
        renderWatchRow(); renderEntryPanel(); renderWatchlist();
      } else {
        $('#watch-btn')?.click();
      }
      renderWatchRow(); renderEntryPanel(); renderWatchlist();
    };
  } catch (e) {
    out.innerHTML = `<p class="error">${e.message}</p>`;
  }
}

function initRangeSection() {
  const price = currentPoolPrice();
  $('#range-price-hint').textContent = price != null ? `current price $${price.toPrecision(4)}` : '';
  if (price != null && (!$('#range-low').value || !$('#range-high').value)) {
    setRangeInputs(price * 0.9, price * 1.1); // sensible default: ±10%
  }
  const w = watchEntry(currentPool.address);
  if (w && w.rangeLow != null && w.rangeHigh != null) setRangeInputs(w.rangeLow, w.rangeHigh);
}

document.querySelectorAll('.range-preset').forEach((b) => {
  b.onclick = () => {
    const price = lastRangePrice || currentPoolPrice();
    if (price == null) return;
    const pct = parseFloat(b.dataset.pct) / 100;
    setRangeInputs(price * (1 - pct), price * (1 + pct));
    runRange();
  };
});
$('#range-run').onclick = runRange;

// --- Wallet scanner (read-only public data) ---------------------------------
async function runWallet() {
  const addr = $('#wallet-input').value.trim();
  const out = $('#wallet-output');
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr)) {
    out.innerHTML = '<p class="error">That does not look like a Solana address (base58, 32-44 chars).</p>';
    return;
  }
  out.innerHTML = '<p class="hint">Scanning public on-chain data…</p>';
  try {
    const d = await api(`/api/wallet/${addr}/positions`);
    if (d.partial) {
      out.innerHTML = `
        <div class="stats entry-stats">
          <div class="stat"><b>${d.solBalance.toLocaleString()} SOL</b><span>SOL balance</span></div>
        </div>
        <div class="risk-banner"><b>Balance only:</b> ${d.coverageNote}</div>`;
      return;
    }
    const rows = d.positions.slice(0, 25).map((x) => `<tr>
      <td>${logoHtml(x.image, x.symbol)} ${x.name || '—'} <span class="meta">${x.symbol || ''}</span> ${x.isLp ? '<span class="chip chip-warn">LP token</span>' : ''}</td>
      <td>${x.amount >= 1000 ? x.amount.toLocaleString(undefined, { maximumFractionDigits: 2 }) : Number(x.amount.toPrecision(4))}</td>
      <td>${x.priceUsd != null ? '$' + (x.priceUsd >= 0.01 ? x.priceUsd.toFixed(4) : x.priceUsd.toPrecision(3)) : '—'}</td>
      <td>${x.valueUsd != null ? fmtUsd(x.valueUsd) : '—'}</td>
    </tr>`).join('');
    const scanNote = d.tokenAccounts > d.scanned
      ? `<p class="hint">This wallet has ${d.tokenAccounts} token accounts; the ${d.scanned} largest balances were scanned (API limits). LP tokens in the unscanned tail are not shown.</p>` : '';
    const lpSummary = d.lpCount
      ? `<b>${d.lpCount} LP token${d.lpCount > 1 ? 's' : ''} found, est. value ${fmtUsd(d.lpValueUsd)}.</b>`
      : '<b>No fungible LP tokens found among the scanned balances.</b>';
    out.innerHTML = `
      <div class="stats entry-stats">
        <div class="stat"><b>${d.solBalance.toLocaleString()} SOL</b><span>SOL balance</span></div>
        <div class="stat"><b>${d.tokenAccounts}</b><span>token accounts</span></div>
        <div class="stat"><b>${d.lpCount}</b><span>LP tokens</span></div>
        <div class="stat"><b>${fmtUsd(d.lpValueUsd)}</b><span>LP value (est.)</span></div>
      </div>
      <p>${lpSummary}</p>
      ${rows ? `<table><tr><th>Token</th><th>Amount</th><th>Price</th><th>Value</th></tr>${rows}</table>` : '<p class="hint">No token balances found.</p>'}
      ${scanNote}
      <div class="risk-banner"><b>Coverage, honestly:</b> ${d.coverageNote}
        For NFT-based positions, open <a href="${d.solscanUrl}" target="_blank" rel="noopener">this wallet on Solscan</a> (DeFi/portfolio tab) or the portfolio page of Orca / Raydium / Meteora.</div>`;
  } catch (e) {
    out.innerHTML = `<p class="error">${e.message}</p>`;
  }
}
$('#wallet-run').onclick = runWallet;
$('#wallet-input').addEventListener('keydown', (e) => e.key === 'Enter' && runWallet());

// --- RPC radar: what a browser can actually reach ----------------------------
async function runRpcRadar() {
  const out = $('#radar-output');
  out.innerHTML = '<p class="hint">Probing public Solana RPC endpoints from this browser…</p>';
  try {
    const d = await api('/api/rpc-radar');
    const rows = d.rows.map((r) => `<tr>
      <td><code>${r.endpoint.replace('https://', '')}</code></td>
      <td>${r.balance === 'ok' ? '<span class="badge">answers</span>' : '<span class="badge badge-danger">blocked</span>'}</td>
      <td>${r.tokenAccounts === 'ok' ? '<span class="badge">answers</span>' : '<span class="badge badge-danger">blocked</span>'}</td>
      <td>${r.ms != null ? r.ms + ' ms' : '—'}</td>
      <td class="meta">${r.note || ''}</td>
    </tr>`).join('');
    out.innerHTML = `
      <div class="stats entry-stats">
        <div class="stat"><b>${d.usableCount}/${d.rows.length}</b><span>answer getBalance</span></div>
        <div class="stat"><b>${d.walletScanUsable}</b><span>allow token accounts</span></div>
        <div class="stat"><b>${d.best ? d.best.replace('https://', '') : '—'}</b><span>fastest reachable</span></div>
      </div>
      <table><tr><th>Endpoint</th><th>getBalance</th><th>Token accounts</th><th>Latency</th><th>What it said</th></tr>${rows}</table>
      <p class="hint">Measured just now from this browser. A request from a page carries an <code>Origin</code> header, and free providers may refuse it outright, rate-limit it, or answer cheap methods while blocking heavier ones. That is why the wallet scan degrades to a balance here.</p>`;
  } catch (e) {
    out.innerHTML = `<p class="error">${e.message}</p>`;
  }
}
$('#radar-run').onclick = runRpcRadar;



// --- Verdict card (PNG) ------------------------------------------------------
// Shareable 1200x630 card drawn from the CURRENT analysis numbers. The label
// is derived from the data only: fees vs IL, health and risk flags.
function renderShareRow() {
  const box = $('#share-row');
  box.innerHTML = `<div class="watch-row"><button id="share-card-btn">▣ Verdict card (PNG)</button>
    <span class="hint">A shareable summary card of this pool's numbers, generated locally.</span></div>`;
  $('#share-card-btn').onclick = openVerdictCard;
}

function verdictLabel() {
  const w = currentAnalysis?.windows?.['30d'];
  const danger = currentPool.risk.some((f) => f.level === 'danger');
  if (danger) return { text: 'HIGH-RISK FLAGS ACTIVE', color: '#fda4af' };
  if (currentHealth && currentHealth.status === 'dying') return { text: 'POOL LOOKS DEAD', color: '#fda4af' };
  if (!w || w.netReturnPct == null) return { text: 'NOT ENOUGH HISTORY', color: '#fcd34d' };
  if (w.netReturnPct >= 0) return { text: 'FEES BEAT IL (30D)', color: '#6ee7b7' };
  return { text: 'IL BEAT FEES (30D)', color: '#fcd34d' };
}

// Logo images for the canvas card. CORS mode is tried first so the PNG
// export stays clean; some CDNs only allow plain <img> loads, so on CORS
// failure the image is loaded without CORS - the on-screen card still shows
// it, and if that taints the canvas the download re-draws with letter
// circles. A fully failed load becomes a letter circle drawn on the canvas.
function loadCardImage(url) {
  return new Promise((resolve) => {
    if (!url) return resolve(null);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => {
      const plain = new Image();
      plain.onload = () => resolve(plain);
      plain.onerror = () => resolve(null);
      plain.src = url;
    };
    img.src = url;
  });
}

function drawCardToken(ctx, img, x, y, r, letter) {
  ctx.save();
  ctx.beginPath(); ctx.arc(x + r, y + r, r, 0, 7); ctx.clip();
  if (img) {
    ctx.drawImage(img, x, y, r * 2, r * 2);
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fillRect(x, y, r * 2, r * 2);
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 24px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(letter, x + r, y + r + 9);
    ctx.textAlign = 'left';
  }
  ctx.restore();
  ctx.beginPath(); ctx.arc(x + r, y + r, r, 0, 7);
  ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 3; ctx.stroke();
}

function drawVerdictCard(c, imgBase, imgQuote) {
  const [baseSym, quoteSym] = poolSymbols(currentPool.name);
  const ctx = c.getContext('2d');
  const W = c.width, H = c.height;
  // background: aurora gradient matching the site, glowing orbs, fine grid, sparkles
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#2563eb'); g.addColorStop(0.5, '#7c3aed'); g.addColorStop(1, '#db2777');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  const orb = (x, y, r, c0) => {
    const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, c0); rg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = rg; ctx.fillRect(x - r, y - r, r * 2, r * 2);
  };
  orb(W - 120, 40, 360, 'rgba(56,189,248,0.55)');
  orb(40, H - 20, 340, 'rgba(34,211,238,0.35)');
  orb(W * 0.55, H * 0.55, 300, 'rgba(244,114,182,0.30)');
  orb(W - 40, H - 20, 320, 'rgba(251,146,60,0.35)');
  // soft diagonal light sweep
  const sw = ctx.createLinearGradient(0, 0, W, H * 0.6);
  sw.addColorStop(0, 'rgba(255,255,255,0.14)'); sw.addColorStop(0.5, 'rgba(255,255,255,0)');
  ctx.fillStyle = sw; ctx.fillRect(0, 0, W, H);
  // fine grid
  ctx.strokeStyle = 'rgba(255,255,255,0.06)'; ctx.lineWidth = 1;
  for (let x = 0; x <= W; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
  for (let y = 0; y <= H; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  // sparkles
  [[880, 70, 5], [940, 150, 3], [820, 120, 3], [1000, 60, 4], [900, 520, 4], [980, 470, 3], [700, 40, 3], [610, 600, 3]]
    .forEach(([x, y, r]) => { ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill(); });
  // darken the lower half a little so small text stays readable
  const dk = ctx.createLinearGradient(0, H * 0.45, 0, H);
  dk.addColorStop(0, 'rgba(15,10,40,0)'); dk.addColorStop(1, 'rgba(15,10,40,0.45)');
  ctx.fillStyle = dk; ctx.fillRect(0, 0, W, H);

  const p = currentPool, w = currentAnalysis.windows['30d'] || {};
  const v = verdictLabel();
  // token pair logos, overlapped like DEX UIs show them
  drawCardToken(ctx, imgBase, 60, 52, 34, (baseSym || '?').slice(0, 3).toUpperCase());
  drawCardToken(ctx, imgQuote, 110, 52, 34, (quoteSym || '?').slice(0, 3).toUpperCase());
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 44px system-ui, sans-serif';
  ctx.fillText(p.name || 'Pool', 200, 100);
  ctx.font = '500 24px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.fillText(`${p.dex || ''} · TVL ${fmtUsd(p.tvlUsd)} · 24h vol ${fmtUsd(p.volumeH24Usd)}`, 200, 140);

  // verdict chip
  ctx.font = '800 34px system-ui, sans-serif';
  const vw = ctx.measureText(v.text).width + 56;
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath(); ctx.roundRect(60, 170, vw, 58, 29); ctx.fill();
  ctx.fillStyle = v.color;
  ctx.fillText(v.text, 88, 210);

  // stat grid
  const stats = [
    ['Fee APR (30d est.)', w.feeAprPct != null ? fmtPct(w.feeAprPct, 1) : '—'],
    ['Net, last 30d', fmtPct(w.netReturnPct)],
    ['Fees earned (est.)', w.feeReturnPct != null ? '+' + fmtPct(w.feeReturnPct) : '—'],
    ['Impermanent loss', fmtPct(w.ilPct)],
    ['Worst IL mid-window', fmtPct(w.worstIlPct)],
    ['Pool health', currentHealth ? currentHealth.status : '—'],
  ];
  ctx.font = '500 20px system-ui, sans-serif';
  stats.forEach(([k, val], i) => {
    const x = 60 + (i % 3) * 370, y = 300 + Math.floor(i / 3) * 120;
    ctx.fillStyle = 'rgba(15,10,40,0.38)';
    ctx.beginPath(); ctx.roundRect(x, y, 340, 96, 16); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = '500 18px system-ui, sans-serif';
    ctx.fillText(k, x + 20, y + 32);
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 30px system-ui, sans-serif';
    ctx.fillText(String(val), x + 20, y + 72);
  });

  // risk flags line
  const flags = p.risk.map((f) => f.text).slice(0, 2);
  ctx.font = '500 17px system-ui, sans-serif';
  ctx.fillStyle = '#fda4af';
  flags.forEach((f, i) => ctx.fillText('⚠ ' + f, 60, 560 + i * 24));

  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.font = '600 20px system-ui, sans-serif';
  ctx.fillText('LP Lens · data by CoinGecko · estimates, not financial advice', 60, H - 24);
  ctx.textAlign = 'right';
  ctx.fillText(new Date().toISOString().slice(0, 10), W - 60, H - 24);
  ctx.textAlign = 'left';
}

async function openVerdictCard() {
  if (!currentPool || !currentAnalysis) return;
  const [imgBase, imgQuote] = await Promise.all([
    loadCardImage(currentPool.logoBase),
    loadCardImage(currentPool.logoQuote),
  ]);
  const c = $('#card-canvas');
  drawVerdictCard(c, imgBase, imgQuote);

  $('#card-modal').classList.remove('hidden');
  $('#card-download').onclick = () => {
    let url;
    try {
      url = c.toDataURL('image/png');
    } catch (_) {
      // Canvas tainted by a logo loaded without CORS: re-draw on a clean
      // canvas with letter circles instead of the images.
      const clean = document.createElement('canvas');
      clean.width = c.width; clean.height = c.height;
      drawVerdictCard(clean, null, null);
      try {
        url = clean.toDataURL('image/png');
      } catch (e2) {
        $('#share-row .hint').textContent = 'PNG export was blocked by the browser.';
        return;
      }
    }
    const p = currentPool;
    const a = document.createElement('a');
    a.download = `lp-lens-${(p.name || 'pool').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-verdict.png`;
    a.href = url;
    a.click();
    $('#share-row .hint').textContent = 'Card downloaded.';
  };
  $('#card-close').onclick = () => $('#card-modal').classList.add('hidden');
  $('#card-modal').onclick = (e) => { if (e.target.id === 'card-modal') $('#card-modal').classList.add('hidden'); };
}

// --- Head-to-head: two pools, same 30d window, same math --------------------
async function runH2H(otherAddr) {
  const section = $('#h2h-section');
  const out = $('#h2h-output');
  if (!currentPool) return;
  section.classList.remove('hidden');
  out.innerHTML = '<p class="hint">Analyzing both pools over the same 30d window…</p>';
  section.scrollIntoView({ behavior: 'smooth' });
  try {
    const fee = (parseFloat($('#fee-input').value) || 0) / 100;
    const d = await api(`/api/compare2?a=${currentPool.address}&b=${otherAddr}&fee=${fee}`);
    const A = d.a, B = d.b;
    const age = (p) => p.createdAt ? Math.max((Date.now() - Date.parse(p.createdAt)) / 86400000, 0) : null;
    const rows = [];
    let winsA = 0, winsB = 0;
    function row(label, va, vb, better /* 'high' | 'low' | null */, fmt) {
      const f = fmt || ((x) => x == null ? '—' : String(x));
      let ca = '', cb = '';
      if (better && va != null && vb != null && va !== vb) {
        const aWins = better === 'high' ? va > vb : va < vb;
        ca = aWins ? 'good' : 'bad'; cb = aWins ? 'bad' : 'good';
        aWins ? winsA++ : winsB++;
      }
      rows.push(`<tr><td>${label}</td><td class="${ca}">${f(va)}</td><td class="${cb}">${f(vb)}</td></tr>`);
    }
    const wa = A.window30 || {}, wb = B.window30 || {};
    const danger = (p) => p.risk.filter((f2) => f2.level === 'danger').length;
    const warns = (p) => p.risk.filter((f2) => f2.level === 'warn').length;
    row('TVL', A.pool.tvlUsd, B.pool.tvlUsd, 'high', fmtUsd);
    row('24h volume', A.pool.volumeH24Usd, B.pool.volumeH24Usd, 'high', fmtUsd);
    row('Pool fee tier', A.pool.feePct, B.pool.feePct, null, (x) => x != null ? x + '%' : '—');
    row('Fee APR (30d est.)', wa.feeAprPct, wb.feeAprPct, 'high', (x) => fmtPct(x, 1));
    row('Net return, last 30d', wa.netReturnPct, wb.netReturnPct, 'high', fmtPct);
    row('Impermanent loss, 30d', wa.ilPct, wb.ilPct, 'high', fmtPct);
    row('Worst IL mid-window', wa.worstIlPct, wb.worstIlPct, 'high', fmtPct);
    row('Volatility (ann.)', wa.volAnnPct, wb.volAnnPct, 'low', (x) => fmtPct(x, 0));
    row('Fees recover worst IL in', wa.breakEvenDays, wb.breakEvenDays, 'low', (x) => x != null ? '~' + x + ' days' : '—');
    row('Pool age', age(A.pool), age(B.pool), 'high', (x) => x != null ? Math.round(x) + ' days' : '—');
    row('Pool health', A.health ? A.health.status : null, B.health ? B.health.status : null, null);
    row('Risk flags (danger / caution)', `${danger(A.pool)} / ${warns(A.pool)}`, `${danger(B.pool)} / ${warns(B.pool)}`, null);

    let verdict;
    if (danger(A.pool) !== danger(B.pool)) {
      verdict = danger(A.pool) < danger(B.pool)
        ? `${A.pool.name} (${A.pool.dex}) — the other pool carries an active high-risk flag.`
        : `${B.pool.name} (${B.pool.dex}) — the other pool carries an active high-risk flag.`;
    } else if (winsA !== winsB) {
      const w = winsA > winsB ? A : B;
      const n = Math.max(winsA, winsB), tot = winsA + winsB;
      verdict = `${w.pool.name} (${w.pool.dex}) leads ${n} of ${tot} scored metrics.`;
    } else {
      verdict = 'Dead heat on scored metrics — decide on fee tier and range fit.';
    }
    out.innerHTML = `
      <table class="h2h-table">
        <tr><th></th><th>${pairLogosHtml(A.pool.name, A.pool.logoBase, A.pool.logoQuote)} ${A.pool.name} <span class="meta">(${A.pool.dex || ''})</span></th><th>${pairLogosHtml(B.pool.name, B.pool.logoBase, B.pool.logoQuote)} ${B.pool.name} <span class="meta">(${B.pool.dex || ''})</span></th></tr>
        ${rows.join('')}
      </table>
      <div class="risk-banner range-verdict"><b>Head-to-head verdict:</b> ${verdict}</div>
      <p class="hint">Same 30d window and same fee math on both sides. Green won that row. Fee APR uses each pool's own 24h volume/TVL pattern over the window; past volume does not guarantee future fees. A CLMM pool's realized fees also depend on the range you choose — plan it in the range planner.</p>`;
  } catch (e) {
    out.innerHTML = `<p class="error">${e.message}</p>`;
  }
}

// Market movers: top 5 gainers & losers, 24h. Clicking a coin searches its
// Solana pools in LP Lens.
async function renderMovers() {
  const box = $('#movers');
  try {
    const data = await api('/api/movers');
    const col = (title, list, kind) => `
      <div class="movers-col">
        <h4 class="movers-title ${kind}">${title}</h4>
        ${list.map((c) => `
          <div class="mover-row" data-symbol="${c.symbol}" title="Search ${c.symbol} pools on Solana">
            <span class="mover-name">${logoHtml(c.image, c.symbol)}<b>${c.symbol}</b> <span class="meta">${c.name}</span></span>
            <span class="mover-price">$${c.price >= 1 ? c.price.toLocaleString(undefined, { maximumFractionDigits: 2 }) : c.price.toPrecision(3)}</span>
            <span class="mover-chg ${kind === 'up' ? 'good' : 'bad'}">${c.changePct >= 0 ? '+' : ''}${c.changePct.toFixed(1)}%</span>
          </div>`).join('')}
      </div>`;
    box.innerHTML = `<div class="movers-grid">
      ${col('Top gainers', data.gainers, 'up')}
      ${col('Top losers', data.losers, 'down')}
    </div>
    <p class="hint">Global market, ${data.source} · CoinGecko. Tap a coin to look for its Solana pools.</p>`;
    box.querySelectorAll('.mover-row').forEach((r) => {
      r.onclick = () => {
        $('#search-input').value = r.dataset.symbol;
        doSearch();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
    });
  } catch (e) {
    box.innerHTML = `<p class="error">${e.message}</p>`;
  }
}

renderMovers();
renderWatchlist();

// Deep link: /#pool=<address> loads that pool's dashboard directly.
const hashPool = location.hash.match(/pool=([A-Za-z0-9]+)/);
if (hashPool) loadPool(hashPool[1]);
