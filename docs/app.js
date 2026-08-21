'use strict';

// Index.hr's own UI shows the comment count INCLUDING replies (what a
// visitor sees on the article page). The scrape stored both totalCount
// (top-level only) and totalCountWithReplies separately; normalize once
// here so every broj_komentara reference below matches what's on the site.
ARTICLES.forEach(d => {
  if (d.broj_komentara_s_odgovorima != null) d.broj_komentara = d.broj_komentara_s_odgovorima;
});

/* ---------- derived helpers ---------- */

const DOW_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const BLOCKS = [
  { label: '00–04', from: 0, to: 4 },
  { label: '04–08', from: 4, to: 8 },
  { label: '08–12', from: 8, to: 12 },
  { label: '12–16', from: 12, to: 16 },
  { label: '16–20', from: 16, to: 20 },
  { label: '20–24', from: 20, to: 24 },
];
// Index.hr's own section slugs (from the URL) are Croatian; map to English
// only for display -- d.rubrika itself stays untouched so filtering logic
// keeps matching the raw data.
const RUBRIKA_LABELS = {
  vijesti: 'News', sport: 'Sport', magazin: 'Magazine', shopping: 'Shopping',
  food: 'Food', horoskop: 'Horoscope', fit: 'Fitness', ljubimci: 'Pets',
  chill: 'Chill', mame: 'Parenting', auto: 'Auto',
};
function rubrikaLabel(r) { return RUBRIKA_LABELS[r] || r; }

const IZVOR_LABELS = { desk: 'Newsroom', agencija: 'Wire', osoba: 'Person', promo: 'Promo' };

// Heuristic only: Index.hr doesn't label a "topic" field, just free-text
// tags, so domestic-politics detection is a keyword match against tags/title.
const POLITICAL_KEYWORDS = new Set([
  'hdz', 'sdp', 'možemo', 'mozemo', 'domovinski pokret', 'vlada', 'vlada rh', 'sabor',
  'ministar', 'ministarstvo', 'izbori', 'predsjednik', 'plenković', 'plenkovic',
  'milanović', 'milanovic', 'politika', 'stožer', 'eu parlament', 'europska unija',
  'koalicija', 'oporba', 'zastupnik', 'premijer',
]);
function articleTags(d) {
  return (d.tagovi || '').split(',').map(t => t.trim()).filter(Boolean);
}
function isPolitical(d) {
  const tags = articleTags(d).map(t => t.replace(/^#/, '').toLowerCase());
  if (tags.some(t => POLITICAL_KEYWORDS.has(t))) return true;
  const title = (d.naslov || '').toLowerCase();
  for (const k of POLITICAL_KEYWORDS) { if (title.includes(k)) return true; }
  return false;
}

function parseDate(iso) {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? null : d;
}
function dowOf(d) {
  const dt = parseDate(d.datum_vrijeme_objave);
  if (!dt) return null;
  return (dt.getDay() + 6) % 7; // 0=Mon..6=Sun
}
function blockOf(d) {
  const dt = parseDate(d.datum_vrijeme_objave);
  if (!dt) return null;
  const h = dt.getHours();
  return BLOCKS.findIndex(b => h >= b.from && h < b.to);
}
function isCore(d) {
  return d.broj_rijeci_teksta && !d.je_li_kalendar_retrospektiva;
}
function hasQuestion(d) { return (d.naslov || '').includes('?'); }
function hasDigit(d) { return /\d/.test(d.naslov || ''); }

function normalizeText(s) {
  return (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function mean(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0; }
function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
function stdev(arr) {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / (arr.length - 1));
}
function fmt(n, decimals = 1) {
  return n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: decimals });
}

/* ---------- state ---------- */

const state = {
  rubrika: null,
  izvor: null,
  autor: null,
  heat: null, // {dow, block}
  search: '',
  sortKey: 'broj_komentara',
  sortDir: -1,
};

function matches(d, exclude) {
  if (!exclude.includes('rubrika') && state.rubrika && d.rubrika !== state.rubrika) return false;
  if (!exclude.includes('izvor') && state.izvor && d.izvor_sadrzaja !== state.izvor) return false;
  if (!exclude.includes('autor') && state.autor && d.autor !== state.autor) return false;
  if (!exclude.includes('heat') && state.heat) {
    if (dowOf(d) !== state.heat.dow || blockOf(d) !== state.heat.block) return false;
  }
  if (state.search) {
    if (!normalizeText(d.naslov).includes(state.search)) return false;
  }
  return true;
}
function filtered(exclude) {
  return ARTICLES.filter(d => matches(d, exclude || []));
}
function anyFilterActive() {
  return !!(state.rubrika || state.izvor || state.autor || state.heat || state.search);
}

/* ---------- tooltip ---------- */

const ttEl = document.getElementById('tooltip');
function showTooltip(x, y, title, rows) {
  ttEl.innerHTML = '';
  const t = document.createElement('div');
  t.className = 'tt-title';
  t.textContent = title;
  ttEl.appendChild(t);
  rows.forEach(([label, value]) => {
    const r = document.createElement('div');
    r.className = 'tt-row';
    const l = document.createElement('span');
    l.textContent = label;
    const v = document.createElement('b');
    v.textContent = value;
    r.appendChild(l); r.appendChild(v);
    ttEl.appendChild(r);
  });
  ttEl.style.display = 'block';
  const vw = window.innerWidth, vh = window.innerHeight;
  let left = x + 14, top = y + 14;
  if (left + 260 > vw) left = x - 260 - 14;
  if (top + 120 > vh) top = y - 120 - 14;
  ttEl.style.left = left + 'px';
  ttEl.style.top = top + 'px';
}
function hideTooltip() { ttEl.style.display = 'none'; }

/* ---------- svg helpers ---------- */

const SVGNS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs) {
  const el = document.createElementNS(SVGNS, tag);
  for (const k in attrs) el.setAttribute(k, attrs[k]);
  return el;
}
// rounded rect: rounded at the right (tip) end only, square at baseline (x=0 side)
function roundedBarPath(x, y, w, h, r) {
  r = Math.min(r, h / 2, Math.max(w, 0.01));
  if (w <= 0) return `M${x},${y} h0 v${h} h0 Z`;
  return `M${x},${y}
    H${x + w - r}
    A${r},${r} 0 0 1 ${x + w},${y + r}
    V${y + h - r}
    A${r},${r} 0 0 1 ${x + w - r},${y + h}
    H${x}
    Z`;
}

