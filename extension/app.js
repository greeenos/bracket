// Bracket terminal for Lighter (app.html): a charting workspace laid out like TradingView. Top toolbar (symbol, timeframe,
// chart type, indicators, layout), drawing tools on the left, a grid of chart panes (pane.js), a date-range bar, the
// account at the bottom, and market panels on the right (watchlist, trade, order book, time & sales).
// All market data comes straight from Lighter's public API (lighter.js); the account is read by wallet address; orders
// go through your own logged-in Lighter tab (Bracket fills Lighter's form there), so no keys live here.
const $ = (s, r = document) => r.querySelector(s);
const LW = LightweightCharts;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const nf = {}, f = (x, d = 2) => Number.isFinite(x) ? (nf[d] ??= new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })).format(x) : '–';
const signed = (x, d = 2) => Number.isFinite(x) ? `${x >= 0 ? '+' : '−'}${f(Math.abs(x), d)}` : '–';
const hexA = (hex, a) => `rgba(${String(hex).slice(1).match(/../g).map((h) => parseInt(h, 16))},${a})`;
// tone 'up' / 'dn': news about a trade, coloured and kept longer.
const toast = (text, tone = '') => { const d = document.createElement('div'); d.className = tone; d.textContent = text; $('#toasts').append(d); setTimeout(() => d.remove(), tone ? 15000 : 6000); };
const uid = () => Math.random().toString(36).slice(2, 8);
const TFS = [['1', '1m'], ['5', '5m'], ['15', '15m'], ['30', '30m'], ['60', '1h'], ['240', '4h'], ['720', '12h'], ['1D', 'D']];
const TYPES = [['candles', 'Candles'], ['hollow', 'Hollow candles'], ['bars', 'Bars'], ['line', 'Line'], ['area', 'Area'], ['heikin', 'Heikin Ashi'], ['footprint', 'Footprint'], ['depth', 'Depth heatmap']];
// Date range -> how far back and the timeframe that shows it well.
const RANGES = [['1D', 86400, '5'], ['5D', 5 * 86400, '15'], ['1M', 30 * 86400, '60'], ['3M', 90 * 86400, '240'], ['6M', 180 * 86400, '720'], ['1Y', 365 * 86400, '1D']];
const LAYOUTS = { 1: 1, '2h': 2, '2v': 2, 3: 3, 4: 4 };

// ---------------------------------------------------------------- state
let cfg = { ...RR_DEF }, markets = {}, account = null, accErr = '', state, active = null, marketsReady;
const panes = [];
const grid = $('#grid');
const newInd = (type) => ({ id: uid(), type, color: PALETTE[0], ...(IND.DEFS[type].p && { p: { ...IND.DEFS[type].p } }) });
// A chart starts with the layers that say the most: where liquidity rests (DOM), where the volume traded (profile, HVN),
// who pushes and where it stopped (imbalance levels, absorption, CVD), where positions were flushed (liquidations),
// whether positions are being opened or closed (open interest). The rest is in Indicators, off.
const PHONE = matchMedia('(max-width:700px)').matches; // starts with the chart, a shut legend and the Trade panel only
const paneSt = (sym, res, full) => ({ id: uid(), sym, res, type: 'candles', lgShut: PHONE, inds: (full ? ['vol', 'vp', 'imbl', 'book', 'liq', 'absorb', 'sig', 'oi', 'cvd'] : ['vol', 'liq']).map(newInd) });
const DEFAULT = (old) => ({ v: 5, layout: '1', split: { x: 0.6, y: 0.55 }, panes: [{ ...paneSt('BTC', '1', true), mid: ['BTC', 1] }], // mid: Lighter's id for BTC, checked once the list is in
  side: { open: PHONE ? ['trade'] : ['watch', 'trade'], w: 320 },
  bottom: { open: !PHONE, h: 190, tab: 'positions' }, watch: null, tapeMin: 0, addr: old?.addr || '', slPct: old?.slPct || 0.5 });
let saveT;
const save = () => { clearTimeout(saveT); saveT = setTimeout(() => chrome.storage.local.set({ bxTerminal: state }), 300); };

// A small popup menu; closes on a click outside it or Esc.
function menu(anchor, html, init) {
  document.querySelector('.menu')?.remove();
  const mn = document.createElement('div'), b = anchor.getBoundingClientRect();
  mn.className = 'menu'; mn.innerHTML = html;
  document.body.append(mn);
  mn.style.left = `${Math.max(4, Math.min(b.left, innerWidth - mn.offsetWidth - 8))}px`; mn.style.top = `${Math.min(b.bottom + 4, innerHeight - mn.offsetHeight - 8)}px`;
  init?.(mn);
  // Capture phase: the chart and the drawing layer keep their presses to themselves, a menu still has to close on them.
  // Registered at once (the press that opened the menu is already over): a timer here can lose the race with the next press.
  addEventListener('pointerdown', function off(e) { if (mn.isConnected && mn.contains(e.target)) return; mn.remove(); removeEventListener('pointerdown', off, true); }, true);
  return mn;
}

// ---------------------------------------------------------------- chart grid: layouts and splitters
function rects() {
  const { x, y } = state.split;
  return { 1: [[0, 0, 1, 1]], '2h': [[0, 0, x, 1], [x, 0, 1 - x, 1]], '2v': [[0, 0, 1, y], [0, y, 1, 1 - y]],
    3: [[0, 0, x, 1], [x, 0, 1 - x, y], [x, y, 1 - x, 1 - y]], 4: [[0, 0, x, y], [x, 0, 1 - x, y], [0, y, x, 1 - y], [x, y, 1 - x, 1 - y]] }[state.layout];
}
const splitV = document.createElement('div'), splitH = document.createElement('div');
splitV.className = 'split v'; splitH.className = 'split h'; grid.append(splitV, splitH);
function placePanes() {
  if (!state) return; // the grid can be measured before the saved workspace has loaded
  const W = grid.clientWidth, H = grid.clientHeight, g = 2, { x, y } = state.split, l = state.layout;
  rects().forEach(([rx, ry, rw, rh], i) => {
    const p = panes[i];
    if (!p) return;
    const left = rx * W + (rx > 0 ? g : 0), top = ry * H + (ry > 0 ? g : 0);
    Object.assign(p.el.style, { left: `${left}px`, top: `${top}px`, width: `${(rx + rw) * W - (rx + rw < 1 ? g : 0) - left}px`, height: `${(ry + rh) * H - (ry + rh < 1 ? g : 0) - top}px` });
  });
  splitV.hidden = !['2h', '3', '4'].includes(l); splitH.hidden = !['2v', '3', '4'].includes(l);
  splitV.style.left = `${x * W - 2}px`;
  Object.assign(splitH.style, { top: `${y * H - 2}px`, left: l === '3' ? `${x * W + 2}px` : '0' });
  grid.classList.toggle('multi', panes.length > 1);
}
new ResizeObserver(placePanes).observe(grid);
for (const [el, axis] of [[splitV, 'x'], [splitH, 'y']]) el.addEventListener('pointerdown', (e) => {
  e.preventDefault(); el.setPointerCapture(e.pointerId); el.classList.add('drag');
  const r = grid.getBoundingClientRect();
  const move = (ev) => { state.split[axis] = Math.min(0.85, Math.max(0.15, axis === 'x' ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height)); placePanes(); };
  const up = () => { el.classList.remove('drag'); el.removeEventListener('pointermove', move); save(); };
  el.addEventListener('pointermove', move); el.addEventListener('pointerup', up, { once: true }); el.addEventListener('pointercancel', up, { once: true });
});
function setLayout(l) {
  state.layout = l;
  const n = LAYOUTS[l];
  while (panes.length > n) { const p = panes.pop(); state.panes = state.panes.filter((s) => s !== p.st); if (active === p) active = null; p.destroy(); }
  while (panes.length < n) { // a new chart: the active symbol on the next timeframe up
    const a = (active || panes[0])?.st, i = TFS.findIndex(([v]) => v === a?.res), st = paneSt(a?.sym || 'BTC', TFS[Math.min(TFS.length - 1, i + panes.length)][0], false);
    state.panes.push(st); panes.push(makePane(st, grid));
  }
  placePanes(); setActive(active || panes[0]); save();
}
function setActive(p) {
  if (!p || active === p) return;
  active = p; state.active = p.st.id;
  for (const x of panes) x.el.classList.toggle('act', x === p);
  refreshRail(); paintTrade(); followActive(); followTab(); save();
}

// ---------------------------------------------------------------- top toolbar
$('#ranges').innerHTML = RANGES.map(([l]) => `<button type="button" class="tb" data-r="${l}">${l}</button>`).join('');
$('#indBtn').innerHTML = `${ICON('ind')}Indicators`;
for (const [id, ic] of [['undoBtn', 'undo'], ['redoBtn', 'redo'], ['shotBtn', 'camera'], ['fullBtn', 'full'], ['moreBtn', 'more'], ['indFav', 'star1']]) $(`#${id}`).innerHTML = ICON(ic);
for (const b of document.querySelectorAll('dialog [data-close]')) { b.innerHTML = ICON('x', 22); b.onclick = () => b.closest('dialog').close(); }
for (const s of document.querySelectorAll('dialog .q span')) s.innerHTML = ICON('search', 22);
function refreshTop() {
  const st = active?.st;
  if (!st) return;
  $('#symBtn').innerHTML = `${ICON('search', 22)}${esc(st.sym)}`;
  // The favourite timeframes, and the one on the chart when it isn't one of them (TradingView's interval bar).
  const fav = state.favTf || TFS.map(([v]) => v);
  $('#tfs').innerHTML = TFS.filter(([v]) => fav.includes(v) || v === st.res).map(([v, l]) => `<button type="button" class="tb${v === st.res ? ' on' : ''}" data-res="${v}" title="${TFNAME[v]}">${l}</button>`).join('')
    + `<button type="button" class="tb ico" id="tfMore" title="Chart interval" aria-label="Chart interval" aria-haspopup="menu">${ICON('down', 18)}</button>`;
  $('#typeBtn').innerHTML = ICON(st.type || 'candles');
  $('#layBtn').innerHTML = layIcon(state.layout);
  $('#logBtn').classList.toggle('on', !!st.log);
  const [u, r] = DR.can();
  $('#undoBtn').disabled = !u; $('#redoBtn').disabled = !r;
}
$('#symBtn').onclick = () => openSymbols((s) => active.setSym(s));
$('#tfs').onclick = (e) => { if (e.target.closest('#tfMore')) return tfMenu(e.target.closest('#tfMore')); const r = e.target.closest('[data-res]')?.dataset.res; if (r) active.setRes(r); };
const TFNAME = { 1: '1 minute', 5: '5 minutes', 15: '15 minutes', 30: '30 minutes', 60: '1 hour', 240: '4 hours', 720: '12 hours', '1D': '1 day' };
// Every timeframe Lighter has, by minutes / hours / days; the star keeps one in the bar.
function tfMenu(btn) {
  const fav = state.favTf || TFS.map(([v]) => v), sec = [['Minutes', ['1', '5', '15', '30']], ['Hours', ['60', '240', '720']], ['Days', ['1D']]];
  menu(btn, sec.map(([h, list]) => `<h4>${h}</h4>` + list.map((v) => `<div class="trow${active.st.res === v ? ' on' : ''}"><button type="button" data-res="${v}"><span>${TFNAME[v]}</span></button>`
    + `<button type="button" class="star${fav.includes(v) ? ' on' : ''}" data-star="${v}" aria-label="${fav.includes(v) ? 'Remove' : 'Add'} ${TFNAME[v]} ${fav.includes(v) ? 'from' : 'to'} favourites">${ICON('star', 18)}</button></div>`).join('')).join(''),
  (m) => { m.classList.add('tools'); m.onclick = (ev) => {
    const st = ev.target.closest('[data-star]')?.dataset.star, r = ev.target.closest('[data-res]')?.dataset.res;
    if (st) { state.favTf = fav.includes(st) ? fav.filter((x) => x !== st) : [...fav, st]; save(); refreshTop(); return tfMenu($('#tfMore')); }
    if (r) { active.setRes(r); m.remove(); }
  }; });
}
$('#ranges').onclick = (e) => { const r = RANGES.find(([l]) => l === e.target.closest('[data-r]')?.dataset.r); if (r) active.setRes(r[2], r[1]); };
$('#typeBtn').onclick = (e) => menu(e.currentTarget, TYPES.map(([v, l]) => `<button type="button" data-v="${v}" class="${active.st.type === v ? 'on' : ''}">${ICON(v, 24)}${l}</button>`).join(''),
  (mn) => { mn.onclick = (ev) => { const v = ev.target.closest('[data-v]')?.dataset.v; if (v) { active.setType(v); mn.remove(); } }; });
