// Drawing tools of the Bracket terminal (app.html): lines, rays, rectangles, Fibonacci, long / short position, brush, text
// and a measure. Drawings are anchored to time and price, kept per symbol (so every chart of that symbol shows them) and
// saved in chrome.storage.local. One SVG per chart pane, above the chart: it only takes the mouse while a tool is picked or
// on a drawing itself, so the chart underneath still pans and zooms.
globalThis.DR = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const COLORS = ['#2962ff', '#f23645', '#089981', '#ff9800', '#9c27b0', '#ffeb3b', '#ffffff'];
  const ONE = new Set(['hline', 'hray', 'vline', 'long', 'short', 'text']); // placed with one click
  const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
  const store = {}; // symbol -> [drawing]
  const S = { tool: 'cursor', color: COLORS[0], magnet: false, stay: false, hidden: false, locked: false, sel: null }; // sel = { sym, i }
  const subs = new Set(), layers = new Set();
  let undoS = [], redoS = [], ver = 0;
  const changed = () => { ver++; for (const fn of subs) fn(); };
  const list = (sym) => store[sym] ||= [];
  const persist = () => chrome.storage.local.set({ bxDrawings: store });
  const snap = (sym) => { undoS.push([sym, JSON.stringify(list(sym))]); if (undoS.length > 60) undoS.shift(); redoS = []; };
  function step(from, to) {
    const x = from.pop();
    if (!x) return;
    to.push([x[0], JSON.stringify(list(x[0]))]); store[x[0]] = JSON.parse(x[1]); S.sel = null; persist(); changed();
  }
  const load = () => new Promise((done) => chrome.storage.local.get({ bxDrawings: {} }, (r) => { Object.assign(store, r.bxDrawings); changed(); done(); }));
  // The layers take (or let go of) the mouse at once, not with the next frame: a click may follow the key straight away.
  function setTool(t) { S.tool = t; if (t !== 'cursor') S.sel = null; for (const l of layers) l.arm(); changed(); }
  function cancel() { for (const l of layers) l.cancel(); S.sel = null; setTool('cursor'); }
  const selected = () => (S.sel ? list(S.sel.sym)[S.sel.i] : null);
  function removeSel() { if (!selected()) return; snap(S.sel.sym); list(S.sel.sym).splice(S.sel.i, 1); S.sel = null; persist(); changed(); }
  function patchSel(o) { const d = selected(); if (!d) return; snap(S.sel.sym); Object.assign(d, o); persist(); changed(); }
  function clear(sym) { if (!list(sym).length) return; snap(sym); store[sym] = []; S.sel = null; persist(); changed(); }
  const rgba = (hex, a) => `rgba(${hex.slice(1).match(/../g).map((h) => parseInt(h, 16))},${a})`;
  const dur = (s) => s >= 86400 ? `${+(s / 86400).toFixed(1)}d` : s >= 3600 ? `${+(s / 3600).toFixed(1)}h` : `${Math.round(s / 60)}m`;

  // p = a chart pane (pane.js): { svg, el, chart, main(), bars(), sym(), dec(), viewKey(), active(), useForOrder(d) }.
  function layer(p) {
    const svg = p.svg, bar = p.el.querySelector('.dbar'), ts = () => p.chart.timeScale();
    let pending = null, drag = null, meas = null, down = null, key = '', barKey = '';
    const size = () => { const s = p.chart.paneSize(); return [s.width, s.height]; };
    // Through the real bar times, so gaps and the empty space right of the last candle work too.
    function timeAt(logical) {
      const b = p.bars(), i = Math.floor(logical), fr = logical - i, stepS = b.length > 1 ? b[1][0] - b[0][0] : 60;
      const at = (j) => j < 0 ? b[0][0] + j * stepS : j >= b.length ? b.at(-1)[0] + (j - b.length + 1) * stepS : b[j][0];
      return at(i) + fr * (at(i + 1) - at(i));
    }
    function logicalAt(time) {
      const b = p.bars();
      let lo = 0, hi = b.length - 1;
      while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (b[mid][0] <= time) lo = mid; else hi = mid - 1; }
      const stepS = b[lo + 1] ? b[lo + 1][0] - b[lo][0] : b.length > 1 ? b.at(-1)[0] - b.at(-2)[0] : 60;
      return lo + (time - b[lo][0]) / stepS;
    }
    const Y = (price) => p.main().priceToCoordinate(price);
    const X = (time) => ts().logicalToCoordinate(logicalAt(time));
    const xy = (q) => [X(q.time), Y(q.price)];
    // Mouse -> { time, price } (+ its px). Outside the plot it sticks to the edge, so a drag doesn't break there.
    function at(e) {
      const b = p.bars(), [W, H] = size(), r = svg.getBoundingClientRect();
      if (!b.length) return null;
      const x = Math.max(0, Math.min(W, e.clientX - r.left)), y = Math.max(0, Math.min(H, e.clientY - r.top)), l = ts().coordinateToLogical(x);
      let price = p.main().coordinateToPrice(y);
      if (l == null || price == null) return null;
      if (S.magnet) { // the nearest of the candle's open / high / low / close within 14 px
        const c = b[Math.round(l)];
        let best = 14;
        for (const v of c ? c.slice(1, 5) : []) { const d = Math.abs(Y(v) - y); if (d < best) { best = d; price = v; } }
      }
      return { time: timeAt(l), price, x, y };
    }
    const pt = (q) => ({ time: q.time, price: q.price });
    const el = (name, attrs, parent, text) => {
      const n = document.createElementNS(NS, name);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      if (text != null) n.textContent = text;
      parent.append(n); return n;
    };

    function render(d, i) {
      const a = xy(d.a || d.pts[0]), b = d.b ? xy(d.b) : a;
      if ([...a, ...b].some((v) => v == null || !Number.isFinite(v))) return;
      const [W, H] = size(), [x, y] = a, [x2, y2] = b, fmt = (v) => v.toFixed(p.dec());
      const g = el('g', { 'data-i': i, stroke: d.color, 'stroke-width': d.w || 2, fill: 'none', 'stroke-linecap': 'round' }, svg);
      const line = (ax, ay, bx, by, dash) => {
        el('line', { x1: ax, y1: ay, x2: bx, y2: by, ...(dash ? { 'stroke-dasharray': dash } : {}) }, g);
        el('line', { x1: ax, y1: ay, x2: bx, y2: by, stroke: 'transparent', 'stroke-width': 12, class: 'hit' }, g);
      };
      const label = (tx, ty, text, anchor = 'start', fill = d.color) => el('text', { x: tx, y: ty, fill, stroke: 'none', 'font-size': 11, 'text-anchor': anchor }, g, text);
      const hs = []; // handles: [which, x, y]
      if (d.type === 'hline') { line(0, y, W, y); label(W - 6, y - 5, fmt(d.a.price), 'end'); hs.push(['a', x, y]); }
      else if (d.type === 'hray') { line(x, y, W, y); label(W - 6, y - 5, fmt(d.a.price), 'end'); hs.push(['a', x, y]); }
      else if (d.type === 'vline') { line(x, 0, x, H); hs.push(['a', x, y]); }
      else if (d.type === 'rect') {
        el('rect', { x: Math.min(x, x2), y: Math.min(y, y2), width: Math.abs(x2 - x), height: Math.abs(y2 - y), fill: rgba(d.color, 0.12), class: 'hitf' }, g);
        hs.push(['a', x, y], ['b', x2, y2]);
      } else if (d.type === 'fib') {
        const l = Math.min(x, x2), r = Math.max(x, x2);
        el('line', { x1: x, y1: y, x2, y2, 'stroke-dasharray': '3 4', 'stroke-width': 1, opacity: 0.6 }, g);
        for (const ratio of FIB) {
          const price = d.b.price + (d.a.price - d.b.price) * ratio, yy = Y(price);
          line(l, yy, r, yy); label(l + 4, yy - 4, `${ratio} (${fmt(price)})`);
        }
        hs.push(['a', x, y], ['b', x2, y2]);
      } else if (d.type === 'ray') {
        const dx = x2 - x, dy = y2 - y;
        let t = dx > 0 ? (W - x) / dx : dx < 0 ? -x / dx : Infinity;
        t = Math.min(t, dy > 0 ? (H - y) / dy : dy < 0 ? -y / dy : Infinity);
        if (!Number.isFinite(t)) t = 1;
        line(x, y, x + dx * t, y + dy * t); hs.push(['a', x, y], ['b', x2, y2]);
      } else if (d.type === 'long' || d.type === 'short') {
        // a = entry (left edge), b = stop (right edge), target = rr × the stop distance on the other side.
        const e = d.a.price, s = d.b.price, t = e + (e - s) * d.rr, yT = Y(t), xr = Math.max(x2, x + 40), w = xr - x, pct = (v) => (Math.abs(v / e - 1) * 100).toFixed(2);
        if (yT == null) return;
        el('rect', { x, y: Math.min(y, y2), width: w, height: Math.abs(y2 - y), fill: 'rgba(242,54,69,.2)', stroke: 'none', class: 'hitf' }, g);
        el('rect', { x, y: Math.min(y, yT), width: w, height: Math.abs(yT - y), fill: 'rgba(8,153,129,.2)', stroke: 'none', class: 'hitf' }, g);
        el('line', { x1: x, y1: y, x2: xr, y2: y, stroke: '#b2b5be', 'stroke-width': 1 }, g);
        const up = s < e, mid = x + w / 2;
        label(mid, yT + (up ? -6 : 14), `Target ${fmt(t)} (${pct(t)} %)`, 'middle', '#22ab94');
        label(mid, y2 + (up ? 14 : -6), `Stop ${fmt(s)} (${pct(s)} %)`, 'middle', '#f7525f');
        label(mid, y + (up ? -6 : 14), `${up ? 'Long' : 'Short'} · R:R ${+d.rr.toFixed(2)}`, 'middle', '#dbdbdb');
        hs.push(['a', x, y], ['b', xr, y2], ['t', xr, yT]);
      } else if (d.type === 'text') {
        el('text', { x, y, fill: d.color, stroke: 'none', 'font-size': 13, class: 'hitf' }, g, d.text || 'Text');
      } else if (d.type === 'brush') {
        const pts = d.pts.map((q) => xy(q)).filter(([px, py]) => px != null && py != null).map((q) => q.join()).join(' ');
        el('polyline', { points: pts, 'stroke-linejoin': 'round' }, g);
        el('polyline', { points: pts, stroke: 'transparent', 'stroke-width': 12, class: 'hit' }, g);
      } else { line(x, y, x2, y2); hs.push(['a', x, y], ['b', x2, y2]); }
      const sel = S.sel && S.sel.sym === p.sym() && S.sel.i === i;
      if (sel && !S.locked) for (const [h, hx, hy] of hs) el('circle', { cx: hx, cy: hy, r: 5, fill: '#0f0f0f', stroke: d.type === 'long' || d.type === 'short' ? '#b2b5be' : d.color, 'stroke-width': 2, 'data-h': h, class: 'hd' }, g);
    }
    function renderMeas() {
      const [x, y] = xy(meas.a), [x2, y2] = xy(meas.b);
      if ([x, y, x2, y2].some((v) => v == null)) return;
      const dp = meas.b.price - meas.a.price, up = dp >= 0, col = up ? '#2962ff' : '#f23645', b = p.bars(), stepS = b.length > 1 ? b[1][0] - b[0][0] : 60;
      const n = Math.round(Math.abs(meas.b.time - meas.a.time) / stepS);
      el('rect', { x: Math.min(x, x2), y: Math.min(y, y2), width: Math.abs(x2 - x), height: Math.abs(y2 - y), fill: rgba(col, 0.16), stroke: col, 'stroke-width': 1 }, svg);
      const text = `${dp >= 0 ? '+' : '−'}${Math.abs(dp).toFixed(p.dec())} (${(dp / meas.a.price * 100).toFixed(2)} %) · ${n} bars, ${dur(n * stepS)}`;
      const tw = text.length * 6.3 + 14, tx = (x + x2) / 2, ty = up ? Math.min(y, y2) - 26 : Math.max(y, y2) + 8;
      el('rect', { x: tx - tw / 2, y: ty, width: tw, height: 20, rx: 4, fill: col }, svg);
      el('text', { x: tx, y: ty + 14, fill: '#fff', 'font-size': 11, 'text-anchor': 'middle' }, svg, text);
    }
    // The bar over a selected drawing: colour, thickness, delete; a position can be handed to the order.
    function paintBar() {
      const d = S.sel?.sym === p.sym() && p.active() ? selected() : null, k = d ? `${S.sel.i}:${d.color}:${d.w}:${d.type}` : '';
      if (k === barKey) return;
      barKey = k; bar.hidden = !d;
      if (!d) return;
      const pos = d.type === 'long' || d.type === 'short';
      bar.innerHTML = (pos ? '<button type="button" data-a="order" title="Put ENTRY and SL of your Lighter order on this position">Use for order</button>'
        : COLORS.map((c) => `<button type="button" class="sw${c === d.color ? ' on' : ''}" data-c="${c}" style="--c:${c}" aria-label="Colour ${c}"></button>`).join('')
          + [1, 2, 4].map((w) => `<button type="button" class="wd${(d.w || 2) === w ? ' on' : ''}" data-w="${w}" aria-label="Thickness ${w}"><i style="height:${w}px"></i></button>`).join(''))
        + `<button type="button" data-a="rm" title="Delete (Del)" aria-label="Delete drawing">${ICON('trash', 20)}</button>`;
    }
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.c) { S.color = b.dataset.c; patchSel({ color: b.dataset.c }); }
      else if (b.dataset.w) patchSel({ w: +b.dataset.w });
      else if (b.dataset.a === 'rm') removeSel();
      else if (b.dataset.a === 'order') p.useForOrder(selected());
    });

    function paint() {
      const [W, H] = size(), live = pending || drag || (meas && !meas.done);
      const k = `${p.viewKey()}|${ver}|${W}x${H}`;
      paintBar();
      if (k === key && !live) return;
      key = k;
      svg.setAttribute('width', W); svg.setAttribute('height', H);
      svg.classList.toggle('active', S.tool !== 'cursor');
      svg.replaceChildren();
      if (!p.bars().length) return;
      if (!S.hidden) list(p.sym()).forEach(render);
      if (pending) render(pending, -1);
      if (meas) renderMeas();
    }
    function commit(d) {
      const sym = p.sym();
      pending = null; down = null;
      snap(sym); list(sym).push(d); persist();
      if (S.stay) changed(); else { setTool('cursor'); S.sel = { sym, i: list(sym).length - 1 }; changed(); }
      if (d.type === 'text') editText(d);
    }
    // Text is typed in place, at the point you clicked.
    function editText(d) {
      const [x, y] = xy(d.a), inp = document.createElement('input');
      inp.className = 'dtext'; inp.placeholder = 'Text'; inp.setAttribute('aria-label', 'Text of the note');
      Object.assign(inp.style, { left: `${x}px`, top: `${y - 20}px`, color: d.color });
      p.el.append(inp); inp.focus();
      const done = () => {
        const v = inp.value.trim(), l = list(p.sym()), i = l.indexOf(d);
        inp.remove();
        if (i < 0) return;
        if (v) d.text = v; else { l.splice(i, 1); S.sel = null; }
        persist(); changed();
      };
      inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') inp.blur(); });
      inp.addEventListener('blur', done, { once: true });
    }

    svg.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const q = at(e);
      if (!q) return;
      if (S.tool === 'cursor') { // on a drawing: select it, then move it (or one of its handles)
        const hit = e.target.closest('[data-i]'), i = hit ? +hit.dataset.i : -1, d = list(p.sym())[i];
        if (!d) return;
        e.stopPropagation(); e.preventDefault();
        S.sel = { sym: p.sym(), i }; changed();
        if (S.locked) return;
        drag = { i, h: e.target.dataset.h || '', q, orig: JSON.parse(JSON.stringify(d)), moved: false };
        svg.setPointerCapture(e.pointerId);
        return;
      }
      e.stopPropagation(); e.preventDefault();
      const t = S.tool;
      if (t === 'measure') {
        if (!meas || meas.done) meas = { a: pt(q), b: pt(q) };
        else { meas.b = pt(q); meas.done = true; if (!S.stay) setTool('cursor'); }
        return;
      }
      if (t === 'brush') { pending = { type: 'brush', color: S.color, w: 2, pts: [pt(q)] }; drag = { brush: true, x: q.x, y: q.y }; svg.setPointerCapture(e.pointerId); return; }
      if (pending) { pending.b = pt(q); return commit(pending); }
      const d = { type: t, color: S.color, w: 2, a: pt(q) };
      if (t === 'long' || t === 'short') { // one click: a stop 8 % of the visible price range away, 2R target, ~140 px wide
        const [, H] = size(), span = Math.abs(p.main().coordinateToPrice(0) - p.main().coordinateToPrice(H)) * 0.08;
        const l = ts().coordinateToLogical(q.x + 140);
        return commit({ ...d, b: { time: timeAt(l), price: q.price + (t === 'long' ? -span : span) }, rr: 2 });
      }
      if (ONE.has(t)) return commit(d);
      pending = { ...d, b: pt(q) }; down = [q.x, q.y];
      svg.setPointerCapture(e.pointerId);
    });
    svg.addEventListener('pointermove', (e) => {
      const q = at(e);
      if (!q) return;
      if (meas && !meas.done) { meas.b = pt(q); return; }
      if (drag?.brush) { if (Math.hypot(q.x - drag.x, q.y - drag.y) >= 3) { pending.pts.push(pt(q)); drag.x = q.x; drag.y = q.y; } return; }
      if (pending) { pending.b = pt(q); return; }
      if (!drag) return;
      const d = list(p.sym())[drag.i], o = drag.orig;
      if (!d) return;
      if (!drag.moved) { if (Math.hypot(q.x - drag.q.x, q.y - drag.q.y) < 3) return; drag.moved = true; snap(p.sym()); }
      if (drag.h === 't') { const risk = o.a.price - o.b.price; if (risk) d.rr = Math.max(0.1, (q.price - o.a.price) / risk); }
      else if (drag.h) d[drag.h] = pt(q);
      else { // the whole drawing
        const dt = q.time - drag.q.time, dp = q.price - drag.q.price, mv = (z) => ({ time: z.time + dt, price: z.price + dp });
        if (o.a) d.a = mv(o.a);
        if (o.b) d.b = mv(o.b);
        if (o.pts) d.pts = o.pts.map(mv);
      }
    });
    const up = () => {
      if (drag?.brush) { drag = null; const d = pending; pending = null; if (d.pts.length > 2) commit(d); return; }
      if (drag) { if (drag.moved) { persist(); changed(); } drag = null; return; }
      if (pending && down) { const [x, y] = xy(pending.b); if (Math.hypot(x - down[0], y - down[1]) > 8) commit(pending); } // press, drag, release
      down = null;
    };
    svg.addEventListener('pointerup', up); svg.addEventListener('pointercancel', up);
    // A click elsewhere in the pane lets go of the selection and of a finished measure.
    const away = (e) => {
      if (S.tool !== 'cursor' || e.target.closest('[data-i],.dbar,.dtext')) return;
      if (meas?.done) { meas = null; key = ''; }
      if (S.sel) { S.sel = null; changed(); }
    };
    p.el.addEventListener('pointerdown', away, true);
    const api = { paint, arm() { svg.classList.toggle('active', S.tool !== 'cursor'); }, cancel() { pending = null; drag = null; meas = null; down = null; key = ''; }, destroy() { layers.delete(api); } };
    layers.add(api);
    return api;
  }

  return { S, COLORS, load, layer, setTool, cancel, selected, removeSel, clear, undo: () => step(undoS, redoS), redo: () => step(redoS, undoS),
    can: () => [undoS.length > 0, redoS.length > 0], on: (fn) => subs.add(fn), list };
})();