function seqColor(t) {
  // t in [0,1] -> css var step
  const steps = ['--seq-1','--seq-2','--seq-3','--seq-4','--seq-5','--seq-6','--seq-7'];
  const i = Math.max(0, Math.min(steps.length - 1, Math.round(t * (steps.length - 1))));
  return getComputedStyle(document.documentElement).getPropertyValue(steps[i]).trim();
}
function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/* ---------- generic paired horizontal bar chart (mean/median style) ---------- */
// Reused by the section chart and the source chart: one row per category,
// two parallel bars (series 1 + series 2), click-to-filter, tooltip on hover.
function renderPairedBarChart(svg, rows, opts) {
  svg.innerHTML = '';
  const W = svg.clientWidth || 520;
  const rowH = opts.rowH, barH = opts.barH, gap = 2, top = 8, leftPad = opts.leftPad, rightPad = opts.rightPad;
  const H = rows.length * rowH + top + 10;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('height', H);

  const maxVal = Math.max(...rows.map(r => Math.max(r.v1, r.v2)), 1);
  const scaleX = v => (v / maxVal) * (W - leftPad - rightPad);
  const s1 = cssVar('--series-1'), s2 = cssVar('--series-2');

  rows.forEach((r, i) => {
    const y = top + i * rowH;
    const isDim = opts.selected && opts.selected !== r.key;
    const g = svgEl('g', { class: 'bar-row-hit' });
    g.addEventListener('click', () => opts.onClick(r.key));
    g.addEventListener('mousemove', (e) => showTooltip(e.clientX, e.clientY, r.label, opts.tooltip(r)));
    g.addEventListener('mouseleave', hideTooltip);
    g.appendChild(svgEl('rect', { x: 0, y, width: W, height: rowH, fill: 'transparent' }));

    const label = svgEl('text', { x: leftPad - 8, y: y + rowH / 2 + 4, 'text-anchor': 'end', class: 'cat-label' + (isDim ? ' dim' : '') });
    label.textContent = opts.rowLabel(r);
    g.appendChild(label);

    const w1 = scaleX(r.v1);
    g.appendChild(svgEl('path', { d: roundedBarPath(leftPad, y + (rowH - barH * 2 - gap) / 2, w1, barH, 4), fill: s1, opacity: isDim ? 0.35 : 1 }));
    const l1 = svgEl('text', { x: leftPad + w1 + 6, y: y + (rowH - barH * 2 - gap) / 2 + barH / 2 + 4, class: 'val-label' });
    l1.textContent = opts.fmt1(r.v1);
    g.appendChild(l1);

    const y2 = y + (rowH - barH * 2 - gap) / 2 + barH + gap;
    const w2 = scaleX(r.v2);
    g.appendChild(svgEl('path', { d: roundedBarPath(leftPad, y2, w2, barH, 4), fill: s2, opacity: isDim ? 0.35 : 1 }));
    const l2 = svgEl('text', { x: leftPad + w2 + 6, y: y2 + barH / 2 + 4, class: 'val-label' });
    l2.textContent = opts.fmt2(r.v2);
    g.appendChild(l2);

    svg.appendChild(g);
  });
}