// What the charts of a layout share (TradingView's layout sync): symbol, interval, the cursor, the time range.
const SYNC = [['sym', 'Symbol'], ['res', 'Interval'], ['cross', 'Crosshair'], ['time', 'Time (scroll and zoom)']];
const syncOn = () => ({ cross: true, time: true, ...state.sync });
let syncing = false;
// A chart changed `k`: the other charts on screen do the same, once (their own change doesn't come back here).
function syncCharts(src, k, ...a) {
  if (syncing || panes.length < 2 || !syncOn()[k]) return;
  syncing = true;
  try { for (const p of panes) if (p !== src) ({ sym: p.setSym, res: p.setRes, cross: p.showCross, time: p.showTime })[k](...a); } finally { syncing = false; }
}
$('#layBtn').onclick = (e) => menu(e.currentTarget, `<h4>Charts on screen</h4><div class="lay">${Object.keys(LAYICON).map((l) => `<button type="button" data-l="${l}" class="${state.layout === l ? 'on' : ''}" aria-label="Layout ${l}">${layIcon(l)}</button>`).join('')}</div>`
  + `<h4>Sync in layout</h4>${SYNC.map(([k, t]) => `<label class="syncrow"><input type="checkbox" data-sync="${k}"${syncOn()[k] ? ' checked' : ''}><span>${t}</span></label>`).join('')}`,
  (mn) => {
    mn.onclick = (ev) => { const l = ev.target.closest('[data-l]')?.dataset.l; if (l) { setLayout(l); refreshTop(); mn.remove(); } };
    mn.onchange = (ev) => { const k = ev.target.dataset.sync; if (k) { state.sync = { ...syncOn(), [k]: ev.target.checked }; save(); } };
  });
$('#undoBtn').onclick = () => DR.undo(); $('#redoBtn').onclick = () => DR.redo();
$('#logBtn').onclick = () => { active.setLog(!active.st.log); refreshTop(); };
$('#autoBtn').onclick = () => active.autoScale();
$('#shotBtn').onclick = async () => {
  const c = await active.shot(), a = document.createElement('a');
  a.download = `${active.st.sym}-${TFS.find(([v]) => v === active.st.res)[1]}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.png`;
  a.href = c.toDataURL('image/png'); a.click();
  toast('Chart saved to your downloads');
};
$('#fullBtn').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.());
$('#moreBtn').onclick = (e) => menu(e.currentTarget, `<button type="button" data-a="opt">Settings</button><label class="syncrow"><input type="checkbox" data-countdown${state.countdown ? ' checked' : ''}>Countdown to candle close</label><button type="button" data-a="keys">Keyboard shortcuts<kbd>?</kbd></button>${globalThis.bracketKey ? '<button type="button" data-a="key">Lighter API key…</button>' : ''}${PHONE ? `<button type="button" data-a="lines">${active?.st.hideLines ? 'Show' : 'Hide'} the order lines</button>` : ''}<hr>` + '<button type="button" data-a="reset">Reset the workspace</button>'
  // the charting library's attribution (its logo is off on the chart: it sat on the oscillator legends)
  + '<hr><a class="attr" href="https://www.tradingview.com/" target="_blank" rel="noopener">Charts by TradingView Lightweight Charts™</a><a class="attr" href="https://www.streamlinehq.com/" target="_blank" rel="noopener">Icons by Streamline, CC BY 4.0</a>',
  (mn) => {
    $('[data-countdown]', mn).onchange = (e) => {
      state.countdown = e.target.checked; save();
      for (const p of panes) p.countdown();
    };
    mn.onclick = (ev) => {
      const a = ev.target.closest('[data-a]')?.dataset.a;
      if (a === 'opt') chrome.runtime.openOptionsPage?.();
      if (a === 'lines') hideLines();
      if (a === 'keys') keysDialog();
      if (a === 'key') bracketKey(); // the web app (web/host.js): the key goes to your server
      if (a === 'reset') { for (const p of panes.splice(0)) p.destroy(); active = null; state = DEFAULT(state); build(); save(); loadMarkets(); }
      if (a) mn.remove();
    };
  });
setInterval(() => {
  if (state?.countdown) for (const p of panes) p.countdown();
  const d = new Date(), o = -d.getTimezoneOffset() / 60;
  $('#clock').textContent = `${d.toLocaleTimeString([], { hour12: false })} UTC${o >= 0 ? '+' : '−'}${Math.abs(o)}`;
}, 1000);

// ---------------------------------------------------------------- left rail: drawing tools
// Grouped as TradingView's: a group shows the tool used last, the arrow at its edge opens the others. A star puts a tool on
// the favourites bar that floats over the chart.
const TGROUPS = [['cursors', [['cursor', 'Cross', 'Esc']]],
  ['lines', [['trend', 'Trend line', '⌥T'], ['ray', 'Ray'], ['hline', 'Horizontal line', '⌥H'], ['hray', 'Horizontal ray', '⌥J'], ['vline', 'Vertical line', '⌥V']]],
  ['fib', [['fib', 'Fib retracement', '⌥F']]], ['shapes', [['rect', 'Rectangle', '⌥⇧R'], ['brush', 'Brush']]], ['notes', [['text', 'Text']]],
  ['forecast', [['long', 'Long position'], ['short', 'Short position']]], ['measure', [['measure', 'Measure']]]];
const TOOL = Object.fromEntries(TGROUPS.flatMap(([g, list]) => list.map(([k, name, key]) => [k, { g, name, key }])));
const TOGGLES = [['magnet', 'Magnet: snap to open, high, low, close', 'magnet'], ['stay', 'Keep drawing', 'stay'], ['locked', 'Lock all drawings', 'lock'], ['hidden', 'Hide all drawings', 'eyeOff']];
const tipOf = (k) => `${TOOL[k].name}${TOOL[k].key ? ` (${TOOL[k].key})` : ''}`;
function paintRail() {
  const pick = state?.railPick || {};
  $('#rail').innerHTML = TGROUPS.map(([g, list], i) => {
    const k = list.some(([t]) => t === DR.S.tool) ? DR.S.tool : pick[g] || list[0][0];
    return `${i === 1 || i === 6 ? '<hr>' : ''}<div class="tg"><button type="button" data-tool="${k}" title="${tipOf(k)}" aria-label="${tipOf(k)}">${ICON(k)}</button>`
      + (list.length > 1 ? `<button type="button" class="fly" data-fly="${g}" title="More ${TOOL[k].name.toLowerCase()} tools" aria-label="More tools" aria-haspopup="menu">${ICON('chev', 12)}</button>` : '') + '</div>';
  }).join('') + '<hr>'
    + TOGGLES.map(([k, label, ic]) => `<button type="button" data-tg="${k}" title="${label}" aria-label="${label}">${ICON(ic)}</button>`).join('')
    + `<button type="button" data-lines title="Order lines of the active chart (ENTRY, SL, TP)" aria-label="Order lines of the active chart">${ICON('olines')}</button>`
    + `<hr><button type="button" data-clear title="Remove all drawings of this symbol" aria-label="Remove all drawings">${ICON('trash')}</button>`
    + `<span class="grow"></span><button type="button" data-favbar title="Show the favourite drawing tools bar" aria-label="Favourite drawing tools bar">${ICON('favbar')}</button>`;
}
function refreshRail() {
  if (!state) return;
  paintRail();
  for (const b of $('#rail').querySelectorAll('[data-tool]')) { const on = b.dataset.tool === DR.S.tool; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
  for (const b of $('#rail').querySelectorAll('[data-tg]')) { const on = !!DR.S[b.dataset.tg]; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
  const lb = $('#rail [data-lines]'); const lines = !!active && !active.st.hideLines; lb.classList.toggle('on', lines); lb.setAttribute('aria-pressed', lines);
  const fb = $('#rail [data-favbar]'); fb.classList.toggle('on', !!state?.favBar); fb.setAttribute('aria-pressed', !!state?.favBar);
  paintFavBar(); refreshTop();
}
const pickTool = (k) => { if (TOOL[k]) (state.railPick ||= {})[TOOL[k].g] = k; save(); DR.setTool(k); };
$('#rail').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.fly) return toolMenu(b, b.dataset.fly);
  if (b.dataset.tool) pickTool(b.dataset.tool);
  else if (b.dataset.tg) { DR.S[b.dataset.tg] = !DR.S[b.dataset.tg]; state.draw = { magnet: DR.S.magnet, stay: DR.S.stay, locked: DR.S.locked, hidden: DR.S.hidden }; save(); DR.setTool(DR.S.tool); }
  else if ('lines' in b.dataset) hideLines();
  else if ('favbar' in b.dataset) { state.favBar = !state.favBar; save(); refreshRail(); }
  else if (active) DR.clear(active.st.sym);
};
// A group's tools beside the rail: name, key, and the star that puts it on the favourites bar.
function toolMenu(btn, g) {
  const list = TGROUPS.find(([x]) => x === g)[1], fav = state.favTools || [];
  const mn = menu(btn, list.map(([k, name, key]) => `<div class="trow${DR.S.tool === k ? ' on' : ''}"><button type="button" data-k="${k}">${ICON(k)}<span>${name}</span><kbd>${key || ''}</kbd></button>`
    + `<button type="button" class="star${fav.includes(k) ? ' on' : ''}" data-star="${k}" title="${fav.includes(k) ? 'Remove from' : 'Add to'} favourites" aria-label="${fav.includes(k) ? 'Remove' : 'Add'} ${name} ${fav.includes(k) ? 'from' : 'to'} favourites">${ICON('star', 18)}</button></div>`).join(''),
  (m) => { m.classList.add('tools'); m.onclick = (ev) => {
    const st = ev.target.closest('[data-star]')?.dataset.star, k = ev.target.closest('[data-k]')?.dataset.k;
    if (st) { state.favTools = fav.includes(st) ? fav.filter((x) => x !== st) : [...fav, st]; if (!fav.includes(st)) state.favBar = true; save(); refreshRail(); return toolMenu(btn, g); }
    if (k) { pickTool(k); m.remove(); }
  }; });
  const r = btn.closest('.tg').getBoundingClientRect(); mn.style.left = `${r.right + 4}px`; mn.style.top = `${r.top}px`;
}
// The favourites bar: the starred tools in a small bar over the charts that can be dragged anywhere (TradingView's).
const favEl = document.createElement('div');
favEl.className = 'favtools'; favEl.setAttribute('role', 'toolbar'); favEl.setAttribute('aria-label', 'Favourite drawing tools');
grid.append(favEl);
function paintFavBar() {
  const list = (state?.favTools || []).filter((k) => TOOL[k]);
  favEl.hidden = !state?.favBar || !list.length;
  if (favEl.hidden) return;
  const [x, y] = state.favPos || [0.4, 0.02];
  favEl.style.left = `${x * 100}%`; favEl.style.top = `${y * 100}%`;
  favEl.innerHTML = '<span class="grip" title="Drag" aria-hidden="true"></span>' + list.map((k) => `<button type="button" data-tool="${k}" class="${DR.S.tool === k ? 'on' : ''}" title="${tipOf(k)}" aria-label="${tipOf(k)}">${ICON(k)}</button>`).join('');
}
favEl.onclick = (e) => { const k = e.target.closest('[data-tool]')?.dataset.tool; if (k) pickTool(k); };
favEl.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.grip')) return;
  e.preventDefault(); const r = grid.getBoundingClientRect(), b = favEl.getBoundingClientRect(), dx = e.clientX - b.left, dy = e.clientY - b.top;
  const move = (ev) => { state.favPos = [Math.min(0.95, Math.max(0, (ev.clientX - dx - r.left) / r.width)), Math.min(0.95, Math.max(0, (ev.clientY - dy - r.top) / r.height))]; paintFavBar(); };
  const up = () => { removeEventListener('pointermove', move); save(); };
  addEventListener('pointermove', move); addEventListener('pointerup', up, { once: true });
});
function hideLines() { if (!active) return; active.st.hideLines = !active.st.hideLines; save(); active.trade(); refreshRail(); } // each chart has its own switch
DR.on(refreshRail);

