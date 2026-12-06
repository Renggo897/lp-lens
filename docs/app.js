// LP Lens front-end. Talks only to same-origin /api endpoints.

const $ = (sel) => document.querySelector(sel);

let currentPool = null; // pool summary
let currentAnalysis = null;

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

async function api(path) {
  const res = await fetch(path);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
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
      row.innerHTML = `<div><b>${a.name}</b> <span class="meta">${dex}</span> ${riskBadges(p.risk)}</div>
        <div class="meta">TVL ${fmtUsd(tvl)} · 24h vol ${fmtUsd(vol)}</div>`;
      row.onclick = () => loadPool(a.address);
      box.appendChild(row);
    }
  } catch (e) {
    box.innerHTML = `<p class="error">${e.message}</p>`;
  }
}

async function loadPool(address) {
  const fee = (parseFloat($('#fee-input').value) || 0) / 100;
  let data;
  try {
    data = await api(`/api/pools/${address}/analysis?days=90&fee=${fee}`);
  } catch (e) {
    $('#search-results').innerHTML = `<p class="error">${e.message}</p>`;
    return;
  }
  currentPool = data.pool;
  currentAnalysis = data.analysis;
  if (currentPool.feePct != null) $('#fee-input').value = currentPool.feePct;
  renderDashboard();
  $('#dashboard').classList.remove('hidden');
  $('#dashboard').scrollIntoView({ behavior: 'smooth' });
}

function renderDashboard() {
  const p = currentPool;
  $('#pool-header').innerHTML = `
    <h2>${p.name}</h2>
    <div class="addr">${p.address}</div>
    <div class="stats">
      <div class="stat"><b>${fmtUsd(p.tvlUsd)}</b><span>TVL</span></div>
      <div class="stat"><b>${fmtUsd(p.volumeH24Usd)}</b><span>24h volume</span></div>
      <div class="stat"><b class="${cls(p.priceChangeH24)}">${fmtPct(p.priceChangeH24)}</b><span>24h price</span></div>
      <div class="stat"><b>${p.dex || '—'}</b><span>DEX</span></div>
      <div class="stat"><b>${p.createdAt ? p.createdAt.slice(0, 10) : '—'}</b><span>Pool created</span></div>
    </div>
    ${riskBanner(p.risk)}`;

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
        <dt>Volatility (ann.)</dt><dd>${fmtPct(w.volAnnPct, 0)}</dd>
        <dt>Avg daily volume</dt><dd>${fmtUsd(w.avgDailyVolumeUsd)}</dd>
      </dl>`;
    cards.appendChild(card);
  }

  drawPriceChart(currentAnalysis.series);
  drawIlChart();
  loadCompare();
}

function drawAxes(ctx, w, h, pad) {
  ctx.strokeStyle = '#333';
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
  grad.addColorStop(0, 'rgba(200,245,66,0.25)');
  grad.addColorStop(1, 'rgba(200,245,66,0)');
  ctx.beginPath();
  closes.forEach((v, i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))));
  ctx.lineTo(x(closes.length - 1), h - pad);
  ctx.lineTo(x(0), h - pad);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = '#c8f542';
  ctx.lineWidth = 2;
  ctx.beginPath();
  closes.forEach((v, i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))));
  ctx.stroke();
  ctx.fillStyle = '#9a9a9a';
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
  ctx.strokeStyle = '#e15b64';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i <= 100; i++) {
    const r = Math.exp(Math.log(rMin) + (i / 100) * (Math.log(rMax) - Math.log(rMin)));
    const il = (2 * Math.sqrt(r)) / (1 + r) - 1;
    const px = x(r), py = y(Math.max(il, ilMin));
    i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  ctx.stroke();
  ctx.fillStyle = '#9a9a9a';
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
    const rows = data.pools
      .map((p) => {
        const ratio = p.tvlUsd > 0 ? p.volumeH24Usd / p.tvlUsd : 0;
        const feeApr = p.tvlUsd > 0 ? ((p.volumeH24Usd * (p.feePct != null ? p.feePct / 100 : fee)) / p.tvlUsd) * 365 * 100 : null;
        const danger = p.risk.some((f) => f.level === 'danger');
        return `<tr class="clickable${danger ? ' danger-row hidden-danger' : ''}" data-addr="${p.address}" title="${p.risk.map((f) => f.text).join(' · ')}">
          <td>${p.name} <span class="meta">(${p.dex || ''})</span> ${riskBadges(p.risk)}</td>
          <td>${fmtUsd(p.tvlUsd)}</td>
          <td>${fmtUsd(p.volumeH24Usd)}</td>
          <td>${(ratio * 100).toFixed(1)}%</td>
          <td>${p.feePct != null ? p.feePct + '%' : '—'}</td>
          <td>${feeApr != null ? feeApr.toFixed(1) + '%' : '—'}</td>
        </tr>`;
      })
      .join('');
    const dangerNote = data.dangerCount
      ? `<label class="show-danger"><input type="checkbox" id="show-danger"> Show ${data.dangerCount} high-risk pool${data.dangerCount > 1 ? 's' : ''} (hidden: likely fake reserves)</label>`
      : '';
    box.innerHTML = `${dangerNote}<table>
      <tr><th>Pool</th><th>TVL</th><th>24h vol</th><th>Vol/TVL</th><th>Fee</th><th>Fee APR est.</th></tr>
      ${rows}</table>`;
    const tgl = box.querySelector('#show-danger');
    if (tgl) tgl.onchange = () => box.querySelectorAll('.hidden-danger').forEach((r) => r.classList.toggle('danger-show', tgl.checked));
    box.querySelectorAll('tr.clickable').forEach((tr) => {
      tr.onclick = () => loadPool(tr.dataset.addr);
    });
  } catch (e) {
    box.innerHTML = `<p class="error">${e.message}</p>`;
  }
}

function runSim() {
  const amount = parseFloat($('#sim-amount').value) || 1000;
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
  out.innerHTML = `<table>
    <tr><th>$${amount.toLocaleString()} full-range LP, ${win} replay</th><th>USD</th><th>%</th></tr>
    <tr><td>Estimated fees earned</td><td class="good">+$${fees.toFixed(2)}</td><td class="good">+${fmtPct(w.feeReturnPct)}</td></tr>
    <tr><td>Impermanent loss vs HODL</td><td class="bad">$${ilLoss.toFixed(2)}</td><td class="bad">${fmtPct(w.ilPct)}</td></tr>
    <tr><td><b>LP position value now (est.)</b></td><td><b>$${lpValue.toFixed(2)}</b></td><td class="${cls(w.netReturnPct)}"><b>${fmtPct(w.netReturnPct)}</b></td></tr>
    <tr><td>50/50 HODL value (reference)</td><td>$${hodlValue.toFixed(2)}</td><td>${fmtPct(w.priceChangePct / 2)}</td></tr>
  </table>
  <p class="hint">Replay of the last ${win}: enters at the window's first daily close and holds to the latest close. Fees are estimated from average daily volume × fee tier ÷ TVL.</p>`;
}

$('#search-btn').onclick = doSearch;
$('#search-input').addEventListener('keydown', (e) => e.key === 'Enter' && doSearch());
$('#fee-apply').onclick = () => currentPool && loadPool(currentPool.address);
$('#sim-run').onclick = runSim;

// Deep link: /#pool=<address> loads that pool's dashboard directly.
const hashPool = location.hash.match(/pool=([A-Za-z0-9]+)/);
if (hashPool) loadPool(hashPool[1]);