/* ---------- KPI row ---------- */

function renderKPIs() {
  const data = filtered([]);
  const core = data.filter(isCore);
  const totalComments = data.reduce((a, d) => a + (d.broj_komentara || 0), 0);
  const rubrike = new Set(core.map(d => d.rubrika)).size;
  const dates = data.map(d => parseDate(d.datum_vrijeme_objave)).filter(Boolean).sort((a, b) => a - b);
  const range = dates.length ? `${dates[0].toLocaleDateString('en-GB')} – ${dates[dates.length - 1].toLocaleDateString('en-GB')}` : '—';

  const tiles = [
    ['Articles shown', `${data.length} / ${ARTICLES.length}`],
    ['Total comments', fmt(totalComments, 0)],
    ['Avg. comments / article', fmt(mean(core.map(d => d.broj_komentara)), 1)],
    ['Sections shown', String(rubrike)],
    ['Date range', range],
  ];
  const row = document.getElementById('kpiRow');
  row.innerHTML = '';
  tiles.forEach(([label, value]) => {
    const tile = document.createElement('div');
    tile.className = 'kpi-tile';
    const l = document.createElement('div'); l.className = 'label'; l.textContent = label;
    const v = document.createElement('div'); v.className = 'value'; v.textContent = value;
    tile.appendChild(l); tile.appendChild(v);
    row.appendChild(tile);
  });
}

/* ---------- filter chips ---------- */

function renderChips() {
  // Counts match what the KPI row shows if this chip is clicked (all
  // article types under the other active filters) -- not the core-only
  // subset the charts use, so chip totals never disagree with the KPI.
  const rubrikaCounts = {};
  filtered(['rubrika']).forEach(d => { rubrikaCounts[d.rubrika] = (rubrikaCounts[d.rubrika] || 0) + 1; });
  const rubrikaList = Object.keys(rubrikaCounts).sort((a, b) => rubrikaCounts[b] - rubrikaCounts[a]);

  const izvorCounts = {};
  filtered(['izvor']).forEach(d => { izvorCounts[d.izvor_sadrzaja] = (izvorCounts[d.izvor_sadrzaja] || 0) + 1; });

  const rWrap = document.getElementById('chipsRubrika');
  rWrap.innerHTML = '';
  rubrikaList.forEach(r => {
    const chip = document.createElement('button');
    chip.className = 'chip' + (state.rubrika === r ? ' selected' : '');
    chip.type = 'button';
    chip.textContent = `${rubrikaLabel(r)} (${rubrikaCounts[r]})`;
    chip.addEventListener('click', () => {
      state.rubrika = state.rubrika === r ? null : r;
      renderAll();
    });
    rWrap.appendChild(chip);
  });

  const iWrap = document.getElementById('chipsIzvor');
  iWrap.innerHTML = '';
  Object.keys(IZVOR_LABELS).forEach(k => {
    if (!izvorCounts[k]) return;
    const chip = document.createElement('button');
    chip.className = 'chip' + (state.izvor === k ? ' selected' : '');
    chip.type = 'button';
    chip.textContent = `${IZVOR_LABELS[k]} (${izvorCounts[k]})`;
    chip.addEventListener('click', () => {
      state.izvor = state.izvor === k ? null : k;
      renderAll();
    });
    iWrap.appendChild(chip);
  });

  document.getElementById('resetBtn').classList.toggle('hidden', !anyFilterActive());
}