// ---------------------------------------------------------------- symbol search (all Lighter markets)
let symPick = null, symCur = 0;
// Every Lighter market. A click on a column sorts by it (again: the other way round); with a search, symbols that
// start with it come first.
const SYM_COLS = [['symbol', 'Symbol'], ['last', 'Last'], ['chg', '24h'], ['vol24', 'Volume'], ['oiUsd', 'Open interest'], ['funding', 'Funding / h']];
let symSort = ['vol24', -1];
function openSymbols(pick, title = 'Symbol search', q = '') {
  symPick = pick; symCur = 0;
  $('#symTitle').textContent = title; $('#symQ').value = q; $('#symQ').placeholder = `Search ${Object.keys(markets).length} Lighter markets`;
  paintSymbols(); $('#symDlg').showModal(); $('#symQ').focus();
}
function symRows() {
  const q = $('#symQ').value.trim().toUpperCase().replace(/[-_/]?(USDT|USDC|USD)$/, '');
  const [k, dir] = symSort, by = (a, b) => dir * (k === 'symbol' ? a.symbol.localeCompare(b.symbol) : (a[k] ?? -Infinity) - (b[k] ?? -Infinity));
  return Object.values(markets).filter((m) => m.symbol.includes(q)).sort((a, b) => (b.symbol.startsWith(q) - a.symbol.startsWith(q)) || by(a, b) || 0);
}
function paintSymbols() {
  const rows = symRows(); symCur = Math.min(symCur, Math.max(0, rows.length - 1));
  const [sk, dir] = symSort;
  $('#symList').innerHTML = '<div class="srow shead">' + SYM_COLS.map(([k, t]) => `<button type="button" data-sort="${k}"${k === sk ? ' class="on"' : ''} title="Sort by ${t.toLowerCase()}">${t}${k === sk ? ICON(dir > 0 ? 'up' : 'down', 14) : ''}</button>`).join('') + '<span></span></div>'
    + (rows.length ? rows.map((m, i) => `<div class="srow${i === symCur ? ' cur' : ''}" data-s="${esc(m.symbol)}" role="option"><b>${esc(m.symbol)}</b><span>${f(m.last, m.dec)}</span>`
      + `<span class="${m.chg >= 0 ? 'up' : 'dn'}">${signed(m.chg, 2)}%</span><em>${OF.short(m.vol24 || 0)}</em><em>${OF.short(m.oiUsd || 0)}</em>`
      + `<span class="${m.funding >= 0 ? 'up' : 'dn'}">${Number.isFinite(m.funding) ? `${signed(m.funding, 4)}%` : '–'}</span>`
      + `<button type="button" class="star${state.watch?.includes(m.symbol) ? ' on' : ''}" title="Watchlist" aria-label="Toggle ${esc(m.symbol)} in the watchlist">${ICON('star', 20)}</button></div>`).join('')
      : `<div class="empty">No Lighter market matches “${esc($('#symQ').value)}”.</div>`);
}
$('#symQ').oninput = () => { symCur = 0; paintSymbols(); };
$('#symQ').onkeydown = (e) => {
  const rows = symRows();
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    symCur = Math.max(0, Math.min(rows.length - 1, symCur + (e.key === 'ArrowDown' ? 1 : -1)));
    paintSymbols();
    $('#symList .cur')?.scrollIntoView({ block: 'nearest' });
  }
  // preventDefault: closing hands the focus back to the button that opened the search, and the same Enter would press it again
  if (e.key === 'Enter') { e.preventDefault(); if (rows[symCur]) { $('#symDlg').close(); symPick?.(rows[symCur].symbol); } }
};
$('#symList').onclick = (e) => {
  const k = e.target.closest('[data-sort]')?.dataset.sort;
  if (k) { // the same column again turns it round; a new one starts with the biggest (symbols: A first)
    symSort = [k, k === symSort[0] ? -symSort[1] : k === 'symbol' ? 1 : -1]; symCur = 0;
    paintSymbols(); $('#symList').scrollTop = 0; return $('#symQ').focus();
  }
  const s = e.target.closest('[data-s]')?.dataset.s;
  if (!s) return;
  if (e.target.closest('.star')) { toggleWatch(s); paintSymbols(); return; }
  $('#symDlg').close(); symPick?.(s);
};

// ---------------------------------------------------------------- indicators dialog and settings
function paintIndicators() {
  const q = $('#indQ').value.trim().toLowerCase(), fav = state.favInd || [], groups = fav.length && !q ? { Favorites: fav.filter((t) => IND.DEFS[t]).map((t) => [t, IND.DEFS[t]]) } : {};
  for (const [type, d] of Object.entries(IND.DEFS)) if (!q || `${d.name} ${d.short} ${d.group}`.toLowerCase().includes(q)) (groups[d.group] ||= []).push([type, d]);
  $('#indList').innerHTML = Object.entries(groups).map(([g, list]) => `<div class="igroup">${g}</div>` + list.map(([type, d]) =>
    `<div class="irow"><button type="button" class="istar${fav.includes(type) ? ' on' : ''}" data-fav="${type}" aria-label="${fav.includes(type) ? 'Remove' : 'Add'} ${esc(d.name)} ${fav.includes(type) ? 'from' : 'to'} favorites">${ICON('star', 18)}</button><button type="button" class="iadd" data-type="${type}"><span>${d.name}</span><em>${d.hint || (d.many ? 'add as many as you need' : '')}</em>${!d.many && active.has(type) ? `<span class="ck">${ICON('check', 20)}</span>` : ''}</button></div>`).join('')).join('')
    || '<div class="empty">Nothing by that name.</div>';
}
$('#indBtn').onclick = () => { $('#indQ').value = ''; paintIndicators(); $('#indDlg').showModal(); $('#indQ').focus(); };
$('#indQ').oninput = paintIndicators;
$('#indList').onclick = (e) => {
  const fv = e.target.closest('[data-fav]')?.dataset.fav, t = e.target.closest('[data-type]')?.dataset.type, fav = state.favInd || [];
  if (fv) { state.favInd = fav.includes(fv) ? fav.filter((x) => x !== fv) : [...fav, fv]; save(); refreshTop(); return paintIndicators(); }
  if (t) { active.addInd(t); paintIndicators(); }
};
// The favourite indicators one click away, beside the Indicators button (TradingView's).
$('#indFav').onclick = (e) => {
  const fav = (state.favInd || []).filter((t) => IND.DEFS[t]);
  menu(e.currentTarget, fav.length ? '<h4>Favorite indicators</h4>' + fav.map((t) => `<button type="button" data-type="${t}">${esc(IND.DEFS[t].name)}</button>`).join('')
    : '<p class="mhint">Star an indicator in the Indicators dialog to have it here.</p>', (m) => {
      m.onclick = (ev) => { const t = ev.target.closest('[data-type]')?.dataset.type; if (t) { active.addInd(t); m.remove(); } };
    });
};
// Indicator settings, as TradingView has them: Inputs, Style and Visibility in one dialog. A change shows on the chart at
// once; Ok keeps it, Cancel (Esc, the cross) puts back what was there, Defaults returns the indicator to how it is added.
// An indicator with a schema lays its inputs out in groups, several inputs on one row, tooltips.
// TradingView's colour palette: grey ramp on top, then ten hues in six shades.
const SWATCHES = ['#ffffff', '#d1d4dc', '#b2b5be', '#9598a1', '#787b86', '#5d606b', '#434651', '#2a2e39', '#131722', '#000000',
  '#f23645', '#ff9800', '#ffeb3b', '#4caf50', '#089981', '#00bcd4', '#2962ff', '#673ab7', '#9c27b0', '#e91e63',
  '#fccbcd', '#ffe0b2', '#fff9c4', '#c8e6c9', '#ace5dc', '#b2ebf2', '#bbd9fb', '#d1c4e9', '#e1bee7', '#f8bbd0',
  '#f7525f', '#ffb74d', '#fff176', '#81c784', '#42bda8', '#4dd0e1', '#5b9cf6', '#9575cd', '#ba68c8', '#f06292',
  '#b22833', '#f57c00', '#fbc02d', '#388e3c', '#056656', '#0097a7', '#1848cc', '#512da8', '#7b1fa2', '#c2185b'];
