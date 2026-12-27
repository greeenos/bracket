// The live depth chart (chart type "Depth heatmap", Flowsurface's look): the order book sampled every 100 ms as one
// thin column (asks red above, bids green below, brighter = more size), the trades of each slice as bubbles sized by
// volume on the price path, buy / sell volume bars along the bottom and the book as it rests now on the right edge.
// Sub-second, so it draws on its own canvas over the pane instead of through Lightweight Charts (whole seconds only).
const DEPTH = (() => {
  const MS = [100, 250, 500, 1000], GX = [1, 2, 5, 10, 25, 50, 100];
  const KEEP = 3000; // columns kept: 5 min at 100 ms
  const RED = '242,54,69', GREEN = '8,153,129';

  // One side of the book in rows of `step`, near the middle only: Map(row → size). A row is Math.round(price / step).
  function group(levels, step, lo, hi) {
    const out = new Map();
    for (const [p, s] of levels) { const r = Math.round(p / step); if (r >= lo && r <= hi) out.set(r, (out.get(r) || 0) + s); }
    return out;
  }

  // Columns from book samples and trades. take(book, now) closes the slice in progress, trade(t) adds to it.
  function model(step, span = 400) {
    const cols = [];
    let cur = { buy: 0, sell: 0, bpx: 0, spx: 0, last: 0 }, last = 0;
    return {
      cols, step,
      trade(t) { if (t.buy) { cur.buy += t.size; cur.bpx += t.price * t.size; } else { cur.sell += t.size; cur.spx += t.price * t.size; } cur.last = last = t.price; },
      take(b, now) {
        const a = Math.min(...b.asks.keys()), bd = Math.max(...b.bids.keys());
        const mid = isFinite(a) && isFinite(bd) ? (a + bd) / 2 : last;
        if (!mid) return null;
        const m = Math.round(mid / step), c = {
          t: now, mid, last: cur.last || last, asks: group(b.asks, step, m - span, m + span), bids: group(b.bids, step, m - span, m + span),
          buy: cur.buy, sell: cur.sell, bvw: cur.buy ? cur.bpx / cur.buy : 0, svw: cur.sell ? cur.spx / cur.sell : 0,
        };
        cols.push(c); if (cols.length > KEEP) cols.splice(0, cols.length - KEEP);
        cur = { buy: 0, sell: 0, bpx: 0, spx: 0, last: 0 };
        return c;
      },
    };
  }

  // Contrast 1–3: sizes up to the `lo` share of those on screen stay dark, from the `hi` share on full brightness,
  // the rest on a curve (gamma > 1 keeps the ordinary levels dim, so the walls stand out).
  const CT = [[0.4, 0.97, 1.2], [0.6, 0.985, 1.8], [0.75, 0.995, 2.6]];
  const shade = (v, lo, hi, g) => Math.min(1, Math.max(0, (v - lo) / (hi - lo))) ** g;
  // 64 colours per side, dark to the side's colour to nearly white at the biggest sizes (Flowsurface's look).
  const lut = (dark, mid, hot) => Array.from({ length: 64 }, (_, i) => {
    const t = i / 63, [a, b, u] = t < 0.7 ? [dark, mid, t / 0.7] : [mid, hot, (t - 0.7) / 0.3];
    return `rgba(${a.map((c, j) => Math.round(c + (b[j] - c) * u)).join(',')},${(0.3 + 0.7 * Math.min(1, t * 1.6)).toFixed(2)})`;
  });
  const LUT = { asks: lut([70, 12, 20], [242, 54, 69], [255, 200, 190]), bids: lut([6, 48, 40], [8, 170, 140], [190, 255, 230]) };
  // A high percentile of the sizes on screen: one huge wall doesn't turn the rest of the map black.
  function ref(vals, q = 0.97) { if (!vals.length) return 1; vals.sort((a, b) => a - b); return vals[Math.min(vals.length - 1, Math.floor(vals.length * q))] || 1; }

  // The chart on `host` for market `m` ({ id, dec, sym }); `st` keeps the slice length and grouping (st.dms, st.dgx).
  function view(host, m, st, save, font) {
    const el = document.createElement('div');
    el.className = 'depthv';
    el.innerHTML = '<canvas></canvas><div class="dh"><b></b><button type="button" class="ms"></button><button type="button" class="gx"></button><button type="button" class="ct" title="Contrast"></button></div>';
    host.append(el);
    const cv = el.querySelector('canvas'), x = cv.getContext('2d'), msB = el.querySelector('.ms'), gxB = el.querySelector('.gx'), ctB = el.querySelector('.ct');
    el.querySelector('b').textContent = `${m.sym} PERP`;
    const tick = 10 ** -m.dec, BG = getComputedStyle(host).backgroundColor || '#0f0f0f';
    el.style.background = BG;
    st.dms ||= 100; st.dgx ||= 5; st.dct ||= 2;
    let md, off = [], timer = 0, rowPx = 4, colW = 3, follow = true, center = 0, hover = null, book = null, raf = 0;
    const AX = 74, TAX = 22, VOL = 56; // price axis, time axis, volume strip (px); the live book takes up to 90

    function start() {
      off.forEach((f) => f()); clearInterval(timer);
      md = model(st.dgx * tick);
      msB.textContent = st.dms < 1000 ? `${st.dms}ms` : `${st.dms / 1000}s`; gxB.textContent = `${st.dgx}x`; ctB.textContent = `◐ ${st.dct}`;
      off = [LX.book(m.id, (b) => { book = b; }), LX.trades(m.id, (list, hist) => { if (!hist) for (const t of list) md.trade(t); })];
      timer = setInterval(() => { if (book?.at) { md.take(book, Date.now()); paint(); } }, st.dms);
    }
    const cycle = (list, k) => { st[k] = list[(list.indexOf(st[k]) + 1) % list.length]; save(); start(); };
    msB.onclick = () => cycle(MS, 'dms'); gxB.onclick = () => cycle(GX, 'dgx'); ctB.onclick = () => { st.dct = st.dct % 3 + 1; save(); ctB.textContent = `◐ ${st.dct}`; paint(); };

    const paint = () => { if (!raf) raf = requestAnimationFrame(draw); };
    function draw() {
      raf = 0;
      const dpr = devicePixelRatio || 1, W0 = el.clientWidth, H0 = el.clientHeight;
      if (!W0 || !H0) return;
      if (cv.width !== W0 * dpr || cv.height !== H0 * dpr) { cv.width = W0 * dpr; cv.height = H0 * dpr; }
      x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, W0, H0);
      const cols = md.cols, now = cols.at(-1);
      if (!now) return;
      const step = md.step, PW = W0 - AX, PH = H0 - TAX, PROF = Math.min(90, PW * 0.18), mapR = PW - PROF; // the map ends where the live book begins
      if (follow) center = now.last || now.mid;
      const y = (p) => PH / 2 - (p - center) / step * rowPx, rH = Math.max(1, rowPx);
      const n = Math.min(cols.length, Math.ceil(mapR / colW)), first = cols.length - n, cx = (i) => mapR - (cols.length - i) * colW;
      const rowsHalf = PH / rowPx / 2, lo = Math.round(center / step - rowsHalf) - 1, hi = Math.round(center / step + rowsHalf) + 1;

      // the map
      const sizes = [];
      for (let i = first; i < cols.length; i += 4) for (const s of ['asks', 'bids']) for (const [r, v] of cols[i][s]) if (r >= lo && r <= hi) sizes.push(v);
      const [qa, qb, gm] = CT[st.dct - 1] || CT[1], L = ref(sizes, qa), Hq = Math.max(ref(sizes, qb), L * 1.5);
      for (let i = first; i < cols.length; i++) {
        const c = cols[i], X = cx(i);
        for (const [s, lut] of [['asks', LUT.asks], ['bids', LUT.bids]]) for (const [r, v] of c[s]) {
          if (r < lo || r > hi) continue;
          x.fillStyle = lut[Math.round(shade(v, L, Hq, gm) * 63)];
          x.fillRect(X, y(r * step) - rH / 2, colW, rH);
        }
      }
      // the price path and the trade bubbles (area ∝ volume)
      let vmax = 0; for (let i = first; i < cols.length; i++) vmax = Math.max(vmax, cols[i].buy, cols[i].sell);
      x.strokeStyle = 'rgba(220,220,220,.55)'; x.lineWidth = 1; x.beginPath();
      for (let i = first; i < cols.length; i++) { const p = cols[i].last; if (!p) continue; const X = cx(i) + colW / 2; i === first ? x.moveTo(X, y(p)) : x.lineTo(X, y(p)); }
      x.stroke();
      for (let i = first; i < cols.length; i++) {
        const c = cols[i], X = cx(i) + colW / 2;
        for (const [v, p, rgb] of [[c.buy, c.bvw, GREEN], [c.sell, c.svw, RED]]) {
          if (!v || !vmax) continue;
          const r = Math.max(1.5, Math.sqrt(v / vmax) * 26);
          x.fillStyle = `rgba(${rgb},.85)`; x.beginPath(); x.arc(X, y(p), r, 0, 7); x.fill();
        }
      }
      // volume along the bottom
      for (let i = first; i < cols.length; i++) {
        const c = cols[i], X = cx(i);
        for (const [v, rgb] of [[c.buy, GREEN], [c.sell, RED]]) if (v) { const h = v / vmax * VOL; x.fillStyle = `rgba(${rgb},.9)`; x.fillRect(X + colW / 2 - 0.5, PH - h, 1, h); }
      }
      // the book now, on the right
      let bmax = 0; for (const s of ['asks', 'bids']) for (const [r, v] of now[s]) if (r >= lo && r <= hi) bmax = Math.max(bmax, v);
      x.fillStyle = BG; x.fillRect(mapR, 0, PROF, PH);
      for (const [s, rgb] of [['asks', RED], ['bids', GREEN]]) for (const [r, v] of now[s]) {
        if (r < lo || r > hi) continue;
        x.fillStyle = `rgba(${rgb},.8)`; x.fillRect(mapR + 2, y(r * step) - rH / 2, Math.max(1, v / bmax * (PROF - 6)), Math.max(1, rH - (rowPx > 3 ? 1 : 0)));
      }
      // axes
      x.font = `11px ${font}`; x.textBaseline = 'middle'; x.fillStyle = BG; x.fillRect(PW, 0, AX, H0); x.fillRect(0, PH, PW, TAX);
      x.fillStyle = '#b2b5be';
      const pStep = nice(step * 60 / rowPx);
      for (let p = Math.ceil((center - rowsHalf * step) / pStep) * pStep; p < center + rowsHalf * step; p += pStep) if (y(p) > 8 && y(p) < PH - 8) x.fillText(p.toFixed(m.dec), PW + 8, y(p));
      x.textBaseline = 'top';
      const tStep = Math.max(1, Math.round(110 / colW)); // a label every ~110 px
      for (let i = cols.length - 1; i >= first; i -= tStep) {
        const d = new Date(cols[i].t), s = `${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
        x.fillText(s, cx(i) - 14, PH + 5);
      }
      tag(now.last || now.mid, '#363a45', '#fff');
      // crosshair and what rests under it
      if (hover && hover.x < PW && hover.y < PH) {
        const p = Math.round((center + (PH / 2 - hover.y) / rowPx * step) / step) * step, i = cols.length - Math.ceil((mapR - hover.x) / colW);
        x.setLineDash([4, 4]); x.strokeStyle = '#9598a1'; x.beginPath(); x.moveTo(0, y(p)); x.lineTo(PW, y(p)); x.moveTo(hover.x, 0); x.lineTo(hover.x, PH); x.stroke(); x.setLineDash([]);
        tag(p, '#363a45', '#fff');
        const c = cols[i] ?? (hover.x >= mapR ? now : null), r = Math.round(p / step);
        if (c) {
          const ask = c.asks.get(r), bid = c.bids.get(r), d = new Date(c.t);
          const txt = [ask ? `ask ${f2(ask)}` : '', bid ? `bid ${f2(bid)}` : '', c.buy ? `bought ${f2(c.buy)}` : '', c.sell ? `sold ${f2(c.sell)}` : '', `${d.toLocaleTimeString([], { hour12: false })}.${String(d.getMilliseconds()).padStart(3, '0')}`].filter(Boolean).join('  ·  ');
          x.font = `12px ${font}`; const tw = x.measureText(txt).width, bx = Math.min(hover.x + 12, PW - tw - 16), by = Math.max(4, hover.y - 30);
          x.fillStyle = 'rgba(19,23,34,.92)'; x.fillRect(bx, by, tw + 12, 20); x.fillStyle = '#d1d4dc'; x.fillText(txt, bx + 6, by + 4);
        }
      }
      function tag(p, bg, fg) { const Y = y(p); x.fillStyle = bg; x.fillRect(PW, Y - 9, AX, 18); x.fillStyle = fg; x.textBaseline = 'middle'; x.fillText(p.toFixed(m.dec), PW + 8, Y); }
    }
    const f2 = (v) => (v >= 100 ? v.toFixed(0) : v >= 1 ? v.toFixed(2) : v.toPrecision(2));

    // wheel: zoom price (shift: time), drag: pan the price (stops following), double-click: follow again
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const k = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) colW = Math.min(16, Math.max(1, (e.deltaX || e.deltaY) < 0 ? colW * 1.15 : colW / 1.15));
      else rowPx = Math.min(24, Math.max(0.5, rowPx * k));
      paint();
    }, { passive: false });
    let drag = null;
    cv.addEventListener('pointerdown', (e) => { drag = { y: e.clientY, c: center }; cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointermove', (e) => {
      const r = cv.getBoundingClientRect(); hover = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (drag && Math.abs(e.clientY - drag.y) > 3) { follow = false; center = drag.c + (e.clientY - drag.y) / rowPx * md.step; }
      paint();
    });
    cv.addEventListener('pointerup', () => { drag = null; });
    cv.addEventListener('pointerleave', () => { hover = null; paint(); });
    cv.addEventListener('dblclick', () => { follow = true; paint(); });
    const ro = new ResizeObserver(paint); ro.observe(el);

    start();
    return { destroy() { off.forEach((f) => f()); clearInterval(timer); cancelAnimationFrame(raf); ro.disconnect(); el.remove(); } };
  }
  // 1, 2, 2.5 or 5 times a power of ten, at least v
  function nice(v) { const e = 10 ** Math.floor(Math.log10(v)); for (const k of [1, 2, 2.5, 5, 10]) if (k * e >= v) return k * e; return 10 * e; }

  return { group, model, ref, nice, shade, view };
})();
if (typeof module !== 'undefined') module.exports = DEPTH;