/* ---------- chart: rubrika volume% vs comment% ---------- */

function renderRubrikaChart() {
  const data = filtered(['rubrika']).filter(isCore);
  const byRub = {};
  data.forEach(d => {
    byRub[d.rubrika] = byRub[d.rubrika] || { n: 0, comments: 0 };
    byRub[d.rubrika].n++;
    byRub[d.rubrika].comments += d.broj_komentara || 0;
  });
  const totalN = data.length;
  const totalC = data.reduce((a, d) => a + (d.broj_komentara || 0), 0);
  let rows = Object.keys(byRub).map(r => ({
    key: r, label: rubrikaLabel(r),
    v1: 100 * byRub[r].n / totalN,
    v2: totalC ? 100 * byRub[r].comments / totalC : 0,
    n: byRub[r].n,
  }));
  rows.sort((a, b) => b.v2 - a.v2);

  renderPairedBarChart(document.getElementById('chartRubrika'), rows, {
    rowH: 30, barH: 10, leftPad: 90, rightPad: 46,
    selected: state.rubrika,
    onClick: (key) => { state.rubrika = state.rubrika === key ? null : key; renderAll(); },
    rowLabel: r => r.label,
    fmt1: v => fmt(v, 0) + '%', fmt2: v => fmt(v, 0) + '%',
    tooltip: r => [['% of all articles', fmt(r.v1, 1) + '%'], ['% of all comments', fmt(r.v2, 1) + '%'], ['n', String(r.n)]],
  });
}

/* ---------- chart: average comments per rubrika ---------- */

function renderRubrikaAvgChart() {
  const data = filtered(['rubrika']).filter(isCore);
  const byRub = {};
  data.forEach(d => { (byRub[d.rubrika] = byRub[d.rubrika] || []).push(d.broj_komentara || 0); });
  let rows = Object.keys(byRub).map(r => ({
    key: r, label: rubrikaLabel(r), v1: mean(byRub[r]), v2: median(byRub[r]), n: byRub[r].length,
  }));
  rows.sort((a, b) => b.v1 - a.v1);

  renderPairedBarChart(document.getElementById('chartRubrikaAvg'), rows, {
    rowH: 30, barH: 10, leftPad: 90, rightPad: 46,
    selected: state.rubrika,
    onClick: (key) => { state.rubrika = state.rubrika === key ? null : key; renderAll(); },
    rowLabel: r => r.label,
    fmt1: v => fmt(v, 1), fmt2: v => fmt(v, 1),
    tooltip: r => [['Mean', fmt(r.v1, 1)], ['Median', fmt(r.v2, 1)], ['n', String(r.n)]],
  });
}

/* ---------- charts: inside News (topics) ---------- */
// Read-only (no click-to-filter): a focused, secondary look at News only,
// not another filter dimension -- keeps the cross-filter state simple.

function newsCore() {
  return filtered(['rubrika']).filter(isCore).filter(d => d.rubrika === 'vijesti');
}

function renderPoliticalChart() {
  const data = newsCore();
  const pol = data.filter(isPolitical).map(d => d.broj_komentara || 0);
  const other = data.filter(d => !isPolitical(d)).map(d => d.broj_komentara || 0);
  const rows = [
    { key: 'pol', label: 'Domestic/EU politics', v1: mean(pol), v2: median(pol), n: pol.length },
    { key: 'other', label: 'Everything else', v1: mean(other), v2: median(other), n: other.length },
  ];
  renderPairedBarChart(document.getElementById('chartPolitical'), rows, {
    rowH: 42, barH: 13, leftPad: 160, rightPad: 50,
    selected: null, onClick: () => {},
    rowLabel: r => `${r.label} (${r.n})`,
    fmt1: v => fmt(v, 1), fmt2: v => fmt(v, 1),
    tooltip: r => [['Mean', fmt(r.v1, 1)], ['Median', fmt(r.v2, 1)], ['n', String(r.n)]],
  });
}