const hex8 = (c) => (c.length === 7 ? c + 'ff' : c).toLowerCase();
const swatchCss = (c) => `--sw:${c.length === 9 ? hexA(c.slice(0, 7), parseInt(c.slice(7), 16) / 255) : c}`;
// A colour swatch's picker: the palette, any colour, and its opacity when the value carries one (#rrggbbaa).
function colorPick(btn, value, alpha, done) {
  document.querySelector('.cpick')?.remove();
  const pk = document.createElement('div'), r = btn.getBoundingClientRect();
  let c = value;
  pk.className = 'cpick'; pk.setAttribute('role', 'dialog'); pk.setAttribute('aria-label', 'Colour');
  const paint = () => {
    const a = alpha ? parseInt(hex8(c).slice(7), 16) / 255 : 1;
    pk.innerHTML = `<div class="sws">${SWATCHES.map((s) => `<button type="button" data-c="${s}" style="${swatchCss(s)}" class="${c.slice(0, 7).toLowerCase() === s ? 'on' : ''}" aria-label="${s}"></button>`).join('')}</div>`
      + `<label class="cu">Custom <input type="color" value="${c.slice(0, 7)}"></label>`
      + (alpha ? `<label class="op">Opacity <input type="range" min="0" max="100" value="${Math.round(a * 100)}"><output>${Math.round(a * 100)}%</output></label>` : '');
  };
  const set = (rgb, a) => { c = alpha ? rgb + Math.round(a * 255).toString(16).padStart(2, '0') : rgb; done(c); btn.style.cssText = swatchCss(c); };
  const curA = () => alpha ? parseInt(hex8(c).slice(7), 16) / 255 : 1;
  pk.onclick = (e) => { const s = e.target.closest('[data-c]')?.dataset.c; if (s) { set(s, curA() || 1); paint(); } };
  pk.oninput = (e) => {
    if (e.target.type === 'color') set(e.target.value, curA() || 1);
    if (e.target.type === 'range') { set(c.slice(0, 7), e.target.value / 100); pk.querySelector('output').textContent = `${e.target.value}%`; }
  };
  paint(); btn.closest('dialog').append(pk);
  const dr = btn.closest('dialog').getBoundingClientRect();
  pk.style.left = `${Math.min(r.left - dr.left, dr.width - 250)}px`; pk.style.top = `${r.bottom - dr.top + 4}px`;
  const away = (e) => { if (!pk.contains(e.target) && e.target !== btn) { pk.remove(); removeEventListener('pointerdown', away, true); } };
  setTimeout(() => addEventListener('pointerdown', away, true));
}
function indSettings(p, ind) {
  const d = IND.DEFS[ind.type], was = JSON.stringify(ind), tabs = [d.p && 'Inputs', d.plots && 'Style', 'Visibility'].filter(Boolean), dlg = document.createElement('dialog');
  let tab = tabs[0], keep = false;
  if (d.p) ind.p = IND.inputs(ind); // a layer saved before it had all its inputs
  dlg.className = 'iset'; dlg.setAttribute('aria-label', `${d.name} settings`);
  dlg.innerHTML = `<header><h2>${esc(d.name)}</h2><button type="button" data-x="cancel" aria-label="Close">${ICON('x', 22)}</button></header>
    <div class="tabs" role="tablist">${tabs.map((t) => `<button type="button" class="tab" role="tab" data-tab="${t}">${t}</button>`).join('')}</div><div class="body"></div>
    <footer><button type="button" class="btn" data-x="defaults">Defaults</button><span></span><button type="button" class="btn" data-x="cancel">Cancel</button><button type="button" class="btn ok" data-x="ok">Ok</button></footer>`;
  const body = $('.body', dlg), opts = (list, v) => list.map(([n, t]) => `<option value="${n}"${String(n) === String(v) ? ' selected' : ''}>${esc(t)}</option>`).join('');
  const sw = (attr, c, alpha, label) => `<button type="button" class="sw" ${attr} data-alpha="${alpha ? 1 : ''}" data-v="${c}" style="${swatchCss(c)}" aria-label="${esc(label || 'Colour')}"></button>`;
  const tip = (t) => t ? `<span class="tip" title="${esc(t)}" aria-label="${esc(t)}">i</span>` : '';
  // One input of a schema: a switch with its name after it, the rest with the name before.
  const field = (x, v) => {
    const a = `data-k="${x.k}" data-t="${x.type}"`, name = x.label ? `<span>${esc(x.label)}</span>` : '';
    if (x.type === 'bool') return `<label class="ck"><input type="checkbox" ${a}${v ? ' checked' : ''}><i></i>${name}</label>${tip(x.tip)}`;
    if (x.type === 'color') return `${name}${sw(a, v, true, x.label || x.k)}${tip(x.tip)}`;
    if (x.type === 'select' || x.options) return `${name}<select ${a}>${opts(x.options.map((o) => (Array.isArray(o) ? o : [o, o])), v)}</select>${tip(x.tip)}`;
    return `${name}<input class="in num" type="number" ${a} value="${v}"${x.min != null ? ` min="${x.min}"` : ''}${x.max != null ? ` max="${x.max}"` : ''} step="${x.step || (x.type === 'int' ? 1 : 0.1)}">${tip(x.tip)}`;
  };
  const schemaInputs = () => {
    let html = '', group = null;
    for (let i = 0; i < d.schema.length;) {
      const x = d.schema[i];
      if (x.group !== group) { group = x.group; if (group) html += `<div class="grp">${esc(group)}</div>`; }
      const row = [x]; // inputs that share an inline id sit on one row
      while (x.inline && d.schema[i + row.length]?.inline === x.inline && d.schema[i + row.length].group === x.group) row.push(d.schema[i + row.length]);
      html += `<div class="row">${row.map((y) => `<span class="f">${field(y, ind.p[y.k])}</span>`).join('')}</div>`;
      i += row.length;
    }
    return html;
  };
  const paint = () => {
    const S = p.styleOf(ind);
    for (const b of dlg.querySelectorAll('[data-tab]')) { b.classList.toggle('on', b.dataset.tab === tab); b.setAttribute('aria-selected', b.dataset.tab === tab); }
    body.innerHTML = tab === 'Inputs' ? (d.schema ? schemaInputs() : Object.entries(ind.p).map(([k, v]) => { // a choice, a switch or a number
      const name = IND.LABEL[k] || k, [min, step] = IND.NUM[k] || [1, 1];
      if (IND.OPTS[k]) return `<label class="row"><span class="nm">${name}</span><select data-k="${k}" data-t="opt">${opts(IND.OPTS[k], v)}</select></label>`;
      if (typeof v === 'boolean') return `<div class="row"><label class="ck"><input type="checkbox" data-k="${k}" data-t="bool"${v ? ' checked' : ''}><i></i><span>${name}</span></label></div>`;
      return `<label class="row"><span class="nm">${name}</span><input class="in num" type="number" data-k="${k}" value="${v}" min="${min}" step="${step}"></label>`;
    }).join(''))
      : tab === 'Style' ? d.plots.map((pl) => { // a line: shown or not, colour, thickness, line style; bars and labels: their colour
        const s = S[pl.k], name = esc(pl.name);
        return `<div class="row" data-pl="${pl.k}">${pl.fill ? `<span class="nm">${name}</span>` : `<label class="ck nm"><input type="checkbox" data-f="hidden"${s.hidden ? '' : ' checked'}><i></i><span>${name}</span></label>`}
          ${sw('data-f="color"', s.color, false, `${pl.name} colour`)}${pl.fill ? '' : `<select data-f="width" aria-label="${name} thickness">${opts([1, 2, 3, 4].map((n) => [n, `${n} px`]), s.width)}</select>
          <select data-f="style" aria-label="${name} line style">${opts([[0, 'Solid'], [2, 'Dashed'], [1, 'Dotted']], s.style)}</select>`}</div>`;
      }).join('')
      : TFS.map(([v, t]) => `<div class="row"><label class="ck"><input type="checkbox" data-vis="${v}"${ind.vis?.includes(v) ? '' : ' checked'}><i></i><span>${t}</span></label></div>`).join('');
  };
  const apply = (t, value) => { // one input changed: into the indicator, onto the chart
    const { k, f } = t.dataset, type = t.dataset.t;
    if (t.dataset.vis) { const v = t.dataset.vis; ind.vis = t.checked ? (ind.vis || []).filter((x) => x !== v) : [...(ind.vis || []), v]; if (!ind.vis.length) delete ind.vis; }
    else if (k && (type === 'opt' || type === 'select')) { const x = d.schema?.find((y) => y.k === k); ind.p[k] = x?.options && typeof x.def === 'number' ? +t.value : t.value; }
    else if (k && type === 'bool') ind.p[k] = t.checked;
    else if (k && type === 'color') ind.p[k] = value;
    else if (k) {
      const v = +t.value, x = d.schema?.find((y) => y.k === k), [min, step] = x ? [x.min ?? -Infinity, x.type === 'int' ? 1 : 0.01] : IND.NUM[k] || [1, 1];
      if (!Number.isFinite(v) || v < min || (!x && min > 0 && !(v > 0))) return;
      ind.p[k] = step < 1 ? v : Math.round(v);
    }
    else if (f) ((ind.s ||= {})[t.closest('[data-pl]').dataset.pl] ||= {})[f] = f === 'hidden' ? !t.checked : f === 'color' ? value : +t.value;
    p.updateInd(ind);
    if (k === 'shape' && OF.SIDE.includes(t.value)) p.fpRoom();
  };
  body.oninput = (e) => apply(e.target);
  dlg.onclick = (e) => {
    const x = e.target.closest('[data-x]')?.dataset.x, tb = e.target.closest('[data-tab]')?.dataset.tab, s = e.target.closest('.sw');
    if (s) return colorPick(s, s.dataset.v, !!s.dataset.alpha, (c) => { s.dataset.v = c; apply(s, c); });
    if (tb) { tab = tb; return paint(); }
    if (x === 'defaults') { delete ind.s; delete ind.vis; if (d.p) ind.p = { ...d.p }; p.updateInd(ind); return paint(); }
    if (x) { keep = x === 'ok'; dlg.close(); }
  };
  dlg.onclose = () => {
    if (!keep) { for (const k in ind) delete ind[k]; Object.assign(ind, JSON.parse(was)); p.updateInd(ind); }
    dlg.remove();
  };
  document.body.append(dlg); dlg.showModal(); paint();
}

