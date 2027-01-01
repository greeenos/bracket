// One chart pane of the Bracket terminal (app.html): candles from Lighter (history by REST, live from the trade stream),
// the chart type, indicators (indicators.js), order-flow layers (orderflow.js, with history from the collector on the
// server), drawings (drawings.js), the legend, and the ENTRY / SL / TP / break-even lines of the order placed through the Lighter tab.
// Uses the terminal's shared state and helpers from app.js (cfg, markets, account, tab, sendTab, save, f, signed, esc, …).
const UP = '#089981', DOWN = '#f23645', BLUE = '#2962ff';
const PALETTE = ['#2962ff', '#ff9800', '#e91e63', '#00bcd4', '#9c27b0', '#ffeb3b'];
const SUB_H = 0.3; // a new oscillator pane's height against the price pane's 1 (LW stretch factor)
const FONT = '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif';

function makePane(st, host) {
  st.type ||= 'candles'; st.inds ||= [];
  const el = document.createElement('div');
  el.className = 'pane'; el.dataset.id = st.id;
  el.innerHTML = '<div class="cv"><canvas class="under"></canvas><div class="lw"></div><canvas class="over"></canvas><svg class="dr" aria-hidden="true"></svg></div>'
    + '<div class="lg"></div><div class="dbar" hidden></div><div class="pmsg" role="status"></div>';
  host.append(el);
  const cv = $('.cv', el), under = $('.under', el), over = $('.over', el), lwEl = $('.lw', el), lg = $('.lg', el), msg = $('.pmsg', el);
  const ch = LW.createChart(lwEl, {
    autoSize: true,
    layout: { background: { type: 'solid', color: 'transparent' }, textColor: '#b2b5be', fontFamily: FONT, fontSize: 12, attributionLogo: false, panes: { separatorColor: '#2a2e39', separatorHoverColor: 'rgba(41,98,255,.35)' } },
    grid: { vertLines: { visible: false }, horzLines: { visible: false } },
    crosshair: { mode: LW.CrosshairMode.Normal, vertLine: { color: '#9598a1', labelBackgroundColor: '#363a45' }, horzLine: { color: '#9598a1', labelBackgroundColor: '#363a45' } },
    rightPriceScale: { borderVisible: false },
    // each oscillator sits in its own pane under the price, split by a line that drags (TradingView's layout)
    localization: { timeFormatter: (t) => new Date(t * 1000).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }) },
    timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 8,
      tickMarkFormatter: (t, type) => new Date(t * 1000).toLocaleString([], [{ year: 'numeric' }, { month: 'short' }, { day: 'numeric' }, { hour: '2-digit', minute: '2-digit' }, { hour: '2-digit', minute: '2-digit' }][type]) },
  });
  const add = (kind, o, pane = 0) => ch.addSeries(LW[kind + 'Series'], o, pane);
  const w = { st, el, chart: ch, svg: $('.dr', el), cross: null, trading: false };
  const flow = new OF.Flow(), indS = new Map(), lines = {}, posLines = [];
  let main = null, bars = [], ha = [], m = null, offs = [], gen = 0, dirty = false, nBars = 0, hover = null, posKey = '';
  let dv = null; // the live depth heatmap, while that is the chart type (depth.js)
  const depthSync = () => { dv?.destroy(); dv = null; el.classList.toggle('depthOn', st.type === 'depth'); if (st.type === 'depth' && m) dv = DEPTH.view(cv, { id: m.id, dec: m.dec, sym: st.sym }, st, save, FONT); };

  // ---------------------------------------------------------------- the price series, by chart type
  const point = (i) => {
    const b = st.type === 'heikin' ? ha[i] : bars[i];
    return st.type === 'line' || st.type === 'area' ? { time: b[0], value: b[4] } : { time: b[0], open: b[1], high: b[2], low: b[3], close: b[4] };
  };
  function setMain() { if (st.type === 'heikin') ha = IND.heikin(bars); main.setData(bars.map((_, i) => point(i))); }
  function tickMain() { // the candle forming now
    const i = bars.length - 1;
    if (st.type === 'heikin') {
      const [t, o, h, l, c] = bars[i], hc = (o + h + l + c) / 4, ho = i ? (ha[i - 1][1] + ha[i - 1][4]) / 2 : (o + c) / 2;
      ha[i] = [t, ho, Math.max(h, ho, hc), Math.min(l, ho, hc), hc];
    }
    main.update(point(i));
  }
  // The series title sits beside the last price and follows the axis label when other levels crowd it.
  w.countdown = (now = Math.floor(Date.now() / 1000)) => {
    const sec = LX.RES[st.res][1], left = sec - now % sec, pad = (n) => String(n).padStart(2, '0');
    const time = (left >= 3600 ? pad(Math.floor(left / 3600)) + ':' : '') + pad(Math.floor(left / 60) % 60) + ':' + pad(left % 60);
    main.applyOptions({ title: state.countdown && st.type !== 'depth' ? time : '' });
  };
  // bare: the footprint draws its own candles, as wide as its cells; the chart's are there but transparent.
  let bare = false;
  const candleColors = () => {
    const c = cfg, t = st.type, none = 'rgba(0,0,0,0)';
    return bare ? { upColor: none, downColor: none, borderUpColor: none, borderDownColor: none, wickUpColor: none, wickDownColor: none }
      : t === 'footprint' ? { upColor: none, downColor: none, borderUpColor: hexA(c.chartBorderUp, 0.4), borderDownColor: hexA(c.chartBorderDown, 0.4), // an outline: the numbers are the candle
        wickUpColor: hexA(c.chartWickUp, 0.4), wickDownColor: hexA(c.chartWickDown, 0.4) }
      : { upColor: t === 'hollow' ? none : c.chartUp, downColor: t === 'hollow' ? c.chartBorderDown : c.chartDown, borderUpColor: c.chartBorderUp, borderDownColor: c.chartBorderDown, wickUpColor: c.chartWickUp, wickDownColor: c.chartWickDown };
  };
  function buildMain() {
    const old = main; // removed once the new one is in: an emptied price pane would be dropped and the next pane take its place
    for (const k in lines) delete lines[k];
    posLines.length = 0; posKey = '';
    const c = cfg, t = st.type;
    main = t === 'line' ? add('Line', { color: BLUE, lineWidth: 2 })
      : t === 'area' ? add('Area', { lineColor: BLUE, lineWidth: 2, topColor: 'rgba(41,98,255,.28)', bottomColor: 'rgba(41,98,255,0)' })
      : t === 'bars' ? add('Bar', { upColor: c.chartBorderUp, downColor: c.chartBorderDown })
      : add('Candlestick', candleColors());
    if (old) ch.removeSeries(old); // its price lines go with it
    if (m) main.applyOptions({ priceFormat: { type: 'price', precision: m.dec, minMove: 10 ** -m.dec } });
    if (state.countdown) w.countdown();
    if (bars.length) setMain();
    w.trade(); w.positions();
  }

  // ---------------------------------------------------------------- indicators
  const defOf = (ind) => IND.DEFS[ind.type];
  const off = (ind) => ind.hidden || !!ind.vis?.includes(st.res); // hidden, or not shown on this timeframe (Visibility)
  const styleOf = w.styleOf = (ind) => IND.style(ind);
  function dropInd(id) { const s = indS.get(id); if (!s) return; for (const x of s.series) ch.removeSeries(x); indS.delete(id); } // an oscillator's pane goes with its last series
  // Oscillators each get a pane of their own below the price, in the order they were added (TradingView's layout).
  function buildInd(ind) {
    const d = defOf(ind), S = styleOf(ind), sub = d.where === 'sub';
    const height = sub && indS.get(ind.id)?.series[0]?.getPane().getStretchFactor(); // a rebuilt oscillator keeps the height it was dragged to
    dropInd(ind.id);
    const pane = sub ? ch.panes().length : 0; // a new pane at the bottom, moved to its place once it has its series
    const quiet = { lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, visible: !off(ind) };
    const line = (k, extra) => add('Line', { color: S[k].color, lineWidth: S[k].width, lineStyle: S[k].style, ...quiet, visible: !off(ind) && !S[k].hidden, ...extra }, pane);
    const s = { series: [], data: [] };
    if (d.where === 'vol') s.series = [add('Histogram', { priceScaleId: 'vol', priceFormat: { type: 'volume' }, ...quiet })];
    else if (d.where === 'main' || sub) { // one line series per line plot
      const base = {};
      if (ind.type === 'rsi') base.autoscaleInfoProvider = () => ({ priceRange: { minValue: 0, maxValue: 100 } });
      const p = IND.inputs(ind);
      s.series = ind.type === 'cvd' && p.style === 'candles'
        ? [add('Candlestick', { ...quiet, upColor: S.up.color, downColor: S.down.color, borderUpColor: S.up.color, borderDownColor: S.down.color, wickVisible: false }, pane)]
        : d.plots.filter((pl) => !pl.fill).map((pl) => line(pl.k, base));
      if (['macd', 'liqh'].includes(ind.type)) s.series.push(add('Histogram', quiet, pane));
      if (ind.type === 'liqh') s.series.push(add('Histogram', quiet, pane)); // shorts up, longs down
      if (ind.type === 'rsi') for (const v of [70, 30]) s.series[0].createPriceLine({ price: v, color: 'rgba(149,152,161,.5)', lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: '' });
    }
    if (sub && s.series.length) {
      const pn = s.series[0].getPane(), to = 1 + st.inds.filter((x) => defOf(x).where === 'sub' && x.id !== ind.id && st.inds.indexOf(x) < st.inds.indexOf(ind)).length;
      pn.setStretchFactor(height || SUB_H);
      if (pn.paneIndex() !== to) pn.moveTo(to);
    }
    indS.set(ind.id, s);
  }
  function calcInds(full = true) {
    const T = bars.map((b) => b[0]), tick = !full && nBars === bars.length; // only the forming candle changed: update its point, not the whole series
    const pts = (arr, col) => { const out = []; for (let i = 0; i < arr.length; i++) if (arr[i] != null) out.push(col ? { time: T[i], value: arr[i], color: col(arr[i], i) } : { time: T[i], value: arr[i] }); return out; };
    for (const ind of st.inds) {
      const s = indS.get(ind.id), d = defOf(ind), S = styleOf(ind);
      if (!s || d.where === 'flow') continue;
      if (d.where === 'vol') { const vp = ([time, o, , , c, v]) => ({ time, value: v, color: c >= o ? S.up.color : S.down.color }); if (tick && bars.length) s.series[0].update(vp(bars.at(-1))); else s.series[0].setData(bars.map(vp)); }
      else {
        if (ind.type === 'cvd' && IND.inputs(ind).style === 'candles') { // candles: four arrays in, the close is what the legend shows
          const [o, h, l, c] = flow.cvd(bars, IND.inputs(ind).reset), out = [];
          for (let i = 0; i < bars.length; i++) if (c[i] != null) out.push({ time: T[i], open: o[i], high: h[i], low: l[i], close: c[i] });
          s.data = [c]; s.series[0].setData(out); continue;
        }
        s.data = FLOW_SUB[ind.type]?.(ind) || IND.calc(ind.type, ind.p, bars);
        // The histogram (the last array) takes its colours from its values: MACD by the sign.
        const tint = ind.type === 'liqh' ? null : S.up && S.down && ((v) => hexA((v >= 0 ? S.up : S.down).color, ind.type === 'macd' ? 0.6 : 0.85));
        s.data.forEach((arr, j) => {
          const p = pts(arr, ind.type === 'liqh' ? () => (j ? S.down : S.up).color : j === s.data.length - 1 && tint);
          if (tick && p.length) try { return s.series[j].update(p.at(-1)); } catch {} // e.g. the last value went empty: set it whole
          s.series[j].setData(p);
        });
      }
    }
    nBars = bars.length; dirty = false;
  }
  // Price with the volume along its bottom; the oscillators have panes of their own (buildInd).
  function layoutScales() {
    ch.priceScale('right').applyOptions({ scaleMargins: { top: 0.08, bottom: 0.05 } });
    try { if (st.inds.some((x) => x.type === 'vol')) ch.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } }); } catch {}
  }
  // Where each oscillator's pane is in the chart, in px from its top (the panes can be dragged taller at any time).
  const subRects = () => {
    const top0 = cv.getBoundingClientRect().top;
    return st.inds.filter((x) => defOf(x).where === 'sub' && indS.get(x.id)?.series[0]).map((ind) => {
      const pn = indS.get(ind.id).series[0].getPane(), r = pn.getHTMLElement()?.getBoundingClientRect();
      return { ind, top: r ? r.top - top0 : 0, h: pn.getHeight() };
    });
  };
  function syncInds() {
    for (const id of [...indS.keys()]) if (!st.inds.some((x) => x.id === id)) dropInd(id);
    for (const ind of st.inds) if (!indS.has(ind.id)) buildInd(ind);
    layoutScales(); calcInds(); legend(); syncBook(); drawnKey = '';
  }
  // The live order book, only while the DOM layer shows it.
  let book = null, bookId = null, bookOff = null;
  function syncBook() {
    const id = m && st.inds.some((x) => x.type === 'book' && !off(x)) ? m.id : null;
    if (id === bookId) return;
    bookOff?.(); book = null; bookId = id;
    bookOff = id == null ? null : LX.book(id, (b) => { book = b; });
  }
  // Strips whose numbers come from the order flow and the market's live stats instead of the candles.
  const FLOW_SUB = { oi: () => flow.oiSeries(bars, m?.oiUsd),
    cvd: (ind) => [flow.cvd(bars, IND.inputs(ind).reset)[3]], liqh: () => flow.liqHist(bars) };
  const flowOn = () => Object.fromEntries(st.inds.filter((x) => defOf(x).where === 'flow' && !off(x)).map((x) => [x.type, IND.inputs(x) || true])); // a layer's inputs, if it has any
  w.has = (type) => st.inds.some((x) => x.type === type);
  w.flow = flow;
  w.addInd = (type) => {
    const d = IND.DEFS[type], old = st.inds.find((x) => x.type === type);
    if (old && !d.many) return w.removeInd(old.id);
    const n = st.inds.filter((x) => defOf(x).where === 'main' || defOf(x).where === 'sub').length;
    st.inds.push({ id: uid(), type, ...(d.p ? { p: { ...d.p } } : {}), color: PALETTE[n % PALETTE.length] });
    save(); syncInds();
    if (d.where === 'flow' || FLOW_SUB[type]) backfill(gen);
  };
  w.flowInputs = () => backfill(gen); // a layer's settings changed what it needs from the server
  w.removeInd = (id) => { st.inds = st.inds.filter((x) => x.id !== id); save(); syncInds(); };
  w.updateInd = (ind) => { buildInd(ind); save(); layoutScales(); calcInds(); legend(); syncBook(); drawnKey = ''; };

  // ---------------------------------------------------------------- legend: symbol, OHLC, one row per indicator
  function legend() {
    const tf = TFS.find(([v]) => v === st.res)?.[1] || st.res;
    const btn = (a, label, icon) => `<button type="button" data-a="${a}" title="${label}" aria-label="${label}">${ICON(icon, 18)}</button>`;
    const row = (ind) => `<div class="lr${off(ind) ? ' off' : ''}" data-ind="${ind.id}"><span class="ln">${esc(IND.title(ind))}</span><span class="lv"></span><span class="lb">`
      + btn('hide', ind.hidden ? 'Show' : 'Hide', ind.hidden ? 'eyeOff' : 'eye') + (defOf(ind).p || defOf(ind).plots ? btn('set', 'Settings', 'sliders') : '') + btn('rm', 'Remove', 'x') + '</span></div>';
    const subs = st.inds.filter((x) => defOf(x).where === 'sub');
    // An oscillator's name and values sit at the top of its own pane (placeLegends puts them there).
    for (const x of el.querySelectorAll('.lg.psub')) x.remove();
    for (const ind of subs) { const d = document.createElement('div'); d.className = 'lg psub'; d.dataset.for = ind.id; d.innerHTML = row(ind); el.append(d); }
    lg.innerHTML = `<div class="lr"><button type="button" class="lsym" title="Change symbol">${esc(st.sym)}</button><span class="ldim">${tf} · Lighter</span><span class="lo"></span></div>`
      + st.inds.filter((x) => !subs.includes(x)).map(row).join('')
      // Folds the indicator rows away (the count stays), as the chevron under TradingView's legend does. Kept per chart.
      + (st.inds.length > subs.length ? `<button type="button" class="lt" aria-expanded="${!st.lgShut}" title="${st.lgShut ? 'Show' : 'Hide'} indicator legend" aria-label="${st.lgShut ? 'Show' : 'Hide'} indicator legend">${ICON(st.lgShut ? 'down' : 'up', 18)}${st.lgShut ? `<span>${st.inds.length - subs.length}</span>` : ''}</button>` : '');
    lg.classList.toggle('shut', !!st.lgShut);
    values();
  }
  function values() {
    const i = hover ?? bars.length - 1, b = bars[i], lo = $('.lo', lg);
    if (!lo) return;
    if (!b || !m) { lo.textContent = ''; return; }
    const d = m.dec, prev = bars[i - 1]?.[4] ?? b[1], chg = b[4] - prev, cls = b[4] >= b[1] ? 'up' : 'dn';
    const ohlc = `O<b class="${cls}">${f(b[1], d)}</b>H<b class="${cls}">${f(b[2], d)}</b>L<b class="${cls}">${f(b[3], d)}</b>C<b class="${cls}">${f(b[4], d)}</b>`
      + `<b class="${cls}">${signed(chg, d)} (${signed(chg / prev * 100, 2)}%)</b>`;
    if (lo.innerHTML !== ohlc) lo.innerHTML = ohlc;
    for (const row of el.querySelectorAll('.lg [data-ind]')) {
      const ind = st.inds.find((x) => x.id === row.dataset.ind), s = ind && indS.get(ind.id), lv = $('.lv', row);
      if (!ind) continue;
      const dd = defOf(ind), S = styleOf(ind), lp = (dd.plots || []).filter((pl) => !pl.fill);
      const html = dd.where === 'vol' ? `<b class="${cls}">${OF.short(b[5])}</b>`
        : (s?.data || []).map((arr, j) => arr[i] == null ? '' : `<b style="color:${(lp[j] ? S[lp[j].k] : arr[i] >= 0 ? S.up : S.down).color}">${f(arr[i], dd.where === 'sub' ? 2 : d)}</b>`).join('');
      if (lv.innerHTML !== html) lv.innerHTML = html;
    }
  }
  function placeLegends() {
    for (const r of subRects()) { const d = el.querySelector(`.lg.psub[data-for="${r.ind.id}"]`); if (d) d.style.top = `${Math.round(r.top) + 4}px`; }
  }
  el.addEventListener('click', (e) => {
    if (!e.target.closest('.lg')) return;
    if (e.target.closest('.lsym')) return openSymbols((s) => w.setSym(s));
    if (e.target.closest('.lt')) { st.lgShut = !st.lgShut; save(); legend(); return $('.lt', lg)?.focus(); }
    const row = e.target.closest('[data-ind]'), btn = e.target.closest('[data-a]'), ind = row && st.inds.find((x) => x.id === row.dataset.ind);
    if (!ind || !btn) return;
    if (btn.dataset.a === 'rm') w.removeInd(ind.id);
    else if (btn.dataset.a === 'hide') { ind.hidden = !ind.hidden; w.updateInd(ind); }
    else indSettings(w, ind, btn);
  });
  const idxOf = (t) => {
    let lo = 0, hi = bars.length - 1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (bars[mid][0] === t) return mid; if (bars[mid][0] < t) lo = mid + 1; else hi = mid - 1; }
    return null;
  };
  ch.subscribeCrosshairMove((p) => {
    w.cross = p.point && !p.paneIndex ? main.coordinateToPrice(p.point.y) : null; // price under the cursor (hotkeys)
    const i = p.time != null ? idxOf(p.time) : null;
    if (i !== hover) { hover = i; values(); }
    if (w.hot) syncCharts(w, 'cross', p.time ?? null, w.cross, st.sym); // the other charts of the layout follow the cursor
  });
  // Sync from another chart of the layout (app.js syncCharts): its cursor on the candle of this timeframe holding that
  // time (its price if it's the same market, else this candle's close), and its time range.
  w.showCross = (t, price, sym) => {
    if (t == null || !bars.length) return ch.clearCrosshairPosition();
    const sec = LX.RES[st.res][1], b = bars[idxOf(t - (t % sec))] ? idxOf(t - (t % sec)) : null;
    const bar = b != null ? bars[b] : null;
    if (!bar) return ch.clearCrosshairPosition();
    ch.setCrosshairPosition(sym === st.sym && price != null ? price : bar[4], bar[0], main);
  };
  w.showTime = (r) => { if (bars.length && r?.from != null) ch.timeScale().setVisibleRange(r); };
  el.addEventListener('pointerenter', () => { w.hot = true; });
  el.addEventListener('pointerleave', () => { w.hot = false; syncCharts(w, 'cross', null); });

  // ---------------------------------------------------------------- trading: ENTRY / SL / TP from the Lighter tab
  // ENTRY and SL dragged here move them there. The chart itself never sees that press, so it doesn't pan meanwhile.
  const KS = ['entry', 'sl', 'tp'];
  let drag = null, dragQ = false;
  // This market's lines: the ones orders go to, or its own plan beside them (the Mac / phone app keeps one per market on screen).
  const order = () => !tport ? null : tab.state.symbol === st.sym ? tab.state : tab.state.others?.find((o) => o.symbol === st.sym) || null;
  const move = (k, price) => sendTab({ type: 'move', k, price, sym: st.sym });
  w.move = move;
  const shown = () => w.trading && !st.hideLines; // the left rail's switch hides ENTRY / SL / TP / BE on this chart, the order itself stays as set
  const L = () => order()?.lines || {};
  const priceOf = (k) => drag?.k === k ? drag.price : L()[k];
  w.trade = () => {
    w.trading = !!order()?.lines;
    if (!main) return;
    const s = order() || {}, col = { entry: cfg.entryColor, sl: cfg.slColor, tp: cfg.tpColor };
    for (const k of KS) {
      const p = shown() ? priceOf(k) : null;
      if (!(p > 0)) { if (lines[k]) { main.removePriceLine(lines[k]); delete lines[k]; } continue; }
      const o = { price: p, color: col[k], lineWidth: cfg.lineWidth || 1, lineStyle: cfg.lineStyle || 0, axisLabelVisible: true, title: s.texts?.[k] || k.toUpperCase() };
      if (lines[k]) lines[k].applyOptions(o); else lines[k] = main.createPriceLine(o);
    }
    // Break-even, orange dashes (as on the classic chart): the price at which the open trade's stop goes to break-even,
    // or while setting up, beAt R from the planned ENTRY / SL.
    const pos = shown() && s.position?.sym === st.sym ? s.position : null, kc = s.calc;
    const be = pos ? pos.beTrigger : shown() && cfg.beAt > 0
      ? rrTp({ entry: priceOf('entry'), sl: priceOf('sl'), fOpen: kc?.fOpen || 0, fClose: kc?.fClose || 0, fTp: kc?.fTp || 0, rr: cfg.beAt }) : 0;
    w.be = be > 0 ? be : null;
    if (!w.be) { if (lines.be) { main.removePriceLine(lines.be); delete lines.be; } }
    else {
      const o = { price: be, color: '#f7931a', lineWidth: pos ? 2 : 1, lineStyle: 2, axisLabelVisible: true, title: pos ? `BE ${pos.beHit ? 'hit' : 'trigger'} 1:${+pos.beAt}` : `BE 1:${+cfg.beAt}` };
      if (lines.be) lines.be.applyOptions(o); else lines.be = main.createPriceLine(o);
    }
    // The stop Lighter really holds for the open trade: the SL line above is only the plan for the next order.
    if (!(pos?.sl > 0)) { if (lines.stop) { main.removePriceLine(lines.stop); delete lines.stop; } }
    else {
      const o = { price: pos.sl, color: cfg.slColor, lineWidth: 2, lineStyle: 2, axisLabelVisible: true, title: 'SL on Lighter' };
      if (lines.stop) lines.stop.applyOptions(o); else lines.stop = main.createPriceLine(o);
    }
    w.stop = pos?.sl > 0 ? pos.sl : null;
    drawnKey = '';
  };
  const yOf = (e) => e.clientY - lwEl.getBoundingClientRect().top;
  const near = (y, reach = 6) => shown() && ['entry', 'sl'].find((k) => { const p = L()[k], c = p > 0 && main.priceToCoordinate(p); return c != null && c !== false && Math.abs(c - y) < reach; });
  lwEl.addEventListener('pointerdown', (e) => {
    const k = e.button === 0 && near(yOf(e), e.pointerType === 'touch' ? 18 : 6); // a finger is wider than a cursor
    if (!k) return;
    drag = { k, price: L()[k] };
    e.stopPropagation(); e.preventDefault();
    lwEl.setPointerCapture(e.pointerId);
  }, true);
  lwEl.addEventListener('pointermove', (e) => {
    if (!drag) { lwEl.style.cursor = near(yOf(e)) ? 'ns-resize' : ''; return; }
    const p = main.coordinateToPrice(yOf(e));
    if (!(p > 0)) return;
    drag.price = +p.toFixed(m?.dec ?? 2); w.trade();
    if (!dragQ) { dragQ = true; requestAnimationFrame(() => { dragQ = false; if (drag) move(drag.k, drag.price); }); }
  });
  const endDrag = () => { if (!drag) return; move(drag.k, drag.price); drag = null; };
  lwEl.addEventListener('pointerup', endDrag); lwEl.addEventListener('pointercancel', endDrag); lwEl.addEventListener('lostpointercapture', endDrag);
  // The chart library pans on touch events: a finger that holds a line must not reach it (nor scroll the page).
  for (const t of ['touchstart', 'touchmove']) lwEl.addEventListener(t, (e) => { if (drag) { e.stopPropagation(); e.preventDefault(); } }, { capture: true, passive: false });
  // Your open position in this market: its entry (with size and PnL) and the liquidation price.
  w.positions = () => {
    if (!main) return;
    const p = m && account?.positions?.find((x) => x.sym === st.sym);
    const key = p ? `${p.side}:${p.entry}:${p.size}:${p.upnl.toFixed(2)}:${p.liq}` : '';
    if (key === posKey) return;
    posKey = key;
    for (const l of posLines.splice(0)) main.removePriceLine(l);
    if (!p) return;
    posLines.push(main.createPriceLine({ price: p.entry, color: p.side === 'LONG' ? UP : DOWN, lineWidth: 1, lineStyle: 0, axisLabelVisible: true,
      title: `${p.side} ${f(p.size, m.sizeDec)} · ${signed(p.upnl, 2)} USDT` }));
    // A liquidation price far out of sight (cross margin: millions) gets no axis label: the axis would widen for its digits.
    if (p.liq) posLines.push(main.createPriceLine({ price: p.liq, color: '#ff9800', lineWidth: 1, lineStyle: 2, axisLabelVisible: Math.abs(p.liq - p.entry) < p.entry * 0.5, title: 'LIQ' }));
  };

  // ---------------------------------------------------------------- data
  async function load(span) {
    const g = ++gen, sec = LX.RES[st.res][1];
    if (state.countdown) w.countdown();
    offs.forEach((x) => x()); offs = [];
    flow.reset(sec, st.sym); bars = []; ha = []; hover = null; noMore = false; moreAt = 0; moreWait = 0; main.setData([]); calcInds(); legend();
    for (const c of [under, over]) c.getContext('2d').clearRect(0, 0, c.width, c.height); // the last market's layers off at once
    msg.textContent = `Loading ${st.sym}…`; msg.hidden = false;
    try {
      // The market id from the last time lets the candles load alongside the market list instead of after it.
      const n = span ? Math.min(3000, Math.ceil(span / sec) + 10) : 500, early = st.mid?.[0] === st.sym ? LX.candles(st.mid[1], st.res, n) : null;
      early?.catch(() => {});
      await marketsReady;
      m = markets[st.sym];
      if (!m) throw Error(marketsOk ? `${st.sym} isn't a Lighter market` : 'Lighter unreachable');
      const b = await (early && st.mid[1] === m.id ? early : LX.candles(m.id, st.res, n));
      st.mid = [st.sym, m.id];
      if (g !== gen) return;
      bars = b;
      main.applyOptions({ priceFormat: { type: 'price', precision: m.dec, minMove: 10 ** -m.dec } });
      setMain(); calcInds();
      if (span && bars.length) ch.timeScale().setVisibleRange({ from: Math.max(bars[0][0], bars.at(-1)[0] - span), to: bars.at(-1)[0] });
      else ch.timeScale().scrollToRealTime();
      msg.hidden = bars.length > 0;
      if (!bars.length) msg.textContent = `No ${st.sym} candles on this timeframe yet`;
      flow.setStep(bars.at(-1)?.[4] || m.last, m.dec);
      legend(); w.trade(); w.positions(); depthSync(); syncBook();
      offs.push(LX.trades(m.id, (list, hist) => { if (g === gen) onTrades(list, hist); }));
      flowFrom = 0; backfill(g);
    } catch (e) {
      if (g !== gen) return;
      const gone = marketsOk && !markets[st.sym]; // no such market: asking again won't help
      msg.textContent = `${e.message || e}${gone ? '' : ', trying again…'}`; msg.hidden = false;
      if (!gone) setTimeout(() => { if (g === gen) load(span); }, 5000);
    }
  }
  // What the collector on the server has for the layers on this chart (fp, liq for the markets it collects; open
  // interest for its strip): of the last 240 candles when the chart opens, then of
  // the older candles as they are scrolled in (more()).
  let flowFrom = 0; // the oldest second that history has been asked for (per chart load)
  async function backfill(g, from = Math.floor(Date.now() / 1000) - 240 * flow.sec, to = 0) {
    const on = flowOn(), url = cfg.flowUrl, grid = `&step=${flow.step}`;
    const jobs = [[on.fp || on.absorb || on.sig || on.vp || on.imbl || w.has('cvd') || st.type === 'footprint', 'fp', grid], [on.liq || w.has('liqh'), 'liq', ''], [w.has('oi'), 'oi', '']].filter((j) => j[0]);
    if (!url || !flow.step || !jobs.length) return;
    flowFrom = Math.min(flowFrom || from, from); // shortcut: a layer switched on after scrolling back gets its last 240 candles only, reload the chart for more
    // The server answers two weeks a request (flow.py): a longer range is asked for in pieces, newest first.
    const end = to || Math.floor(Date.now() / 1000);
    for (let t1 = end; t1 > from; t1 -= 14 * 86400) {
      const t0 = Math.max(from, t1 - 14 * 86400), q = `m=${encodeURIComponent(st.sym)}&from=${t0}&tf=${flow.sec}${to || t1 < end ? `&to=${t1}` : ''}`; // no `to` = up to now, the minute in progress included
      // Each layer is drawn as soon as its answer comes; a busy server is asked again (LX.json) without holding up the others.
      await Promise.all(jobs.map(([, kind, extra]) => LX.json(`${url}/api/${kind}?${q}${extra}`, () => g === gen).then((r) => {
        if (!r || g !== gen) return;
        const d = { [kind]: r };
        flow.backfill(d.fp, d.liq, d); drawnKey = ''; dirty = true; whole = true; // older candles changed: the strips are set whole, not just their last point
      })));
      if (g !== gen) return;
    }
  }
  // Live candles from the trades; the history that comes with subscribing is already in the REST bars (footprint only).
  function onTrades(list, hist) {
    const fresh = flow.addTrades(list), sec = flow.sec;
    if (hist) { if (bars.length) syncBars(); return; } // a resubscribe after a drop: the gap comes from REST
    if (!fresh.length) return;
    for (const t of fresh) {
      const ts = Math.floor(t.t / 1000 / sec) * sec;
      let b = bars.at(-1);
      if (b && ts < b[0]) continue;
      if (!b || ts > b[0]) { if (b) tickMain(); bars.push(b = [ts, t.price, t.price, t.price, t.price, 0]); } // the closing candle's last state first
      b[2] = Math.max(b[2], t.price); b[3] = Math.min(b[3], t.price); b[4] = t.price; b[5] += t.size;
    }
    tickMain(); // once per batch
    msg.hidden = true; dirty = true;
    if (hover == null) values();
    if (w === active) onActivePrice();
  }
  let whole = false;
  const slow = setInterval(() => { if (dirty && bars.length) { calcInds(whole); whole = false; } }, 500);
  // Every 60 s, and after the live feed comes back, the last bars from REST: volume / wicks match Lighter's own candles,
  // and candles missed while the Mac slept or the feed was down are filled in.
  async function syncBars() {
    if (!m || !bars.length) return;
    const g = gen, sec = LX.RES[st.res][1];
    try {
      const b = await LX.candles(m.id, st.res, Math.min(500, Math.ceil((Date.now() / 1000 - bars.at(-1)[0]) / sec) + 3));
      if (g !== gen || !bars.length) return;
      let redo = false; // only the forming candle can go through update(): the chart refuses an older time
      for (const x of b) {
        const i = bars.findIndex((y) => y[0] === x[0]);
        if (i === bars.length - 1) { bars[i] = x; tickMain(); } else if (i >= 0) { bars[i] = x; redo = true; } else if (x[0] > bars[0][0]) { bars.push(x); redo = true; }
      }
      if (redo) { bars.sort((p, q) => p[0] - q[0]); setMain(); }
      dirty = true;
    } catch {}
  }
  const sync = setInterval(syncBars, 60e3);
  // Older history when scrolled to the left edge: one request at a time, until Lighter has nothing older.
  let moreBusy = false, noMore = false, moreAt = 0, moreWait = 0; // after a failed request: not before moreAt, each wait twice as long (5 s … 1 min)
  async function more() {
    const r = ch.timeScale().getVisibleLogicalRange();
    if (!r || r.from > 10 || !m || !bars.length || moreBusy || noMore || Date.now() < moreAt) return;
    moreBusy = true;
    const g = gen;
    try {
      const older = (await LX.candles(m.id, st.res, 500, bars[0][0] * 1000 - 1)).filter((x) => x[0] < bars[0][0]);
      if (g !== gen) return;
      moreWait = 0;
      if (!older.length) { noMore = true; return; }
      // The same candles stay under the cursor: shift the logical range by what was added in front.
      // (A range in time would be cut to the candles in view and stretch them over the empty space.)
      const view = ch.timeScale().getVisibleLogicalRange();
      bars = [...older, ...bars]; setMain(); calcInds();
      if (view) ch.timeScale().setVisibleLogicalRange({ from: view.from + older.length, to: view.to + older.length });
      if (flowFrom && flow.fp.size < 1500) backfill(g, older[0][0], flowFrom); // older order flow, unless the layers are full (1500 candles): it would be trimmed at once
    } catch { if (g === gen) { moreWait = Math.min(60e3, moreWait * 2 || 5000); moreAt = Date.now() + moreWait; } } finally { moreBusy = false; }
    setTimeout(more, moreWait || 300); // still at the edge (a fast scroll): keep going
  }
  ch.timeScale().subscribeVisibleLogicalRangeChange(more);
  ch.timeScale().subscribeVisibleTimeRangeChange((r) => { if (w.hot) syncCharts(w, 'time', r); }); // scrolled or zoomed here: the layout follows

  // ---------------------------------------------------------------- canvases: order flow, SL / TP shading, strip borders
  let size = '', drawnKey = '', drawnAt = 0;
  // Changes whenever what's on screen moves: the time range, the price scale or the pane's size.
  w.viewKey = () => {
    const r = ch.timeScale().getVisibleLogicalRange(), ref = bars[0]?.[4]; // a fixed price: the live close moving isn't the view moving
    return r && ref && main ? `${r.from.toFixed(2)}:${r.to.toFixed(2)}:${main.priceToCoordinate(ref)?.toFixed(1)}:${main.priceToCoordinate(ref * 1.01)?.toFixed(1)}:${cv.clientWidth}x${cv.clientHeight}:${ch.panes().map((x) => x.getHeight()).join()}` : '';
  };
  w.draw = () => {
    if (!m || !bars.length) return;
    const W0 = cv.clientWidth, H0 = cv.clientHeight, dpr = devicePixelRatio || 1, sz = `${W0}x${H0}x${dpr}`;
    if (sz !== size) {
      size = sz; drawnKey = '';
      for (const c of [under, over]) { c.width = Math.round(W0 * dpr); c.height = Math.round(H0 * dpr); c.style.width = `${W0}px`; c.style.height = `${H0}px`; }
    }
    // The view moving redraws at once; otherwise live data repaints four times a second.
    const k = w.viewKey(), now = performance.now();
    if (k === drawnKey && now - drawnAt < 250) return;
    drawnKey = k; drawnAt = now;
    const ux = under.getContext('2d'), ox = over.getContext('2d');
    for (const c of [ux, ox]) { c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, W0 * dpr, H0 * dpr); c.setTransform(dpr, 0, 0, dpr, 0, 0); }
    const ts = ch.timeScale(), W = W0 - ch.priceScale('right').width(), H = H0 - ts.height(), y = (p) => main.priceToCoordinate(p);
    if (shown() && cfg.zones) { // SL / TP shading behind the candles
      const a = priceOf('entry');
      for (const key of ['sl', 'tp']) {
        const b = priceOf(key), y1 = a > 0 && b > 0 ? y(a) : null, y2 = y1 != null ? y(b) : null;
        if (y1 == null || y2 == null) continue;
        ux.fillStyle = hexA(cfg[key + 'Color'], (cfg.zoneOpacity ?? 12) / 100); ux.fillRect(0, Math.min(y1, y2), W, Math.abs(y2 - y1));
      }
    }
    const on = flowOn();
    if (st.type === 'footprint') on.fp ||= IND.inputs({ type: 'fp' }); // the footprint chart draws it with or without the layer
    const own = !!on.fp && ts.options().barSpacing >= 14; // narrower, the footprint is only ticks on the chart's candles
    if (own !== bare) { bare = own; if (main.seriesType() === 'Candlestick') main.applyOptions(candleColors()); }
    if (Object.keys(on).length) {
      const spacing = ts.options().barSpacing, lastB = bars.at(-1), lastX = ts.timeToCoordinate(lastB[0]);
      const x = (t) => { const c = ts.timeToCoordinate(t); return c ?? (lastX == null ? null : lastX + (t - lastB[0]) / flow.sec * spacing); };
      // Oscillator strips keep their own space: the layers stop where the price area ends.
      const col = Object.fromEntries(st.inds.filter((i) => defOf(i).where === 'flow').map((i) => [i.type, styleOf(i)])); // the layers' colours
      col.fp ||= IND.style({ type: 'fp' });
      flow.draw(ux, ox, { x, y, spacing, W, H: ch.panes()[0].getHeight(), ref: lastB[4], unit: st.sym, bars, col, book: LX.live() ? book : null }, on);
    }
    placeLegends();
  };
  // The pane as a picture: background, layers, chart, drawings and a caption.
  w.shot = async () => {
    const dpr = devicePixelRatio || 1, W0 = cv.clientWidth, H0 = cv.clientHeight, c = document.createElement('canvas'), x = c.getContext('2d');
    c.width = W0 * dpr; c.height = H0 * dpr;
    x.fillStyle = cfg.chartBg; x.fillRect(0, 0, c.width, c.height);
    x.drawImage(under, 0, 0); x.drawImage(ch.takeScreenshot(), 0, 0, c.width, c.height); x.drawImage(over, 0, 0);
    try {
      const img = new Image(), sw = +w.svg.getAttribute('width'), sh = +w.svg.getAttribute('height');
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(w.svg));
      await img.decode(); x.drawImage(img, 0, 0, sw * dpr, sh * dpr);
    } catch {}
    x.scale(dpr, dpr); x.font = `600 13px ${FONT}`; x.textBaseline = 'top';
    const cap = `${st.sym} · ${TFS.find(([v]) => v === st.res)?.[1]} · Lighter · Bracket`, tw = x.measureText(cap).width;
    x.fillStyle = 'rgba(15,15,15,.75)'; x.fillRect(8, H0 - ch.timeScale().height() - 30, tw + 16, 22);
    x.fillStyle = '#dbdbdb'; x.fillText(cap, 16, H0 - ch.timeScale().height() - 25);
    return c;
  };

  // ---------------------------------------------------------------- the pane's controls
  w.main = () => main; w.bars = () => bars; w.sym = () => st.sym; w.dec = () => m?.dec ?? 2; w.market = () => m;
  w.last = () => bars.at(-1)?.[4] ?? m?.last;
  w.active = () => w === active;
  w.setSym = (s) => { if (s === st.sym) return; st.sym = s; syncCharts(w, 'sym', s); ch.priceScale('right').applyOptions({ autoScale: true }); save(); load(); refreshTop(); paintTrade(); followActive(); followTab(); };
  w.setRes = (r, span) => { if (r === st.res && !span) return; st.res = r; syncCharts(w, 'res', r); save(); for (const ind of st.inds) if (ind.vis?.length) buildInd(ind); load(span); refreshTop(); }; // Visibility can differ per timeframe
  // Candles wide enough for the footprint's numbers, and for the profile beside them.
  w.fpRoom = () => {
    const wide = OF.SIDE.includes(flowOn().fp?.shape), ts = ch.timeScale();
    ts.applyOptions({ barSpacing: wide ? 110 : 76 });
    if (wide) ts.scrollToPosition(1, false); else ts.scrollToRealTime(); // wide candles: one candle of empty space on the right, not several
  };
  w.setType = (t) => {
    st.type = t; save(); buildMain(); refreshTop(); drawnKey = ''; depthSync();
    if (t !== 'footprint') return;
    w.fpRoom();
    backfill(gen);
  };
  w.setLog = (on) => { st.log = on; save(); ch.priceScale('right').applyOptions({ mode: on ? 1 : 0 }); };
  w.autoScale = () => { ch.priceScale('right').applyOptions({ autoScale: true }); ch.timeScale().scrollToRealTime(); };
  w.colors = () => { cv.style.background = cfg.chartBg; buildMain(); calcInds(); };
  // A position drawn on the chart becomes the order: Limit, ENTRY and SL at its prices, its R as the take profit.
  w.useForOrder = (d) => {
    if (!w.trading) return toast(tab.state.symbol ? `Your Lighter tab is on ${tab.state.symbol}: switch it in the Trade panel first` : 'Open your Lighter tab to place orders');
    const dec = m.dec, rr = +d.rr.toFixed(1);
    cfg.rr = rr; chrome.storage.sync.set({ rr });
    sendTab({ type: 'mode', mode: 'limit' }); move('entry', +d.a.price.toFixed(dec)); move('sl', +d.b.price.toFixed(dec));
    toast(`Order set from the drawing: ENTRY ${f(d.a.price, dec)}, SL ${f(d.b.price, dec)}, TP ${rr}R`);
  };
  w.destroy = () => { gen++; dv?.destroy(); bookOff?.(); offs.forEach((x) => x()); clearInterval(sync); clearInterval(slow); w.layer.destroy(); ch.remove(); el.remove(); };
  el.addEventListener('pointerdown', () => setActive(w), true);

  cv.style.background = cfg.chartBg;
  buildMain();
  if (st.log) ch.priceScale('right').applyOptions({ mode: 1 });
  syncInds();
  w.layer = DR.layer(w);
  load();
  return w;
}