function renderNewsTagsChart() {
  const data = newsCore();
  const tagStats = {};
  data.forEach(d => {
    articleTags(d).forEach(t => { (tagStats[t] = tagStats[t] || []).push(d.broj_komentara || 0); });
  });
  let rows = Object.keys(tagStats).map(t => ({
    key: t, label: t.replace(/^#/, ''), v1: mean(tagStats[t]), v2: median(tagStats[t]), n: tagStats[t].length,
  }));
  rows = rows.filter(r => r.n >= 4).sort((a, b) => b.n - a.n).slice(0, 14);

  renderPairedBarChart(document.getElementById('chartNewsTags'), rows, {
    rowH: 30, barH: 10, leftPad: 130, rightPad: 46,
    selected: null, onClick: () => {},
    rowLabel: r => `${r.label} (${r.n})`,
    fmt1: v => fmt(v, 1), fmt2: v => fmt(v, 1),
    tooltip: r => [['Mean', fmt(r.v1, 1)], ['Median', fmt(r.v2, 1)], ['n', String(r.n)]],
  });
}

/* ---------- chart: izvor sadrzaja mean/median ---------- */

function renderIzvorChart() {
  const data = filtered(['izvor']).filter(isCore);
  const order = ['desk', 'agencija', 'osoba', 'promo'];
  const byIzvor = {};
  data.forEach(d => { (byIzvor[d.izvor_sadrzaja] = byIzvor[d.izvor_sadrzaja] || []).push(d.broj_komentara || 0); });
  const rows = order.filter(k => byIzvor[k] && byIzvor[k].length).map(k => ({
    key: k, label: IZVOR_LABELS[k], v1: mean(byIzvor[k]), v2: median(byIzvor[k]), n: byIzvor[k].length,
  }));

  renderPairedBarChart(document.getElementById('chartIzvor'), rows, {
    rowH: 34, barH: 10, leftPad: 100, rightPad: 50,
    selected: state.izvor,
    onClick: (key) => { state.izvor = state.izvor === key ? null : key; renderAll(); },
    rowLabel: r => `${r.label} (${r.n})`,
    fmt1: v => fmt(v, 1), fmt2: v => fmt(v, 1),
    tooltip: r => [['Mean', fmt(r.v1, 1)], ['Median', fmt(r.v2, 1)], ['n', String(r.n)]],
  });
}

/* ---------- chart: author/desk scatter ---------- */

function renderScatter() {
  const data = filtered(['autor']).filter(isCore);
  const svg = document.getElementById('chartScatter');
  const noteEl = document.getElementById('scatterNote');
  svg.innerHTML = '';
  const byAutor = {};
  data.forEach(d => { (byAutor[d.autor] = byAutor[d.autor] || []).push(d.broj_komentara || 0); });
  const allKeys = Object.keys(byAutor);
  const rows = allKeys.filter(k => byAutor[k].length >= 3).map(k => ({
    autor: k, n: byAutor[k].length, mean: mean(byAutor[k]), sd: stdev(byAutor[k]),
  }));

  const excludedKeys = allKeys.filter(k => byAutor[k].length < 3);
  const excludedArticles = excludedKeys.reduce((a, k) => a + byAutor[k].length, 0);
  noteEl.textContent = excludedKeys.length
    ? `Not shown: ${excludedKeys.length} byline${excludedKeys.length === 1 ? '' : 's'} with fewer than 3 articles (${excludedArticles} article${excludedArticles === 1 ? '' : 's'} total) — too little data per byline to plot a mean/stdev. They're still in the table below.`
    : '';

  if (!rows.length) {
    svg.setAttribute('height', 60);
    return;
  }

  const W = svg.clientWidth || 520, H = 300, pad = { l: 44, r: 16, t: 14, b: 34 };
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('height', H);

  const maxN = Math.max(...rows.map(r => r.n));
  const maxMean = Math.max(...rows.map(r => r.mean), 1);
  const maxSd = Math.max(...rows.map(r => r.sd), 1);
  const x = v => pad.l + (v / maxN) * (W - pad.l - pad.r);
  const y = v => H - pad.b - (v / maxMean) * (H - pad.t - pad.b);
  const rScale = v => 5 + (v / maxSd) * 13;

  svg.appendChild(svgEl('line', { x1: pad.l, y1: H - pad.b, x2: W - pad.r, y2: H - pad.b, stroke: cssVar('--baseline') }));
  svg.appendChild(svgEl('line', { x1: pad.l, y1: pad.t, x2: pad.l, y2: H - pad.b, stroke: cssVar('--baseline') }));
  const xlab = svgEl('text', { x: (W) / 2, y: H - 6, 'text-anchor': 'middle', class: 'axis-label', style: 'font-size:11px' });
  xlab.textContent = 'article count →';
  svg.appendChild(xlab);
  const ylabY = (pad.t + (H - pad.b)) / 2;
  const ylab = svgEl('text', {
    x: 14, y: ylabY, 'text-anchor': 'middle', class: 'axis-label', style: 'font-size:11px',
    transform: `rotate(-90 14 ${ylabY})`,
  });
  ylab.textContent = 'mean comments →';
  svg.appendChild(ylab);

  rows.forEach(r => {
    const cx = x(r.n), cy = y(r.mean), rad = rScale(r.sd);
    const g = svgEl('g');
    const hit = svgEl('circle', { cx, cy, r: Math.max(rad, 12), fill: 'transparent', style: 'cursor:pointer' });
    const dot = svgEl('circle', { cx, cy, r: rad, class: 'bubble' + (state.autor === r.autor ? ' selected' : '') });
    hit.addEventListener('click', () => { state.autor = state.autor === r.autor ? null : r.autor; renderAll(); });
    hit.addEventListener('mousemove', (e) => showTooltip(e.clientX, e.clientY, r.autor, [
      ['Articles', String(r.n)], ['Mean comments', fmt(r.mean, 1)], ['Stdev', fmt(r.sd, 1)],
    ]));
    hit.addEventListener('mouseleave', hideTooltip);
    g.appendChild(dot); g.appendChild(hit);
    svg.appendChild(g);
  });
}

/* ---------- chart: day x block heatmap ---------- */

function renderHeatmap() {
  const data = filtered(['heat']).filter(isCore);
  const svg = document.getElementById('chartHeatmap');
  svg.innerHTML = '';
  const cells = {}; // key `${dow}-${block}` -> array of comments
  data.forEach(d => {
    const dow = dowOf(d), block = blockOf(d);
    if (dow === null || block === null || block < 0) return;
    const key = `${dow}-${block}`;
    (cells[key] = cells[key] || []).push(d.broj_komentara || 0);
  });

  const W = svg.clientWidth || 520, top = 24, leftPad = 42, cellGap = 3;
  const cols = BLOCKS.length, rowsN = DOW_LABELS.length;
  const cellW = (W - leftPad - 4) / cols;
  const cellH = 34;
  const H = top + rowsN * (cellH + cellGap);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('height', H);

  let allVals = [];
  Object.values(cells).forEach(v => { if (v.length >= 4) allVals.push(median(v)); });
  const maxV = Math.max(...allVals, 1);

  BLOCKS.forEach((b, ci) => {
    const t = svgEl('text', { x: leftPad + ci * cellW + cellW / 2, y: top - 8, 'text-anchor': 'middle', style: 'font-size:10.5px', class: 'axis-label' });
    t.textContent = b.label;
    svg.appendChild(t);
  });

  DOW_LABELS.forEach((dname, ri) => {
    const y = top + ri * (cellH + cellGap);
    const t = svgEl('text', { x: leftPad - 8, y: y + cellH / 2 + 4, 'text-anchor': 'end', class: 'cat-label' });
    t.textContent = dname;
    svg.appendChild(t);

    BLOCKS.forEach((b, ci) => {
      const key = `${ri}-${ci}`;
      const vals = cells[key] || [];
      const x = leftPad + ci * cellW;
      const lowN = vals.length < 4;
      const med = vals.length ? median(vals) : 0;
      const t01 = maxV ? med / maxV : 0;
      const fill = lowN ? cssVar('--low-n') : seqColor(t01);
      const isSelected = state.heat && state.heat.dow === ri && state.heat.block === ci;

      const rect = svgEl('rect', {
        x: x + cellGap / 2, y, width: cellW - cellGap, height: cellH, rx: 4,
        fill, class: 'heatcell' + (lowN ? ' lown' : ''),
        stroke: isSelected ? cssVar('--text-primary') : cssVar('--surface-1'),
        'stroke-width': isSelected ? 2.5 : 2,
      });
      rect.addEventListener('click', () => {
        const same = state.heat && state.heat.dow === ri && state.heat.block === ci;
        state.heat = same ? null : { dow: ri, block: ci };
        renderAll();
      });
      rect.addEventListener('mousemove', (e) => showTooltip(e.clientX, e.clientY, `${dname}, ${b.label}`, [
        ['n', String(vals.length)],
        ['median comments', vals.length ? fmt(med, 1) : '—'],
        vals.length ? ['mean', fmt(mean(vals), 1)] : ['note', 'not enough data'],
      ]));
      rect.addEventListener('mouseleave', hideTooltip);
      svg.appendChild(rect);
    });
  });
}

/* ---------- negative findings table ---------- */

function renderFindings() {
  const data = filtered([]).filter(isCore);
  const groups = [
    { label: 'Headline contains "?"', a: data.filter(hasQuestion), b: data.filter(d => !hasQuestion(d)), aLabel: 'Question', bLabel: 'No question' },
    { label: 'Headline contains a number', a: data.filter(hasDigit), b: data.filter(d => !hasDigit(d)), aLabel: 'Has number', bLabel: 'No number' },
    { label: 'Article contains video', a: data.filter(d => d.ima_video), b: data.filter(d => !d.ima_video), aLabel: 'Video', bLabel: 'No video' },
  ];
  const table = document.getElementById('findingsTable');
  table.innerHTML = '';
  const thead = document.createElement('thead');
  thead.innerHTML = '<tr><th>Test</th><th>Group A</th><th>Group B</th><th>Mean comparison</th></tr>';
  table.appendChild(thead);
  const tbody = document.createElement('tbody');

  const maxMean = Math.max(...groups.map(g => Math.max(mean(g.a.map(d => d.broj_komentara)), mean(g.b.map(d => d.broj_komentara)))), 1);

  groups.forEach(g => {
    const mA = mean(g.a.map(d => d.broj_komentara)), mB = mean(g.b.map(d => d.broj_komentara));
    const tr = document.createElement('tr');
    const tdLabel = document.createElement('td'); tdLabel.className = 'metric'; tdLabel.textContent = g.label;
    const tdA = document.createElement('td'); tdA.textContent = `${g.aLabel}: n=${g.a.length}, mean ${fmt(mA, 1)}`;
    const tdB = document.createElement('td'); tdB.textContent = `${g.bLabel}: n=${g.b.length}, mean ${fmt(mB, 1)}`;
    const tdBar = document.createElement('td');
    const wrap = document.createElement('div'); wrap.className = 'minibar-wrap';
    const track1 = document.createElement('div'); track1.className = 'minibar-track';
    const fill1 = document.createElement('div'); fill1.className = 'minibar-fill'; fill1.style.width = (100 * mA / maxMean) + '%';
    track1.appendChild(fill1);
    const track2 = document.createElement('div'); track2.className = 'minibar-track';
    const fill2 = document.createElement('div'); fill2.className = 'minibar-fill b'; fill2.style.width = (100 * mB / maxMean) + '%';
    track2.appendChild(fill2);
    wrap.appendChild(track1); wrap.appendChild(track2);
    tdBar.appendChild(wrap);
    tr.appendChild(tdLabel); tr.appendChild(tdA); tr.appendChild(tdB); tr.appendChild(tdBar);
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
}

/* ---------- drilldown table ---------- */

function renderTable() {
  let data = filtered([]);
  const key = state.sortKey, dir = state.sortDir;
  data = [...data].sort((a, b) => {
    let va = a[key], vb = b[key];
    if (key === 'datum_vrijeme_objave') { va = new Date(va).getTime(); vb = new Date(vb).getTime(); }
    if (typeof va === 'string') return dir * va.localeCompare(vb);
    return dir * ((va || 0) - (vb || 0));
  });

  document.getElementById('tableCount').textContent = `${data.length} of ${ARTICLES.length} articles`;

  const body = document.getElementById('drillBody');
  body.innerHTML = '';
  const MAX_ROWS = 200;
  data.slice(0, MAX_ROWS).forEach(d => {
    const tr = document.createElement('tr');

    const tdTitle = document.createElement('td');
    const a = document.createElement('a');
    a.href = d.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.textContent = d.naslov || '(no title)';
    tdTitle.appendChild(a);
    if (d.je_li_kalendar_retrospektiva) { tdTitle.appendChild(makeBadge('calendar')); }
    if (!d.broj_rijeci_teksta) { tdTitle.appendChild(makeBadge('live')); }
    if (d.je_li_promo) { tdTitle.appendChild(makeBadge('promo')); }
    tr.appendChild(tdTitle);

    const tdRub = document.createElement('td');
    const rtag = document.createElement('span'); rtag.className = 'rub-tag'; rtag.textContent = rubrikaLabel(d.rubrika);
    tdRub.appendChild(rtag);
    tr.appendChild(tdRub);

    const tdAutor = document.createElement('td');
    tdAutor.textContent = `${d.autor || '—'}`;
    tr.appendChild(tdAutor);

    const tdDate = document.createElement('td');
    const dt = parseDate(d.datum_vrijeme_objave);
    tdDate.textContent = dt ? dt.toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
    tr.appendChild(tdDate);

    const tdComm = document.createElement('td'); tdComm.className = 'num'; tdComm.textContent = String(d.broj_komentara ?? '—');
    tr.appendChild(tdComm);

    const tdWords = document.createElement('td'); tdWords.className = 'num'; tdWords.textContent = d.broj_rijeci_teksta ? String(d.broj_rijeci_teksta) : '—';
    tr.appendChild(tdWords);

    body.appendChild(tr);
  });

  if (data.length > MAX_ROWS) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6; td.style.textAlign = 'center'; td.style.color = 'var(--text-muted)'; td.style.padding = '12px';
    td.textContent = `Showing the first ${MAX_ROWS} of ${data.length} — narrow the filters or search for more.`;
    tr.appendChild(td);
    body.appendChild(tr);
  }
}
function makeBadge(text) {
  const b = document.createElement('span'); b.className = 'badge'; b.style.marginLeft = '6px'; b.textContent = text;
  return b;
}

/* ---------- wiring ---------- */

document.getElementById('resetBtn').addEventListener('click', () => {
  state.rubrika = null; state.izvor = null; state.autor = null; state.heat = null; state.search = '';
  document.getElementById('searchBox').value = '';
  renderAll();
});
document.getElementById('searchBox').addEventListener('input', (e) => {
  state.search = normalizeText(e.target.value.trim());
  renderTable();
  renderKPIs();
});
document.querySelectorAll('table.drill th[data-key]').forEach(th => {
  th.addEventListener('click', () => {
    const key = th.dataset.key;
    if (state.sortKey === key) { state.sortDir *= -1; } else { state.sortKey = key; state.sortDir = key === 'naslov' || key === 'rubrika' || key === 'autor' ? 1 : -1; }
    document.querySelectorAll('table.drill th').forEach(h => h.classList.remove('sorted'));
    th.classList.add('sorted');
    renderTable();
  });
});

const themeToggle = document.getElementById('themeToggle');
function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  themeToggle.textContent = t === 'dark' ? 'Light mode' : 'Dark mode';
  localStorage.setItem('index-dashboard-theme', t);
}
themeToggle.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
  renderAll();
});
(function initTheme() {
  const saved = localStorage.getItem('index-dashboard-theme');
  if (saved) { applyTheme(saved); }
  else {
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(prefersDark ? 'dark' : 'light');
  }
})();

window.addEventListener('resize', () => { renderAll(); });

// Scroll-reveal for narrative beats.
(function initReveal() {
  const els = document.querySelectorAll('.reveal');
  if (!('IntersectionObserver' in window)) { els.forEach(el => el.classList.add('in-view')); return; }
  const io = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) { entry.target.classList.add('in-view'); io.unobserve(entry.target); }
    });
  }, { threshold: 0.12 });
  els.forEach(el => io.observe(el));
})();

/* ---------- main render ---------- */

function renderAll() {
  renderChips();
  renderKPIs();
  renderRubrikaChart();
  renderRubrikaAvgChart();
  renderPoliticalChart();
  renderNewsTagsChart();
  renderIzvorChart();
  renderScatter();
  renderHeatmap();
  renderFindings();
  renderTable();
}

renderAll();