// ---------------------------------------------------------------- right sidebar: watchlist, trade, order book, time & sales
const PANELS = [['watch', 'Watchlist and details', 'list'], ['trade', 'Trade through your Lighter tab', 'trade'], ['book', 'Order book', 'book'], ['tape', 'Time and sales', 'tape']];
const side = $('#side'), sidePanels = new Map();
$('#rrail').innerHTML = PANELS.map(([id, label, ic]) => `<button type="button" data-p="${id}" title="${label}" aria-label="${label}">${ICON(ic)}</button>`).join('');
$('#rrail').onclick = (e) => {
  const id = e.target.closest('[data-p]')?.dataset.p;
  if (!id) return;
  const o = state.side.open, i = o.indexOf(id);
  if (i >= 0) o.splice(i, 1); else o.push(id);
  save(); renderSide();
};
function renderSide() {
  for (const p of sidePanels.values()) { p.destroy?.(); p.el.remove(); }
  sidePanels.clear();
  const open = PANELS.map(([id]) => id).filter((id) => state.side.open.includes(id));
  side.hidden = !open.length; side.style.width = `${state.side.w}px`;
  for (const b of $('#rrail').children) { const on = open.includes(b.dataset.p); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
  for (const id of open) {
    const el = document.createElement('section'); el.className = 'panel'; el.dataset.p = id; side.append(el);
    const p = { el, id };
    ({ watch: watchPanel, trade: tradePanel, book: bookPanel, tape: tapePanel })[id](p);
    el.querySelector('[data-a=close]').onclick = () => { state.side.open = state.side.open.filter((x) => x !== id); save(); renderSide(); };
    sidePanels.set(id, p);
  }
  followActive();
}
const head = (title, extra = '') => `<div class="ph"><h2>${title}</h2><small data-k="sub"></small><span class="grow"></span>${extra}<button type="button" data-a="close" title="Close panel" aria-label="Close panel">${ICON('x', 20)}</button></div>`;
$('#side .rsz').addEventListener('pointerdown', (e) => {
  e.preventDefault(); const el = e.currentTarget; el.setPointerCapture(e.pointerId);
  const x0 = e.clientX, w0 = state.side.w;
  const move = (ev) => { state.side.w = Math.min(560, Math.max(240, w0 + x0 - ev.clientX)); side.style.width = `${state.side.w}px`; };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', () => { el.removeEventListener('pointermove', move); save(); }, { once: true });
});
// Panels that show one market follow the active chart.
function followActive() { for (const p of sidePanels.values()) p.follow?.(); paintPanels(); }
function paintPanels() { for (const p of sidePanels.values()) p.paint?.(); paintBottom(); }

function toggleWatch(s) { const w = state.watch ||= []; const i = w.indexOf(s); if (i >= 0) w.splice(i, 1); else w.push(s); save(); sidePanels.get('watch')?.paint(); }
function watchPanel(p) {
  p.el.innerHTML = head('Watchlist', `<button type="button" data-a="add" title="Add a symbol" aria-label="Add a symbol">${ICON('plus', 20)}</button>`)
    + '<div class="pb"><table class="wl"><thead><tr><th>Symbol</th><th>Last</th><th>Chg%</th><th style="width:66px">Vol</th></tr></thead><tbody></tbody></table></div><div class="det"></div>';
  const body = $('tbody', p.el), det = $('.det', p.el);
  let built = null;
  $('[data-a=add]', p.el).onclick = () => openSymbols((s) => { if (!state.watch?.includes(s)) toggleWatch(s); }, 'Add to watchlist');
  body.onclick = (e) => {
    const s = e.target.closest('tr')?.dataset.s;
    if (!s) return;
    if (e.target.closest('.rm')) return toggleWatch(s);
    active?.setSym(s);
  };
  p.paint = () => {
    const list = state.watch || [], key = list.join();
    if (key !== built) { // rows are patched in place afterwards, so a click is never lost to a repaint
      built = key;
      body.innerHTML = list.map((s) => `<tr data-s="${esc(s)}"><td>${esc(s)}</td><td></td><td></td><td><span></span><button type="button" class="rm" title="Remove" aria-label="Remove ${esc(s)}">${ICON('x', 16)}</button></td></tr>`).join('');
    }
    for (const tr of body.children) {
      const m = markets[tr.dataset.s], c = tr.children;
      tr.classList.toggle('on', tr.dataset.s === active?.st.sym);
      if (!m) continue;
      const last = f(m.last, m.dec), chg = `${signed(m.chg, 2)}%`;
      if (c[1].textContent !== last) c[1].textContent = last;
      if (c[2].textContent !== chg) { c[2].textContent = chg; c[2].className = m.chg >= 0 ? 'up' : 'dn'; }
      const v = OF.short(m.vol24 || 0); if (c[3].firstChild.textContent !== v) c[3].firstChild.textContent = v;
    }
    const m = active?.market() || markets[active?.st.sym];
    const html = !m ? '' : `<div class="big"><b>${f(active.last() ?? m.last, m.dec)}</b><em>USD</em><span class="${m.chg >= 0 ? 'up' : 'dn'}">${signed(m.chg, 2)}%</span></div><div class="kv">`
      + [['Mark', f(m.mark, m.dec)], ['Index', f(m.index, m.dec)], ['24h range', `${f(m.lo, m.dec)} – ${f(m.hi, m.dec)}`], ['24h volume', `${OF.short(m.vol24 || 0)} USD`],
        ['Open interest', `${OF.short(m.oiUsd || 0)} USD`], ['Funding / h', Number.isFinite(m.funding) ? `${signed(m.funding, 4)}%` : '–'], ['Max leverage', `${m.maxLev}x`]]
        .map(([k, v]) => `<span>${k}</span><b>${v}</b>`).join('') + '</div>';
    if (det.innerHTML !== html) det.innerHTML = html;
    $('[data-k=sub]', p.el).textContent = active ? `${active.st.sym} selected` : '';
  };
}

function tradePanel(p) {
  p.el.innerHTML = head('Trade') + `<div class="pb"><div class="ord">
    <div class="tabmsg" data-k="tabMsg"></div>
    <div data-k="ordBody" style="display:contents">
      <div class="seg" role="group" aria-label="Order type"><button type="button" data-m="limit">Limit</button><button type="button" data-m="market">Market</button></div>
      <div class="kv">
        <div data-k="simRow" style="display:none"><span>Capital</span><b><input class="in num cap" type="number" step="any" min="1" aria-label="Capital the size is planned on" title="Your available balance; type another amount to simulate it"> <button type="button" class="btn rsim" aria-pressed="false" title="Plan with a simulated capital; orders are off meanwhile">Sim</button></b></div>
        <span>Risk per trade</span><b><input class="in num risk" type="number" step="0.01" min="0.01" aria-label="Risk per trade"> % <button type="button" class="btn rmax" aria-pressed="false" title="Always use the biggest risk you can open, also when the lines move">Max</button></b>
        <span>Take profit</span><b><input class="in num rr" type="number" step="0.1" min="0" aria-label="Take profit"> R</b>
        <div data-k="levRow" style="display:none"><span>Leverage <small class="mute" data-k="levMode"></small></span><b><input class="in num lev" type="number" step="1" min="1" aria-label="Leverage"> x <button type="button" class="btn setlev" title="Set this leverage for the market on Lighter">Set</button></b></div>
        <span>Side</span><b data-k="oSide">–</b><span>Qty</span><b data-k="oQty">–</b><span>Risk</span><b data-k="oRisk">–</b><span>Reward</span><b data-k="oReward">–</b>
        <span>Entry</span><b data-k="oEntry">–</b><span>Stop loss</span><b data-k="oSl">–</b><span>Take profit price</span><b data-k="oTp">–</b>
      </div>
      <div class="open"><button type="button" class="long">Open Long</button><button type="button" class="short">Open Short</button><button type="button" class="rs" title="Lines back to the current price" aria-label="Reset lines">${ICON('undo', 22)}</button></div>
      <button type="button" class="btn flat" hidden></button>
      <div class="warn" data-k="oWarn"></div><div class="omsg" data-k="oMsg"></div>
      <p class="note">Keys on the chart: <b>S</b> stop loss at the cursor · <b>L</b> limit entry at the cursor · <b>M</b> market.</p>
    </div></div></div>`;
  const el = p.el, risk = $('.risk', el), rrIn = $('.rr', el), levIn = $('.lev', el), levBtn = $('.setlev', el);
  // Risk / TP are the same settings the Lighter tab sizes with. Risk in 0.01 % steps, capped only at the risk of the
  // biggest size the tab can open now (tab.state.hud.maxRisk, floored so the cap itself can be opened).
  const maxRisk = () => { const m = tab.state.hud?.maxRisk; return m > 0 && m < Infinity ? Math.max(0.01, Math.floor(m * 100) / 100) : Infinity; };
  risk.oninput = () => {
    let v = Math.round(+risk.value * 100) / 100;
    if (!(v > 0)) return;
    v = Math.min(v, maxRisk());
    if (+risk.value !== v) risk.value = v;
    cfg.risk = v; cfg.riskHold = false; chrome.storage.sync.set({ risk: v, riskHold: false }); paintPanels();
  };
  // Max stays pressed: the size follows the lines at the biggest one that opens, until Max is pressed again or a risk is typed.
  const maxBtn = $('.rmax', el);
  maxBtn.onclick = () => {
    const m = maxRisk();
    if (m === Infinity && !cfg.riskHold) return;
    if (m < Infinity) cfg.risk = m;
    cfg.riskHold = !cfg.riskHold; risk.blur(); // WebKit leaves the focus in the field, which would stop its repaint
    chrome.storage.sync.set({ risk: cfg.risk, riskHold: cfg.riskHold }); paintPanels();
  };
  // Simulated capital (app only, the engine reports `avail`): typing an amount turns it on, Sim turns it off and on again.
  const capIn = $('.cap', el), simBtn = $('.rsim', el);
  const setSim = (on, v) => { cfg.simOn = on; cfg.simCap = v; chrome.storage.sync.set({ simOn: on, simCap: v }); sendTab({ type: 'tick' }); paintPanels(); };
  capIn.oninput = () => { const v = +capIn.value; if (v > 0) setSim(true, v); };
  simBtn.onclick = () => { capIn.blur(); setSim(!cfg.simOn, cfg.simCap > 0 ? cfg.simCap : Math.round(tab.state.avail) || 1000); };
  rrIn.oninput = () => { const v = +rrIn.value; if (v >= 0 && rrIn.value !== '') { cfg.rr = v; chrome.storage.sync.set({ rr: v }); } };
  for (const b of el.querySelectorAll('[data-m]')) b.onclick = () => sendTab({ type: 'mode', mode: b.dataset.m });
  $('.long', el).onclick = () => openSide('LONG'); $('.short', el).onclick = () => openSide('SHORT');
  $('.rs', el).onclick = () => sendTab({ type: 'reset' });
  // Leverage (Mac / phone app only: the engine reports `lever`): one UpdateLeverage on Lighter for the market on screen.
  const setLev = () => { const v = Math.round(+levIn.value); if (v >= 1) { sendTab({ type: 'lev', lev: v }); levIn.blur(); } };
  // Close / cancel (app only): the first press arms it for 3 s, the second sends.
  const flatBtn = $('.flat', el);
  flatBtn.onclick = () => { if (flatBtn.dataset.arm > Date.now()) { delete flatBtn.dataset.arm; sendTab({ type: 'flat' }); } else flatBtn.dataset.arm = Date.now() + 3000; paintPanels(); };
  levBtn.onclick = setLev; levIn.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); setLev(); } };
  el.addEventListener('click', (e) => { const s = e.target.closest('[data-switch]')?.dataset.switch; if (s) switchTab(s); });
  p.paint = () => {
    const set = (k, html) => { const e = $(`[data-k="${k}"]`, el); if (e && e.innerHTML !== html) e.innerHTML = html; };
    const cap = maxRisk();
    if (risk !== document.activeElement) risk.value = cfg.riskHold && cap < Infinity ? cap : Math.min(cfg.risk, cap);
    maxBtn.setAttribute('aria-pressed', !!cfg.riskHold);
    if (rrIn !== document.activeElement) rrIn.value = cfg.rr;
    const s = tab.state, h = s.hud, tw = tradingPane(), want = active?.st.sym;
    let msg = '';
    if (!tport) msg = esc(tab.msg || 'Looking for your Lighter tab…');
    else if (!s.symbol) msg = esc(tab.msg || 'Waiting for the Lighter tab…');
    else if (s.block) msg = `<span class="dn">${esc(s.block)}</span>`;
    else if (want && want !== s.symbol) msg = `Your Lighter tab is on <b>${esc(s.symbol)}</b>.<button type="button" data-switch="${esc(want)}">Trade ${esc(want)} there</button>`;
    else if (!tw) msg = `Open a ${esc(s.symbol)} chart to see the order lines.`;
    set('tabMsg', msg); $('[data-k=tabMsg]', el).hidden = !msg;
    const live = !!tport && !!s.symbol && (!s.block || !!s.lines); // a rule's block keeps the plan on show, only the buttons go off
    $('[data-k=ordBody]', el).hidden = !live;
    set('sub', live ? `${esc(s.symbol)}${h ? ` · ${h.side} ${h.mode}` : ''}` : tport ? 'Lighter tab' : 'no Lighter tab');
    if (!live) return;
    for (const b of el.querySelectorAll('[data-m]')) b.classList.toggle('on', (h?.mode || '').toLowerCase() === b.dataset.m);
    const armed = flatBtn.dataset.arm > Date.now(), what = s.position ? `Close ${s.symbol} ${s.position.side}` : `Cancel ${s.symbol} orders`;
    flatBtn.hidden = !s.lever; flatBtn.textContent = armed ? `${what}: press again` : what; flatBtn.classList.toggle('armed', armed);
    const lv = s.lever;
    $('[data-k=levRow]', el).style.display = lv ? 'contents' : 'none';
    $('[data-k=simRow]', el).style.display = lv ? 'contents' : 'none';
    if (capIn !== document.activeElement) capIn.value = cfg.simOn ? cfg.simCap : s.avail > 0 ? Math.floor(s.avail * 100) / 100 : '';
    simBtn.setAttribute('aria-pressed', !!cfg.simOn);
    if (lv) {
      levIn.max = lv.max; levIn.placeholder = lv.max;
      if (levIn !== document.activeElement) levIn.value = lv.cur ?? lv.max;
      set('levMode', `${lv.mode}${lv.cur == null ? ' · max' : ''}`);
      levBtn.disabled = lv.busy; levBtn.textContent = lv.busy ? '…' : 'Set';
    }
    set('oSide', h ? `<span class="${h.side === 'LONG' ? 'up' : 'dn'}">${h.side}</span> · ${esc(h.margin)}` : '–');
    set('oQty', h ? `${esc(h.qty)}${h.coin ? ` <span class="mute">${esc(h.coin)}</span>` : ''}` : '–');
    set('oRisk', h ? `<span class="dn">−${h.risk}</span> USDT · ${h.riskPct} %` : '–');
    set('oReward', h?.reward ? `<span class="up">+${h.reward}</span> USDT · ${h.rr}R` : '–');
    set('oEntry', h?.entry ?? '–'); set('oSl', h?.sl ?? '–'); set('oTp', h?.tp ?? '–');
    // One button: the side the lines are set for.
    const lb = $('.long', el), sb = $('.short', el), no = !!s.hold || !!s.block || !h?.ready;
    lb.hidden = h?.side === 'SHORT'; sb.hidden = h?.side === 'LONG';
    lb.classList.toggle('off', no || h?.side !== 'LONG'); sb.classList.toggle('off', no || h?.side !== 'SHORT');
    set('oWarn', esc([s.hold, ...(s.warns || [])].filter(Boolean).join('\n')));
    const om = tab.omsg && Date.now() - tab.omsg.at < 10e3 ? tab.omsg : null;
    set('oMsg', om ? `<span class="${om.ok == null ? 'mute' : om.ok ? 'up' : 'dn'}">${esc(om.text)}</span>` : '');
  };
}

// The live book of the active market: 14 best levels a side, a bar = the size summed from the spread outwards.
function bookPanel(p) {
  p.el.innerHTML = head('Order book') + '<div class="pb"><div class="book"></div></div>';
  const box = $('.book', p.el);
  let off = null, sym = null, bk = null, queued = false;
  const paint = () => {
    queued = false;
    const m = markets[sym];
    if (!bk || !m) { box.innerHTML = '<div class="empty">Waiting for the book…</div>'; return; }
    const N = 14, asks = [...bk.asks].sort((a, b) => a[0] - b[0]).slice(0, N), bids = [...bk.bids].sort((a, b) => b[0] - a[0]).slice(0, N);
    const cum = (l) => { let s = 0; return l.map(([price, size]) => [price, size, s += size]); };
    const A = cum(asks), B = cum(bids), max = Math.max(A.at(-1)?.[2] || 0, B.at(-1)?.[2] || 0) || 1;
    const row = (cls) => ([price, size, tot]) => `<div class="r ${cls}"><i style="width:${(tot / max * 100).toFixed(1)}%"></i><span>${f(price, m.dec)}</span><span>${OF.short(size)}</span><span>${OF.short(tot)}</span></div>`;
    const spread = asks[0] && bids[0] ? asks[0][0] - bids[0][0] : null;
    box.innerHTML = `<div class="r hd"><span>Price</span><span>Size</span><span>Total</span></div>${A.reverse().map(row('a')).join('')}`
      + `<div class="mid"><b>${f(m.last, m.dec)}</b><span>Spread ${spread != null ? f(spread, m.dec) : '–'}</span></div>${B.map(row('b')).join('')}`;
  };
  p.follow = () => {
    const s = active?.st.sym;
    if (s === sym) return;
    sym = s; off?.(); off = null; bk = null; paint();
    $('[data-k=sub]', p.el).textContent = s || '';
    marketsReady.then(() => {
      if (sym !== s || off) return;
      if (!markets[s]) { sym = null; return; }
      off = LX.book(markets[s].id, (b) => { bk = b; if (!queued) { queued = true; setTimeout(paint, 250); } });
    });
  };
  p.destroy = () => off?.();
}

function tapePanel(p) {
  p.el.innerHTML = head('Time & sales', `<button type="button" class="agg" aria-pressed="${state.tapeAgg !== false}" title="Smart tape: the fills of one taker order (same instant and side) as one row" aria-label="Group fills into taker orders">Group</button>`
    + '<input class="in num min" type="number" min="0" step="100" placeholder="Min $" title="Hide trades below this USD value" aria-label="Minimum trade in USD">')
    + '<div class="pb"><table class="tape"><tbody></tbody></table><div class="empty">Waiting for trades…</div></div>';
  const body = $('tbody', p.el), empty = $('.empty', p.el), minIn = $('.min', p.el), agg = $('.agg', p.el);
  agg.onclick = () => { state.tapeAgg = state.tapeAgg === false; agg.setAttribute('aria-pressed', state.tapeAgg); save(); paint(); };
  let rows = [], off = null, sym = null, queued = false, seen = new Set();
  minIn.value = state.tapeMin || '';
  minIn.oninput = () => { state.tapeMin = +minIn.value || 0; save(); paint(); };
  const time = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  // Smart tape: consecutive fills of the same instant, side and kind are one taker order, at their average price.
  const group = (list) => {
    const out = [];
    for (const t of list) {
      const o = out.at(-1);
      if (o && o.t === t.t && o.buy === t.buy && o.liq === t.liq) {
        o.price = (o.price * o.size + t.price * t.size) / (o.size + t.size);
        o.size += t.size;
        o.usd += t.usd;
        o.n++;
        o.lo = Math.min(o.lo, t.price);
        o.hi = Math.max(o.hi, t.price);
      }
      else out.push({ ...t, n: 1, lo: t.price, hi: t.price });
    }
    return out;
  };
  // Big = at least $10k or 10x the median of the last 200 trades.
  function paint() {
    queued = false;
    const m = markets[sym], list = (state.tapeAgg === false ? rows : group(rows)).filter((t) => t.usd >= (state.tapeMin || 0)).slice(0, 150);
    const med = rows.slice(0, 200).map((t) => t.usd).sort((a, b) => a - b)[Math.floor(Math.min(rows.length, 200) / 2)] || 0;
    const big = Math.min(10000, Math.max(1000, med * 10));
    empty.hidden = list.length > 0;
    // A big row is tinted in its side's colour, the stronger the bigger (5 times "big" = full).
    const tint = (t) => t.liq || t.usd < big ? '' : ` style="background:rgba(${t.buy ? '34,171,148' : '247,82,95'},${(0.12 + 0.28 * Math.min(1, t.usd / big / 5)).toFixed(2)})"`;
    body.innerHTML = list.map((t) => `<tr class="${t.liq ? 'liq' : t.usd >= big ? 'big' : ''}"${tint(t)}><td>${time(t.t)}</td><td class="${t.buy ? 'up' : 'dn'}">${f(t.price, m?.dec ?? 2)}</td>`
      + `<td>${t.n > 1 ? `<span class="nf" title="${t.n} fills, ${f(t.lo, m?.dec ?? 2)} – ${f(t.hi, m?.dec ?? 2)}">${t.n}×</span> ` : ''}${OF.short(t.size)}</td><td>${t.liq ? '<span class="lq">LIQ</span> ' : ''}${OF.short(t.usd)}</td></tr>`).join('');
  }
  p.follow = () => {
    const s = active?.st.sym;
    if (s === sym) return;
    sym = s; off?.(); off = null; rows = []; seen = new Set(); paint();
    $('[data-k=sub]', p.el).textContent = s || '';
    marketsReady.then(() => { if (sym !== s || off) return; if (!markets[s]) { sym = null; return; } off = LX.trades(markets[s].id, (list) => {
      for (const t of list) if (!seen.has(t.id)) { seen.add(t.id); rows.unshift(t); }
      if (seen.size > 5000) seen = new Set(rows.map((t) => t.id)); // the ids of the rows kept are enough to drop repeats
      rows.sort((a, b) => b.t - a.t); rows.length = Math.min(rows.length, 400);
      if (!queued) { queued = true; requestAnimationFrame(paint); }
    }); });
  };
  p.destroy = () => off?.();
}

// ---------------------------------------------------------------- bottom panel: positions, closed trades and account
const bottom = $('#bottom'), bbody = $('#bbody');
let bBuilt = '', bMax = false; // bMax: the panel over the charts, until it is pressed again or a row opens its chart
$('#bMax').innerHTML = ICON('full');
new ResizeObserver(() => { if (state && bBuilt === 'history') paintBottom(); }).observe(bbody);
function buildBottom() {
  const b = state.bottom;
  bottom.classList.toggle('closed', !b.open); bottom.style.height = b.open ? `${b.h}px` : '';
  $('#bToggle').innerHTML = ICON(b.open ? 'down' : 'up');
  bMax &&= b.open; bottom.classList.toggle('max', bMax); $('#bMax').setAttribute('aria-pressed', bMax);
  for (const t of bottom.querySelectorAll('.tab')) t.classList.toggle('on', b.open && t.dataset.t === b.tab);
  if (bBuilt === b.tab) { pollDone(); return paintBottom(); }
  bBuilt = b.tab;
  STATS.hide();
  if (b.tab === 'history') STATS.mount(bbody);
  else bbody.innerHTML = b.tab === 'positions'
    ? '<table class="tbl"><thead><tr><th>Symbol</th><th>Side</th><th>Size</th><th>Entry</th><th>Mark</th><th>Value</th><th>uPnL</th><th>Liq. price</th><th>Lev.</th></tr></thead><tbody></tbody></table><div class="empty"></div>'
    : `<div class="acc">
      <div><h3>Account</h3><div class="kv"><span>Equity</span><b data-k="equity">–</b><span>Available</span><b data-k="avail">–</b><span>Margin used</span><b data-k="im">–</b></div></div>
      <div><h3>Order size at this risk</h3><div class="kv"><span>Capital</span><b data-k="capRo">–</b><span>Symbol</span><b data-k="sym">–</b><span>Max leverage</span><b data-k="maxLev">–</b><span>Risk per trade</span><b data-k="riskRo">–</b>
        <span>Stop distance</span><b><input class="in num slp" type="number" step="0.05" min="0.01" aria-label="Stop distance"> %</b>
        <span>Size</span><b data-k="size">–</b><span>Value</span><b data-k="value">–</b><span>Margin at max leverage</span><b data-k="margin">–</b></div></div>
      <div><h3>Wallet</h3><input class="in full addr" placeholder="0x… your Lighter (L1) wallet address" spellcheck="false" aria-label="Wallet address">
        <p class="note">Read only: Bracket reads your public Lighter account by address. It never signs or sends anything.</p></div></div>`;
  if (b.tab === 'account') {
    const slp = $('.slp', bbody), addr = $('.addr', bbody);
    slp.value = state.slPct; addr.value = state.addr;
    slp.oninput = () => { if (+slp.value > 0) { state.slPct = +slp.value; save(); paintBottom(); } };
    addr.onchange = () => {
      const a = addr.value.trim();
      if (a && !/^0x[0-9a-fA-F]{40}$/.test(a)) return toast('That isn’t a wallet address (0x + 40 characters)');
      state.addr = a; account = done = null; accErr = ''; doneAt = 0; save(); pollAccount();
    };
  }
  pollDone(); paintBottom();
}
// History tab (stats.js): the account's closed trades, worked out of its fills on Lighter (public), read while the tab is open.
let done = null, doneAt = 0, doneBusy = false, fills, historyError = '';
// Trades the app's own fast stop closed (engine.js): Lighter knows that order only as a plain close.
let fast = [];
chrome.storage.local.get({ bxFast: [] }, (x) => { fast = x.bxFast; });
const closedOf = (list, i, exits) => rrRounds(list, i, exits).closed.map((t) => t.reason || !fast.some((x) => x.sym === t.sym && t.closedAt >= x.at - 2e3 && t.closedAt < x.at + 10e3) ? t : { ...t, reason: 'SL' });
async function pollDone() {
  if (doneBusy || !account || !state.bottom.open || state.bottom.tab !== 'history' || Date.now() - doneAt < 15000) return;
  doneBusy = true; doneAt = Date.now();
  const i = account.index;
  try {
    const x = await LX.fills(i, fills?.i === i ? fills : undefined);
    if (account?.index !== i) return;
    fills = { i, ...x, exits: fills?.i === i ? fills.exits : undefined }; historyError = '';
    done = closedOf(x.list, i, fills.exits);
    paintBottom();
    if (done.length && tab.state.acct === i && globalThis.webkit?.messageHandlers?.trade) {
      const r = await webkit.messageHandlers.trade.postMessage({ op: 'exits' });
      if (account?.index !== i || tab.state.acct !== i) return;
      if (r.ok) {
        fills.exits = { ...fills.exits, ...r.exits };
        done = closedOf(x.list, i, fills.exits);
      } else historyError = 'Exit reasons unavailable';
    }
  } catch (e) {
    if (account?.index === i) historyError = `History update failed · ${e.message || e}`;
  } finally {
    doneBusy = false;
    if (account?.index !== i) doneAt = 0;
    paintBottom();
  }
}
const held = (ms) => {
  const m = Math.round(ms / 60e3);
  return m < 1 ? '<1m' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor(m % 1440 / 60)}h`;
};
function paintBottom() {
  const ps = account?.positions || [], sum = ps.reduce((a, p) => a + p.upnl, 0), eq = account?.equity;
  $('#posN').textContent = ps.length ? ps.length : '';
  const bsum = eq != null ? `Equity <span style="color:var(--fg)">${f(eq, 2)}</span>${ps.length ? ` · uPnL <span class="${sum >= 0 ? 'up' : 'dn'}">${signed(sum, 2)}</span>` : ''} USDT` : '', bs = $('#bsum');
  const warning = accErr || (state.bottom.tab === 'history' && historyError);
  const summary = warning ? `<span class="dn">${esc(warning)} · retrying…</span>` : bsum;
  if (bs.innerHTML !== summary) bs.innerHTML = summary;
  if (!state.bottom.open) return;
  if (bBuilt === 'history') {
    STATS.paint(done, !state.addr ? 'Add your Lighter wallet address in the Account tab to see your trades.'
      : accErr ? `Couldn't read the account: ${accErr}` : historyError || (done ? 'No closed trades on this account yet.' : 'Loading…'), !!fills?.more);
    return;
  }
  if (bBuilt === 'positions') {
    const tb = $('tbody', bbody), empty = $('.empty', bbody);
    empty.hidden = ps.length > 0;
    empty.textContent = !state.addr ? 'Add your Lighter wallet address in the Account tab to see your positions.'
      : accErr ? `Couldn't read the account: ${accErr}` : account ? 'No open positions.' : 'Loading…';
    const html = ps.map((p) => {
      const m = markets[p.sym], d = m?.dec ?? 2, mark = p.size ? p.value / p.size : null;
      return `<tr data-sym="${esc(p.sym)}"><td><b>${esc(p.sym)}</b></td><td class="${p.side === 'LONG' ? 'up' : 'dn'}">${p.side}</td><td>${f(p.size, m?.sizeDec ?? 4)}</td>`
        + `<td>${f(p.entry, d)}</td><td>${f(mark, d)}</td><td>${f(p.value, 2)}</td><td class="${p.upnl >= 0 ? 'up' : 'dn'}">${signed(p.upnl, 2)}</td>`
        + `<td>${p.liq ? f(p.liq, d) : '–'}</td><td>${p.lev ? `${p.lev}x` : '–'}</td></tr>`;
    }).join('');
    if (tb.innerHTML !== html) tb.innerHTML = html;
    return;
  }
  const set = (k, html) => { const e = $(`[data-k="${k}"]`, bbody); if (e && e.innerHTML !== html) e.innerHTML = html; };
  const m = active?.market(), last = active?.last();
  set('equity', eq != null ? `${f(eq, 2)} USDT` : state.addr ? (accErr ? esc(accErr) : 'loading…') : 'no wallet');
  set('avail', account ? `${f(account.avail, 2)} USDT` : '–'); set('im', account ? `${f(account.im, 2)} USDT` : '–');
  set('sym', m ? `${esc(m.symbol)} · ${last ? f(last, m.dec) : '–'}` : '–'); set('maxLev', m ? `${m.maxLev}x` : '–'); set('riskRo', cfg.riskHold ? 'Max' : `${cfg.risk} %`);
  // Size from equity, risk and the stop distance (Lighter's fees for this market included), like the order card does.
  const cap = cfg.simOn && cfg.simCap > 0 ? cfg.simCap : eq;
  set('capRo', cap > 0 ? `${f(cap, 2)} USDT${cap === eq ? '' : ' (simulated)'}` : '–');
  const r = cap > 0 && last > 0 && m ? rrSize({ balance: cap, ...(cfg.riskHold ? { riskPct: Infinity, cs: 10 ** -m.sizeDec, maxVol: Math.floor(cap * m.maxLev / last * 10 ** m.sizeDec) } : { riskPct: cfg.risk }), entry: last, sl: last * (1 - state.slPct / 100), fOpen: m.fT, fClose: m.fT, lev: m.maxLev }) : null;
  set('size', r ? `${f(r.qty, m.sizeDec)} ${esc(m.symbol)}` : '–'); set('value', r ? `≈ ${f(r.notional, 0)} USDT` : '–'); set('margin', r ? `${f(r.notional / m.maxLev, 2)} USDT` : '–');
}
bottom.querySelector('.bh').onclick = (e) => {
  const t = e.target.closest('.tab')?.dataset.t, b = state.bottom;
  if (t) { if (b.open && b.tab === t) b.open = false; else { b.open = true; b.tab = t; } }
  else if (e.target.closest('#bToggle')) b.open = !b.open;
  else if (e.target.closest('#bMax')) { bMax = !bMax; b.open = true; }
  else return;
  save(); buildBottom();
};
bbody.onclick = (e) => { const s = e.target.closest('tr')?.dataset.sym; if (s) { active?.setSym(s); if (bMax) { bMax = false; buildBottom(); } } }; // a position or a closed trade opens its chart
bottom.querySelector('.rsz').addEventListener('pointerdown', (e) => {
  e.preventDefault(); const el = e.currentTarget; el.setPointerCapture(e.pointerId);
  const y0 = e.clientY, h0 = state.bottom.h;
  const move = (ev) => { state.bottom.h = Math.min(innerHeight * 0.6, Math.max(100, h0 + y0 - ev.clientY)); bottom.style.height = `${state.bottom.h}px`; };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', () => { el.removeEventListener('pointermove', move); save(); }, { once: true });
});
// The account as Lighter pushes it; the 3 s read below stays as the fallback for a dropped socket.
let accOff = null, accOf = null, accPush = 0, moneyAt = 0, accDraw = 0;
const drawAccount = () => { accDraw ||= setTimeout(() => { accDraw = 0; for (const p of panes) p.positions(); paintBottom(); }, 16); }; // once a frame at most
function followAccount() {
  const i = account?.index ?? null;
  if (i === accOf) return;
  accOff?.(); accOf = i;
  accOff = i == null ? null : LX.follow(i, ({ positions, ...money }) => {
    if (account?.index !== i) return;
    if (positions) {
      accPush = Date.now();
      setPositions([...account.positions.filter((p) => !positions.some((n) => n.id === p.id)), ...positions.filter((p) => p.size)]);
    } else moneyAt = Date.now();
    for (const k in money) if (money[k] !== undefined) account[k] = money[k];
    drawAccount();
  });
}
// A new mark price: PnL and equity move with it at once, between Lighter's own account messages.
function markPositions(sym) {
  const p = account?.positions.find((x) => x.sym === sym), mark = markets[sym]?.mark;
  if (!p || !(mark > 0)) return;
  const upnl = (mark - p.entry) * p.size * (p.side === 'LONG' ? 1 : -1);
  account.equity += upnl - p.upnl; p.upnl = upnl; p.value = mark * p.size;
  drawAccount();
}
function setPositions(next) {
  const id = (p) => `${p.id}:${p.side}`, was = account.positions, gone = was.filter((p) => !next.some((n) => id(n) === id(p))), since = account.at;
  for (const p of next) { // a live mark is newer than the PnL in the message; a dead feed's isn't
    const m = markets[p.sym];
    if (m?.mark > 0 && LX.fresh(m.at)) { p.upnl = (m.mark - p.entry) * p.size * (p.side === 'LONG' ? 1 : -1); p.value = m.mark * p.size; }
  }
  account.positions = next; account.at = Date.now();
  if (!gone.length && next.length === was.length) return;
  doneAt = 0; LX.forget(); sendTab({ type: 'account' }); syncStats(); pollDone();
  for (const p of gone) tellClosed(p, account.index, since);
}
// Why a position is gone: its closing fill, matched to the order that made it (the app's key reads that; without it, no reason).
const toldClosed = new Set();
async function tellClosed(p, i, since) {
  let t, why;
  for (const wait of [0, 700, 1500, 3000]) { // Lighter lists the fill and the finished order a moment later
    await new Promise((r) => setTimeout(r, wait));
    try {
      const x = await LX.fills(i, fills?.i === i ? fills : undefined), find = (exits) => closedOf(x.list, i, exits).find((c) => c.sym === p.sym && c.side === p.side && c.closedAt > since - 60e3);
      t = find();
      if (!t) continue;
      if (tab.state.acct !== i || !globalThis.webkit?.messageHandlers?.trade) break;
      const r = await webkit.messageHandlers.trade.postMessage({ op: 'exits' });
      why = r.ok ? find(r.exits).reason : undefined;
      if (why) break;
    } catch {} // tried again
  }
  const key = `${p.sym}:${t?.closedAt ?? since}`;
  if (toldClosed.has(key)) return;
  toldClosed.add(key);
  const what = why === 'SL' ? 'stop loss hit' : why === 'TP' ? 'take profit hit' : 'position closed';
  toast(`${p.sym} ${p.side}: ${what}${t ? ` at ${f(t.exit, markets[p.sym]?.dec ?? 2)} · ${signed(t.pnl, 2)} USDT` : ''}`, (t ? t.pnl : p.upnl) >= 0 ? 'up' : 'dn');
}
// Every 3 s while a wallet is set.
let accT, accBusy = false;
async function pollAccount() {
  if (accBusy) return; // one read at a time, else two 3 s chains would run
  accBusy = true; clearTimeout(accT);
  if (state.addr) {
    // The API key's own account where the app knows it (Mac / phone), so the engine's read of it is shared.
    const id = tab.state.acct ?? state.addr, t0 = Date.now();
    try {
      const next = await LX.account(id);
      if (id === (tab.state.acct ?? state.addr)) {
        if (!next || next.index !== account?.index) {
          if (next?.index !== account?.index) { done = fills = null; historyError = ''; doneAt = 0; }
          account = next && { ...next, at: t0 };
        } else if (accPush < t0 - 2500) { // else a push is newer than this answer (LX.raw may be 2.5 s old)
          const { positions, ...rest } = next;
          if (Date.now() - moneyAt < 10e3) { delete rest.equity; delete rest.avail; } // pushed: newer than this read
          Object.assign(account, rest); setPositions(positions);
        }
        accErr = account ? '' : 'no Lighter account for this address';
      }
    } catch (e) { accErr = e.message || String(e); }
    accT = setTimeout(pollAccount, 3000);
  } else account = null;
  accBusy = false; followAccount();
  for (const p of panes) p.positions();
  pollDone(); paintBottom();
}

// ---------------------------------------------------------------- Lighter tab: orders go through Lighter's own page
// The most recently used app.lighter.xyz/trade tab (with Bracket loaded) is connected like the classic chart: it sizes the
// order, fills Lighter's form and presses its button; this page only sends what you do and shows its state.
// Every pane whose market has a plan carries its ENTRY / SL / TP lines: a real Lighter tab has one market, the Mac / phone
// app one plan per market on screen (state.others). Orders always go to the tab's symbol, which follows the active chart.
const tab = { state: {}, aliveAt: 0, msg: '' };
let tport = null, tconnecting = false;
const sendTab = (m) => { try { tport?.postMessage(m); } catch {} };
async function connectTab() {
  if (tport || tconnecting || !chrome.tabs?.query) return;
  tconnecting = true;
  try {
    const list = await chrome.tabs.query({ url: 'https://app.lighter.xyz/trade/*' });
    const t = list.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
    tab.msg = !t ? 'Open app.lighter.xyz/trade in a tab (logged in) to place orders. It can stay in the background.'
      : t.discarded ? 'The browser put the Lighter tab to sleep: open it once.' : '';
    if (!t || t.discarded) return paintTrade();
    const p = tport = chrome.tabs.connect(t.id, { name: 'chart', frameId: 0 });
    p.onMessage.addListener((m) => {
      if (m.rr === 'state') {
        tab.state = m; tab.aliveAt = Date.now(); paintTrade();
        if (tab.want && !followT) follow();
        if (m.wallet && !state.addr) { // the wallet logged in there, unless you typed one
          state.addr = m.wallet; save(); pollAccount();
          const a = $('#bbody .addr'); if (a) a.value = m.wallet;
        }
      }
      else if (m.rr === 'event') onTabEvent(m);
    });
    p.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (tport !== p) return;
      tport = null; tab.state = {}; tab.msg = 'Lighter tab reloading, reconnecting…'; paintTrade();
    });
    sendTab({ type: 'hello' });
  } catch { tport = null; } finally { tconnecting = false; }
}
setInterval(connectTab, 2000);
setInterval(() => sendTab({ type: 'tick' }), 500); // heartbeat: keeps the background tab's guard running
function onTabEvent(m) {
  if (m.kind === 'alive') { tab.aliveAt = Date.now(); return; }
  if (m.kind === 'open' || m.kind === 'lev' || m.kind === 'flat') {
    tab.omsg = { text: m.msg, ok: m.ok, at: Date.now() }; paintPanels();
    // Lighter took it: read the account now (past the 2.5 s cache) instead of at the next 3 s poll, again while it indexes
    if (m.ok) for (const d of [0, 400, 1200]) setTimeout(() => { LX.forget(); pollAccount(); }, d);
    return;
  }
  if (m.kind === 'fast') { fast = [...fast, { sym: m.sym, at: m.at }].slice(-200); chrome.storage.local.set({ bxFast: fast }); return; }
  if (m.kind === 'note') return toast(m.text, 'up');
  if (m.kind === 'toast') return toast(`Lighter: ${m.text}`);
  if (m.kind === 'modal') modal(m);
}
// Lighter's confirmation dialog, answered here with its own buttons.
function modal(m) {
  let d = $('#tmodal');
  if (!m.text) return void d?.remove();
  if (!d) {
    d = document.createElement('dialog');
    d.id = 'tmodal';
    d.innerHTML = '<header><h2>Lighter asks</h2></header><div class="body"><pre></pre><div class="btns"></div></div>';
    document.body.append(d);
    d.showModal();
  }
  $('pre', d).textContent = m.text;
  const html = m.buttons.map((b, i) => `<button type="button" class="btn" data-i="${i}">${esc(b)}</button>`).join('');
  if ($('.btns', d).innerHTML !== html) $('.btns', d).innerHTML = html;
  $('.btns', d).onclick = (e) => { const i = e.target.dataset.i; if (i == null) return; sendTab({ type: 'modal', i: +i }); d.remove(); };
}
// Which pane trades: the active one if it shows the tab's symbol, else the first that does.
function tradingPane() {
  const sym = tab.state.symbol;
  if (!tport || !sym) return null;
  return active?.st.sym === sym ? active : panes.find((p) => p.st.sym === sym) || null;
}
function paintTrade() {
  for (const p of panes) p.trade();
  paintPanels();
  paintConn();
}
// Status bar: markets loaded, live data flowing (a frozen chart says so), where orders go.
function paintConn() {
  const s = tab.state, live = LX.live();
  $('#conn').className = marketsOk && live ? 'on' : 'off';
  $('#conn span').textContent = !marketsOk ? 'Lighter unreachable' : `Lighter · ${live ? `${Object.keys(markets).length} markets` : 'live data not connected'} · ${tport && s.symbol ? `orders on ${s.symbol}` : 'no Lighter tab for orders'}`;
}
setInterval(paintConn, 2000);
// The Lighter tab follows the chart: another market (or another chart) picked here opens that market there, so the
// ENTRY / SL / TP lines are on the chart you're looking at. Asked once per pick, a moment later (quick picks count as
// one); if the tab can't open it, the Trade panel keeps its button. A market picked in the Lighter tab itself is left alone.
let followT;
function followTab() { tab.want = active?.st.sym; clearTimeout(followT); followT = setTimeout(follow, tab.state.others ? 0 : 400); } // no page to load in the Mac / phone app: at once
function follow() {
  const want = tab.want, s = tab.state;
  followT = 0;
  if (!want || !tport || !s.symbol) return; // no tab yet, or it's still opening the last pick: its next state asks again
  tab.want = null;
  if (want !== s.symbol && want === active?.st.sym) switchTab(want);
}
function switchTab(sym) { sendTab({ type: 'symbol', base: sym }); tab.state = {}; tab.msg = `Lighter tab opening ${sym}…`; paintTrade(); }
function openSide(side) {
  const s = tab.state;
  if (!tport || !tradingPane()) return;
  if (s.sim) return toast(s.hold);
  if (s.block) return toast(s.block);
  tab.omsg = { text: `Sending ${side === 'LONG' ? 'Long' : 'Short'} to Lighter…`, ok: null, at: Date.now() };
  sendTab({ type: 'open', side }); paintPanels();
}

// ---------------------------------------------------------------- keys
// TradingView's keys: a letter typed over the chart opens the symbol search with it, a number the interval box; / the indicators,
// ? this list. Bracket's own: on the trading chart, at the price under the cursor, S = stop loss there, L (or E) = Limit with
// ENTRY there, M = Market (those four letters don't open the search while the keys are on in Settings).
const KEYS = [['Drawing', [['⌥T', 'Trend line'], ['⌥H', 'Horizontal line'], ['⌥J', 'Horizontal ray'], ['⌥V', 'Vertical line'], ['⌥F', 'Fib retracement'], ['⌥⇧R', 'Rectangle'],
  ['Esc', 'Cross, stop drawing'], ['Del', 'Remove the selected drawing'], ['⌘Z / ⇧⌘Z', 'Undo / redo']]],
  ['Chart', [['A…Z', 'Symbol search with that letter'], ['⌘K', 'Symbol search'], ['1…9', 'Change interval (5, 1h, 4h, D…)'], ['/', 'Indicators'], ['⌥R', 'Reset the chart (auto scale)'],
    ['⌥L', 'Log scale'], ['⌥W', 'Add to / remove from the watchlist'], ['⌥S', 'Save a picture of the chart'], ['?', 'This list']]],
  ['Trading (Bracket)', [['S', 'Stop loss at the cursor'], ['L or E', 'Limit, ENTRY at the cursor'], ['M', 'Market']]]];
function keysDialog() {
  const dlg = document.createElement('dialog');
  dlg.className = 'keys'; dlg.setAttribute('aria-label', 'Keyboard shortcuts');
  dlg.innerHTML = `<header><h2>Keyboard shortcuts</h2><button type="button" data-close aria-label="Close">${ICON('x', 22)}</button></header><div class="kbody">`
    + KEYS.map(([h, list]) => `<h3>${h}</h3>` + list.map(([k, t]) => `<div class="krow"><span>${t}</span><kbd>${k}</kbd></div>`).join('')).join('') + '</div>';
  dlg.onclick = (e) => { if (e.target.closest('[data-close]') || e.target === dlg) dlg.close(); };
  dlg.onclose = () => dlg.remove();
  document.body.append(dlg); dlg.showModal();
}
// The interval box TradingView shows when a number is typed: 5 → 5m, 1h / 60, 4h, 12h, D. Enter changes, Esc drops it.
function intervalBox(first) {
  document.querySelector('.ivbox')?.remove();
  const box = document.createElement('div'), r = (active?.el || grid).getBoundingClientRect();
  box.className = 'ivbox'; box.innerHTML = `<label>Change interval<input value="${esc(first)}" aria-label="Interval" spellcheck="false" autocomplete="off"></label><small></small>`;
  document.body.append(box); box.style.left = `${r.left + r.width / 2 - 110}px`; box.style.top = `${r.top + r.height / 2 - 40}px`;
  const inp = $('input', box), hint = $('small', box);
  const parse = (v) => {
    v = v.trim().toLowerCase();
    if (/^(1?d|day)$/.test(v)) return '1D';
    const m = v.match(/^(\d+)\s*(m|h)?$/); if (!m) return null;
    const min = +m[1] * (m[2] === 'h' ? 60 : 1);
    return TFS.find(([x]) => x === String(min))?.[0] || null;
  };
  const show = () => { const r2 = parse(inp.value); hint.textContent = r2 ? TFNAME[r2] : `Lighter has 1, 5, 15, 30 min, 1, 4, 12 h and 1 day`; };
  inp.oninput = show; show();
  inp.onkeydown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); box.remove(); }
    if (e.key === 'Enter') { e.preventDefault(); const r2 = parse(inp.value); if (r2) { active.setRes(r2); box.remove(); } }
  };
  inp.onblur = () => setTimeout(() => box.remove(), 100);
  inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length);
}
addEventListener('keydown', (e) => {
  if (e.target.closest('input,select,textarea') || document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape') { document.querySelector('.menu')?.remove(); return DR.cancel(); }
  if (e.key === 'Delete' || e.key === 'Backspace') { if (DR.selected()) { e.preventDefault(); DR.removeSel(); } return; }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); return e.shiftKey ? DR.redo() : DR.undo(); }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); return openSymbols((s) => active.setSym(s)); }
  if (e.altKey && !e.metaKey && !e.ctrlKey) {
    const t = e.shiftKey ? { KeyR: 'rect' }[e.code] : { KeyT: 'trend', KeyH: 'hline', KeyJ: 'hray', KeyV: 'vline', KeyF: 'fib' }[e.code];
    if (t) { e.preventDefault(); return pickTool(t); }
    const a = { KeyR: () => active.autoScale(), KeyL: () => { active.setLog(!active.st.log); refreshTop(); }, KeyW: () => toggleWatch(active.st.sym), KeyS: () => $('#shotBtn').click() }[e.code];
    if (a && !e.shiftKey) { e.preventDefault(); a(); }
    return;
  }
  if (e.ctrlKey || e.metaKey || e.repeat) return;
  if (e.key === '/') { e.preventDefault(); return $('#indBtn').click(); }
  if (e.key === '?') { e.preventDefault(); return keysDialog(); }
  if (/^[1-9]$/.test(e.key)) { e.preventDefault(); return intervalBox(e.key); }
  const k = { s: 'sl', l: 'entry', e: 'entry', m: 'market' }[e.key.toLowerCase()];
  if (/^[a-z]$/i.test(e.key) && !(k && cfg.hotkeys)) { e.preventDefault(); return openSymbols((s) => active.setSym(s), 'Symbol search', e.key.toUpperCase()); }
  if (!k || !cfg.hotkeys) return;
  const over = panes.find((p) => p.trading && p.el.matches(':hover')), tw = over || tradingPane(), s = tab.state; // the chart under the cursor
  if (s.block && !s.lines) return toast(s.block);
  if (!tw) return toast(s.symbol ? `Your Lighter tab is on ${s.symbol}, not on ${active?.st.sym}` : tab.msg || 'No Lighter tab connected yet');
  e.preventDefault();
  if (k === 'market') return sendTab({ type: 'mode', mode: 'market' });
  const p = tw.cross, dec = tw.dec();
  if (!(p > 0)) return toast(`Point at a price in the ${tw.st.sym} chart, then press ${e.key.toUpperCase()}`);
  if (k === 'entry') sendTab({ type: 'mode', mode: 'limit' }); // L: Limit, ENTRY at the cursor
  tw.move(k, +p.toFixed(dec)); setActive(tw); // the Trade panel shows the chart just planned
});

// ---------------------------------------------------------------- start
let marketsOk = false, statsDirty = false;
function loadMarkets() {
  const fresh = LX.markets().then((m) => {
    // In place: the charts hold on to their market's object.
    for (const k in markets) if (!m[k]) delete markets[k];
    for (const k in m) markets[k] = Object.assign(markets[k] || {}, m[k]);
    marketsOk = true;
    // Kept for the next start without its prices: an old price must never look like the current one.
    chrome.storage.local.set({ bxMarkets: Object.fromEntries(Object.entries(m).map(([k, { id, symbol, dec, sizeDec, maxLev, minBase, minQuote, fM, fT }]) => [k, { id, symbol, dec, sizeDec, maxLev, minBase, minQuote, fM, fT }])) });
    if (state && !state.watch) { state.watch = Object.values(m).sort((a, b) => (b.vol24 || 0) - (a.vol24 || 0)).slice(0, 14).map((x) => x.symbol); save(); }
    paintTrade(); syncStats(); if (active) followActive();
  }).catch((e) => { marketsOk = false; paintTrade(); toast(`Lighter: ${e.message || e}`); setTimeout(loadMarkets, 5000); });
  marketsReady = Object.keys(markets).length ? Promise.resolve() : fresh; // the list of the last start draws the charts at once
  return fresh;
}
// Live last price, 24 h change, funding…; panels repaint once a second. One channel per market on screen: watchlist, charts, the Trade panel's market and open positions (break-even needs their price).
const statOffs = new Map();
function syncStats() {
  const want = new Set([...(state?.watch || []), ...panes.map((p) => p.st.sym), tab.state.symbol, ...(tab.state.openSyms || []), ...(account?.positions || []).map((p) => p.sym)].filter((x) => markets[x]));
  for (const [x, off] of statOffs) if (!want.has(x)) { off(); statOffs.delete(x); }
  for (const x of want) if (!statOffs.has(x)) statOffs.set(x, LX.stats(markets[x].id, (upd) => { for (const [k, v] of Object.entries(upd)) Object.assign(markets[k], v); statsDirty = true; markPositions(x); }));
}
setInterval(syncStats, 2000);
setInterval(() => { if (statsDirty) { statsDirty = false; sidePanels.get('watch')?.paint(); if ($('#symDlg').open && document.activeElement !== $('#symQ')) paintSymbols(); } }, 1000);
let titleAt = 0;
function onActivePrice() { // the active chart ticked
  const now = Date.now();
  if (now - titleAt < 1000) return;
  titleAt = now;
  const m = active.market(), last = active.last();
  if (m && last) document.title = `${m.symbol} ${f(last, m.dec)} ${m.chg >= 0 ? '▲' : '▼'} ${signed(m.chg, 2)}% · Bracket`;
  if (bBuilt === 'account') paintBottom();
}
(function loop() { // every frame: drawings and layers repaint only when their view or data changed
  for (const p of panes) try { p.layer.paint(); p.draw(); } catch (e) { console.error(e); }
  requestAnimationFrame(loop);
})();

function build() {
  for (const st of state.panes.slice(0, LAYOUTS[state.layout] || 1)) panes.push(makePane(st, grid));
  state.panes = panes.map((p) => p.st);
  Object.assign(DR.S, state.draw || {});
  placePanes(); setActive(panes.find((p) => p.st.id === state.active) || panes[0]);
  bBuilt = ''; buildBottom(); renderSide(); refreshRail();
}
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'sync') return;
  chrome.storage.sync.get(RR_DEF, (c) => { cfg = { ...RR_DEF, ...c }; for (const p of panes) p.colors(); paintPanels(); });
});
chrome.storage.sync.get(RR_DEF, (c) => {
  cfg = { ...RR_DEF, ...c };
  chrome.storage.local.get({ bxTerminal: null, bxMarkets: null }, async ({ bxTerminal, bxMarkets }) => {
    state = bxTerminal?.v >= 2 && bxTerminal.panes?.length ? bxTerminal : DEFAULT();
    Object.assign(markets, bxMarkets);
    for (const p of state.panes) p.inds = p.inds.filter((x) => IND.DEFS[x.type]); // layers that were removed
    if (state.v < 5) { // the order-flow tools of 2026-12-28, put once on the chart in use
      const p = state.panes.find((x) => x.id === state.active) || state.panes[0];
      for (const type of ['vp', 'imbl', 'absorb', 'book']) if (!p.inds.some((x) => x.type === type)) p.inds.push(newInd(type));
      state.v = 5; save();
    }
    loadMarkets();
    await DR.load();
    build(); pollAccount(); connectTab();
  });
});
