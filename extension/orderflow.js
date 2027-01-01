// Order-flow layers for a chart window of the Bracket workspace (app.html), from Lighter's live trades:
//  fp     – footprint (ATAS settings): sell × buy per price row inside each candle, imbalances, maximum level, filters;
//           zoomed out, a tick where one side clearly took over; statistics and delta under the candles
//  vp     – volume profile (visible range or per day), POC, value area, naked POCs
//  liq    – liquidations as bubbles (size ~ USD), green = a short liquidated (forced buy), red = a long (forced sell)
//  absorb – absorption: a bubble at the price where one side hit the market hard and the candle closed against it
//  imbl   – imbalance levels: stacked imbalances as bands until the price trades through them
//  book   – DOM: the live order book as bars at the right edge (api.book, live only)
//  sig    – delta divergence: a new high with negative delta, a new low with positive delta
//  cvd / liqh / oi – strips drawn by pane.js from cvd(), liqHist(), oiSeries()
// Lighter keeps no history of any of this: what happened before the window opened comes from the collector on the
// server (server/flow.py). Drawn on two canvases around the chart: `under` (the profile) and `over` (the rest).
globalThis.OF = (() => {
  const nice = (x) => { const p = 10 ** Math.floor(Math.log10(x)), r = x / p; return (r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10) * p; };
  const short = (v) => v >= 1e6 ? `${+(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${+(v / 1e3).toFixed(1)}k` : v >= 100 ? v.toFixed(0) : v >= 1 ? +v.toFixed(1) + '' : v > 0 ? +v.toPrecision(2) + '' : '0';
  // A footprint cell's number in at most 4–5 characters: under 1 without the leading zero, dust as "·".
  const cell = (v) => v === 0 ? '0' : v < 0.005 ? '·' : v < 1 ? v.toFixed(2).slice(1) : short(v);
  const rgb = (hex) => String(hex).slice(1).match(/../g).map((h) => parseInt(h, 16)).join();
  const FONT = '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif';
  const usdText = (usd) => `$${usd >= 1e4 && usd < 1e6 ? Math.round(usd / 1e3) + 'k' : short(usd)}`;
  // Text readable over candles and other marks: a dark outline under it.
  const label = (c, text, x, y, col) => { c.lineWidth = 3; c.lineJoin = 'round'; c.strokeStyle = 'rgba(15,15,15,.75)'; c.strokeText(text, x, y); c.fillStyle = col; c.fillText(text, x, y); };
  // The footprint's inputs with their defaults; layers saved with the old modes (histogram, profile) keep their look.
  const FP = { mode: 'ba', shape: 'full', paint: 'vol', prop: 'bar', cut: 0, imb: 300, imbMin: 0, imbDiff: 0, imbZero: false, stack: 3,
    poc: true, maxBy: 'vol', ua: true, text: true, div: 1, textW: 52, filter: 'off', fval: 0, border: false, stats: true, delta: true };
  // Shapes with a bar per row: the numbers get a column of their own and the bar starts beside it.
  const SIDE = ['split', 'vprof', 'tprof', 'dprof'];
  const fpInputs = (q) => {
    const p = { ...FP, ...(q === true ? {} : q) };
    if (p.mode === 'hist') Object.assign(p, { mode: 'ba', shape: 'baprof' });
    if (p.mode === 'prof') Object.assign(p, { mode: 'vol', shape: 'vprof' });
    return p;
  };
  // What a footprint's colours are measured against: the busiest volume, trades, |delta| and side of these rows, or with
  // an upper cut-off the value the top `cut` % of rows reach (those all get the full colour).
  const refs = (rows, cut = 0) => {
    const top = (a) => { a = a.filter((v) => v > 0 && Number.isFinite(v)); if (!a.length) return 0; if (!(cut > 0)) return Math.max(...a); a.sort((x, z) => z - x); return a[Math.min(a.length - 1, Math.floor(a.length * cut / 100))]; };
    return { vol: top(rows.map((r) => r[0] + r[1])), n: top(rows.map((r) => r[2])), d: top(rows.map((r) => Math.abs(r[1] - r[0]))), side: top(rows.flatMap((r) => [r[0], r[1]])) };
  };
  const share = (val, ref) => (ref > 0 && Number.isFinite(val) ? Math.min(1, val / ref) : 0);
  // A cell the filter picks out (ATAS's Filters): over a volume, trades, bid or ask size, or a share of the busiest row.
  const filterHit = (p, [s, b, n], R) => {
    const v = +p.fval || 0;
    return { vol: s + b >= v, trades: n >= v, bid: s >= v, ask: b >= v, rvol: R.vol > 0 && s + b >= R.vol * v / 100, rtr: R.n > 0 && n >= R.n * v / 100 }[p.filter] && v > 0;
  };
  // Heatmap colours, cold to hot: navy, cyan, green, yellow, red. q 0–1 → "r,g,b".
  const RAMP = [[30, 60, 160], [0, 170, 200], [80, 200, 80], [250, 220, 50], [240, 60, 40]];
  const fpRamp = (q) => { const f = Math.min(0.9999, Math.max(0, q)) * (RAMP.length - 1), i = Math.floor(f), t = f - i; return RAMP[i].map((a, j) => Math.round(a + (RAMP[i + 1][j] - a) * t)).join(','); };
  const barAt = (bars, t) => { let lo = 0, hi = bars.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (bars[m][0] < t) lo = m + 1; else hi = m; } return bars[lo]?.[0] === t ? bars[lo] : null; };
  // shortcut: heatmap and footprint are kept for the newest 1500 candles, page them in and out if older history must show
  const KEEP = 1500;
  const IND_VP = globalThis.IND?.DEFS.vp.p || {};
  const trim = (map, n) => { if (map.size > n) for (const k of [...map.keys()].sort((a, b) => a - b).slice(0, map.size - n)) map.delete(k); };

  class Flow {
    constructor() { this.reset(60); }
    // key: the market. The same market on another timeframe keeps what only the live stream gives (no history to refill it).
    reset(sec, key) {
      this.sec = sec; this.step = 0; this.fp = new Map(); this.liqs = []; this.seen = new Set(); this.oi = new Map(); this.key = key; this.lv = new Map();
    }
    // Price rows: ~0.01 % of the price on a round number, never finer than the market's tick.
    setStep(mid, dec) { if (!this.step && mid > 0) this.step = Math.max(10 ** -dec, nice(mid * 1e-4)); }
    idx(p) { return Math.round(p / this.step); }
    // Returns the trades not seen before (ids are unique; the subscribe message repeats recent history).
    addTrades(list) {
      const fresh = [];
      for (const t of list) {
        if (this.seen.has(t.id)) continue;
        this.seen.add(t.id); fresh.push(t);
        if (!this.step) continue;
        const ts = Math.floor(t.t / 1000 / this.sec) * this.sec;
        let col = this.fp.get(ts);
        if (!col) this.fp.set(ts, col = new Map());
        const k = this.idx(t.price), cell = col.get(k) || [0, 0, 0];
        cell[t.buy ? 1 : 0] += t.size; cell[2] = (cell[2] ?? 0) + 1; col.set(k, cell); this.lv.delete(ts);
        if (t.liq) this.liqs.push({ t: t.t, price: t.price, usd: t.usd, buy: t.buy });
      }
      if (this.seen.size > 50000) this.seen = new Set([...this.seen].slice(-10000));
      if (this.liqs.length > 3000) this.liqs.splice(0, this.liqs.length - 3000);
      trim(this.fp, KEEP);
      return fresh;
    }
    // Open interest (M USD) at the end of each candle: the server's history, the running candle from the live number.
    oiSeries(bars, live) {
      if (live > 0 && bars.length) this.oi.set(bars.at(-1)[0], live / 1e6);
      return [bars.map((b) => this.oi.get(b[0]) ?? null)];
    }
    // History from the collector on the server (server/flow.py): the same layers for the candles before this window opened.
    // f = { t, p, buy, sell, n } traded size and trades per minute and price, l = liquidations, x.oi = open interest per candle.
    backfill(f, l, x = {}) {
      const col = (map, t) => { const ts = Math.floor(t / this.sec) * this.sec; let c = map.get(ts); if (!c) map.set(ts, c = new Map()); return c; };
      this.lv.clear();
      // A minute the server saw whole beats what the live stream has replayed of it.
      for (let i = 0; i < (f?.t?.length || 0); i++) {
        const c = col(this.fp, f.t[i]), k = this.idx(f.p[i]), cell = c.get(k) || [0, 0], n = f.n?.[i];
        c.set(k, [Math.max(cell[0], f.sell[i]), Math.max(cell[1], f.buy[i]), n != null ? Math.max(cell[2] || 0, n) : cell[2]]); // trades: null before the collector counted them
      }
      // Liquidations the server has and this window doesn't (the same one: its instant and price).
      const have = new Set(this.liqs.map((e) => `${e.t}:${e.price}`));
      for (let i = 0; i < (l?.ts?.length || 0); i++) if (!have.has(`${l.ts[i]}:${l.p[i]}`)) this.liqs.push({ t: l.ts[i], price: l.p[i], usd: l.usd[i], buy: l.buy[i] });
      this.liqs.sort((a, b) => a.t - b.t);
      for (let i = 0; i < (x.oi?.t?.length || 0); i++) this.oi.set(x.oi.t[i], x.oi.oi[i] / 1e6);
      trim(this.fp, KEEP);
    }
    // ---- clusters (ATAS-style footprint maths). A candle's footprint: Map row -> [sold, bought] (taker side, in the coin).
    // Rows merged g at a time (a zoomed-out chart).
    group(col, g) {
      if (g === 1) return col;
      const m = new Map();
      for (const [k, [s, b, n]] of col) { const r = Math.floor(k / g), v = m.get(r) || [0, 0, 0]; v[0] += s; v[1] += b; v[2] += n ?? NaN; m.set(r, v); } // trades: unknown if any part is
      return m;
    }
    // Diagonal imbalances, as ATAS counts them: buying in a row against selling one row lower, selling against buying one
    // row higher, `ratio` % or more (300 = 3×), at least `min` traded. Nothing on the other side counts only for a row at
    // least as busy as the candle's average row (else every thin edge row would light up). Map row -> { buy, sell }.
    imbalances(m, ratio, min = 0, diff = 0, zero = false) {
      const out = new Map();
      if (!(ratio > 0) || !m.size) return out;
      const q = ratio / 100; let vol = 0;
      for (const [, [s, b]] of m) vol += s + b;
      // diff: by at least that much; zero: nothing on the other side never counts (ATAS's Ignore Zero Values)
      const avg = vol / m.size, ok = (x, other) => x > 0 && x >= min && x - other >= diff && (other > 0 ? x >= q * other : !zero && x >= avg);
      for (const [r, [s, b]] of m) {
        const bi = ok(b, m.get(r - 1)?.[0] || 0), si = ok(s, m.get(r + 1)?.[1] || 0);
        if (bi || si) out.set(r, { buy: bi, sell: si });
      }
      return out;
    }
    // Stacked imbalances: `n` or more rows in a row with an imbalance of the same side. [{ lo, hi, buy }] in rows.
    stacks(imb, n) {
      const out = [];
      if (!(n > 0)) return out;
      for (const side of ['buy', 'sell']) {
        const rs = [...imb].filter(([, v]) => v[side]).map(([r]) => r).sort((a, b) => a - b);
        for (let i = 1, a = 0; i <= rs.length; i++) if (i === rs.length || rs[i] !== rs[i - 1] + 1) { if (i - a >= n) out.push({ lo: rs[a], hi: rs[i - 1], buy: side === 'buy' }); a = i; }
      }
      return out;
    }
    // The stacked imbalances of every candle kept, with what the winning side traded in them: [{ t, lo, hi, buy, vol }].
    // Worked out once per candle; a trade in it (addTrades), history (backfill) or other inputs start it again.
    levels({ imb, imbMin, stack }) {
      const key = `${imb}:${imbMin}:${stack}`, out = [];
      if (key !== this.lvKey) { this.lvKey = key; this.lv.clear(); }
      for (const [t, col] of this.fp) {
        let z = this.lv.get(t);
        if (!z) this.lv.set(t, z = this.stacks(this.imbalances(col, imb, imbMin), stack).map((q) => {
          let vol = 0; for (let r = q.lo; r <= q.hi; r++) vol += col.get(r)[q.buy ? 1 : 0];
          return { t, ...q, vol };
        }));
        out.push(...z);
      }
      trim(this.lv, KEEP);
      return out;
    }
    // High-volume nodes of a profile: the tops of its smoothed shape, the busiest within 5 % of the range either way and
    // at least `pct` % of the highest top. Returns rows.
    nodes(m, pct = 50) {
      const ks = [...m.keys()].sort((a, b) => a - b);
      if (ks.length < 5) return [];
      const lo = ks[0], n = ks.at(-1) - lo + 1, w = Math.max(1, Math.round(n / 60)), gap = Math.max(2, Math.round(n / 20)), s = [];
      for (let i = 0; i < n; i++) { let q = 0; for (let j = i - w; j <= i + w; j++) { const r = m.get(lo + j); if (r) q += r[0] + r[1]; } s.push(q); }
      const top = s.reduce((a, b) => Math.max(a, b), 0);
      return s.flatMap((v, i) => {
        if (!(v > 0) || v < top * pct / 100) return [];
        for (let j = Math.max(0, i - gap); j <= Math.min(n - 1, i + gap); j++) if (s[j] > v || (s[j] === v && j < i)) return [];
        return [lo + i];
      });
    }
    // Point of control and value area of a profile (Map row -> [sold, bought]): from the busiest row outwards, always to
    // the busier neighbour, until `pct` % of the volume is inside. Rows: { poc, vah, val }.
    valueArea(m, pct = 70) {
      const ks = [...m.keys()].sort((a, b) => a - b), v = (k) => { const x = m.get(k); return x[0] + x[1]; };
      if (!ks.length) return null;
      let tot = 0, pi = 0;
      ks.forEach((k, i) => { tot += v(k); if (v(k) > v(ks[pi])) pi = i; });
      let lo = pi, hi = pi, sum = v(ks[pi]);
      while (sum < tot * pct / 100 && (lo > 0 || hi < ks.length - 1)) {
        const dn = lo > 0 ? v(ks[lo - 1]) : -1, up = hi < ks.length - 1 ? v(ks[hi + 1]) : -1;
        sum += up >= dn ? v(ks[++hi]) : v(ks[--lo]);
      }
      return { poc: ks[pi], vah: ks[hi], val: ks[lo] };
    }
    // Per candle (aligned with the bars, null without a footprint): volume, buying, selling, delta, delta %.
    candleStats(bars) {
      return bars.map((b) => {
        const col = this.fp.get(b[0]);
        if (!col) return null;
        let s = 0, bu = 0; for (const [, v] of col) { s += v[0]; bu += v[1]; }
        return { vol: s + bu, buy: bu, sell: s, delta: bu - s, dpct: s + bu ? (bu - s) / (s + bu) * 100 : 0 };
      });
    }
    // Cumulative delta as candles [open, high, low, close], aligned with the bars; from 0 at each UTC day (reset 'day') or
    // from the first candle with a footprint. shortcut: high / low are the candle's open and close (the footprint keeps no
    // order of the trades inside a candle), keep the running extremes per candle if wicks are wanted.
    cvd(bars, reset = 'day') {
      const o = [], h = [], l = [], c = [];
      let run = null, day = null;
      for (const st of this.candleStats(bars).map((x, i) => [x, bars[i][0]])) {
        const [x, t] = st, d0 = Math.floor(t / 86400);
        if (!x) { o.push(null); h.push(null); l.push(null); c.push(null); continue; }
        if (run == null || (reset === 'day' && d0 !== day)) run = 0;
        day = d0; o.push(run); run += x.delta; c.push(run); h.push(Math.max(o.at(-1), run)); l.push(Math.min(o.at(-1), run));
      }
      return [o, h, l, c];
    }
    // USD liquidated per candle: [shorts (positive), longs (negative)], aligned with the bars, null where none.
    liqHist(bars) {
      const m = new Map();
      for (const q of this.liqs) { const ts = Math.floor(q.t / 1000 / this.sec) * this.sec, v = m.get(ts) || [0, 0]; v[q.buy ? 0 : 1] += q.usd; m.set(ts, v); }
      return [bars.map((b) => m.get(b[0])?.[0] || null), bars.map((b) => { const v = m.get(b[0])?.[1]; return v ? -v : null; })];
    }
    // api: { x(t), y(price), spacing, W, H, ref (a price on screen), bars, col } – the plot area in CSS px, x/y null when
    // off the chart. col = the layers' colours as set in their settings: col.fp.up.color, col.liq.up.color, … (IND.style).
    // on = the visible layers, each with its inputs: on.fp.mode, on.vp.range, … (true for one that has none).
    draw(ux, ox, api, on) {
      const { y, W, H, ref } = api, step = this.step;
      if (!step || !(ref > 0)) return;
      // v: the view every layer draws into. rowPx = px per price row at this zoom.
      const v = { ...api, on, step, rowPx: Math.abs(y(ref) - y(ref + step)) || 0.01, half: Math.max(1, api.spacing / 2),
        c: (type, k) => rgb(api.col[type][k].color) }; // "r,g,b" of a layer's colour
      v.bookW = on.book ? W * (on.book.width || 12) / 100 : 0; // the DOM's place at the right edge: the profile stands beside it
      ux.save(); ux.beginPath(); ux.rect(0, 0, W, H); ux.clip();
      if (on.book && api.book) this.drawBook(ux, v);
      if (on.vp) this.drawProfile(ux, v);
      ux.restore();
      ox.save(); ox.beginPath(); ox.rect(0, 0, W, H); ox.clip(); this.underH = 0;
      if (on.imbl) this.drawStacks(ox, v, this.levels(on.imbl).map((z) => ({ ...z, cx: v.x(z.t) })).filter((z) => z.cx != null), v.c('imbl', 'up'), v.c('imbl', 'down'));
      if (on.fp) this.drawFp(ox, v);
      if (on.absorb) this.drawAbsorb(ox, v);
      if (on.sig) this.drawSignals(ox, v);
      if (on.liq) this.drawLiqs(ox, v);
      ox.restore();
    }
    // What a footprint cell is painted with: the row's colour by the scheme and shape, the filter's highlight, the grid.
    // o: the row (s, b, n), its box (cx, x0, cw, top, h, half), the inputs p, the references R / all, the colours C.
    fpCell(ox, o) {
      const { r, s, b, n, cx, x0, cw, top, h, half, p, R, all, C } = o, { buy, sell, cellC, filtC, txt } = C, rv = s + b, rd = b - s;
      // the colour of this row by the scheme (a share 0–1 of the busiest row)
      const heat = (q) => `rgba(${fpRamp(q)},${(0.25 + 0.7 * q).toFixed(3)})`;
      const tint = {
        vol: () => `rgba(${cellC},${(0.06 + 0.6 * share(rv, R.vol)).toFixed(3)})`,
        trades: () => `rgba(${cellC},${(0.06 + 0.6 * share(n, R.n)).toFixed(3)})`,
        delta: () => `rgba(${rd >= 0 ? buy : sell},${(0.05 + 0.55 * share(Math.abs(rd), R.d)).toFixed(3)})`,
        hvol: () => heat(share(rv, R.vol)), htr: () => heat(share(n, R.n)), hdelta: () => heat(share(Math.abs(rd), R.d)),
        solid: () => `rgba(${cellC},.3)`,
      }[p.paint];
      const halves = p.paint === 'ba'; // Bid/Ask volume proportion: each half by its own side
      const fillHalves = (x1, w1) => {
        ox.fillStyle = `rgba(${sell},${(0.06 + 0.6 * share(s, R.side)).toFixed(3)})`; ox.fillRect(x1, top, w1 / 2, h);
        ox.fillStyle = `rgba(${buy},${(0.06 + 0.6 * share(b, R.side)).toFixed(3)})`; ox.fillRect(x1 + w1 / 2, top, w1 / 2, h);
      };
      if (SIDE.includes(p.shape)) { // the numbers' column (nx, nw), then a bar: volume, trades or |delta|
        const { nx, nw, im } = o, px = nx + nw / 2, room = x0 + cw - px, bh = Math.max(1, h - (h > 8 ? 2 : 0));
        const [val, ref] = p.shape === 'tprof' ? [n, R.n] : p.shape === 'dprof' ? [Math.abs(rd), R.d] : [rv, R.vol], w1 = room * share(val, ref);
        if (nw && p.filter !== 'off' && filterHit(p, r, all || R)) { ox.fillStyle = `rgba(${filtC},.6)`; ox.fillRect(nx - nw / 2, top, nw, h); }
        if (nw && im?.sell) { ox.fillStyle = `rgba(${sell},.5)`; ox.fillRect(nx - nw / 2, top, nw / 2, h); }
        if (nw && im?.buy) { ox.fillStyle = `rgba(${buy},.5)`; ox.fillRect(nx, top, nw / 2, h); }
        if (halves && p.shape === 'vprof') return fillHalves(px, w1);
        ox.fillStyle = p.shape === 'split' || p.shape === 'dprof' ? `rgba(${rd >= 0 ? buy : sell},.85)` : tint ? tint().replace(/,[\d.]+\)$/, ',.7)') : `rgba(${cellC},.7)`;
        ox.fillRect(px, top + (h - bh) / 2, w1, bh);
      } else if (p.filter !== 'off' && filterHit(p, r, all || R)) { ox.fillStyle = `rgba(${filtC},.6)`; ox.fillRect(x0, top, cw, h); }
      else if (p.shape === 'full') { if (halves) fillHalves(x0, cw); else if (tint) { ox.fillStyle = tint(); ox.fillRect(x0, top, cw, h); } }
      else if (p.shape === 'ladder') { // only the side that won the row, in its own column
        ox.fillStyle = `rgba(${rd >= 0 ? buy : sell},${(0.1 + 0.6 * share(Math.abs(rd), R.d)).toFixed(3)})`;
        ox.fillRect(rd >= 0 ? cx : x0, top, cw / 2, h);
      } else if (p.shape === 'baprof') { // selling to the left of the middle, buying to the right
        const q = (half - 2) / (R.side || 1);
        ox.fillStyle = `rgba(${sell},.55)`; ox.fillRect(cx - Math.min(s * q, half - 2), top + 1, Math.min(s * q, half - 2), h - 2);
        ox.fillStyle = `rgba(${buy},.55)`; ox.fillRect(cx, top + 1, Math.min(b * q, half - 2), h - 2);
      }
      if (p.border) { ox.strokeStyle = `rgba(${txt},.12)`; ox.lineWidth = 1; ox.strokeRect(x0 + 0.5, top + 0.5, cw - 1, h - 1); }
    }
    // What a footprint cell says (Content): one number, or two around the middle; an imbalance in bold in its side's colour.
    fpText(ox, { s, b, n, nx: cx, fs, yy, im, p, C }) {
      const { txt } = C, rv = s + b, rd = b - s, side = SIDE.includes(p.shape);
      const [buy, sell] = side && im ? ['255,255,255', '255,255,255'] : [C.buy, C.sell]; // white on the imbalance's own background
      const fmt = (v) => cell(v / (p.div || 1)), sgn = (d) => `${d >= 0 ? '+' : '−'}${fmt(Math.abs(d))}`;
      const bold = (on) => { ox.font = `${on ? 700 : 500} ${fs}px ${FONT}`; };
      const pair = (l, lc, lb, r2, rc, rb) => {
        bold(lb); ox.textAlign = 'right'; ox.fillStyle = lc; ox.fillText(l, cx - 4, yy);
        bold(rb); ox.textAlign = 'left'; ox.fillStyle = rc; ox.fillText(r2, cx + 4, yy);
        if (side) return;
        bold(false); ox.textAlign = 'center'; ox.fillStyle = `rgba(${txt},.35)`; ox.fillText(p.mode === 'ba' ? '×' : '|', cx, yy);
      };
      const plain = `rgba(${txt},.85)`, imc = im ? `rgb(${im.buy ? buy : sell})` : `rgb(${txt})`, dc = `rgb(${rd >= 0 ? buy : sell})`;
      const nt = Number.isFinite(n) ? fmt(n) : '–';
      if (p.mode === 'ba') pair(fmt(s), im?.sell ? `rgb(${sell})` : plain, im?.sell, fmt(b), im?.buy ? `rgb(${buy})` : plain, im?.buy);
      else if (p.mode === 'vt') pair(fmt(rv), imc, !!im, nt, plain, false);
      else if (p.mode === 'vd') pair(fmt(rv), imc, !!im, sgn(rd), dc, false);
      else {
        const [str, col2] = p.mode === 'delta' ? [sgn(rd), dc] : p.mode === 'trades' ? [nt, imc] : [fmt(rv), imc];
        bold(!!im); ox.textAlign = 'center'; ox.fillStyle = col2; ox.fillText(str, cx, yy);
      }
    }
    // Under each candle (Basis, Klustra): volume, delta, and with room delta % and the imbalances of each side.
    fpSums(ox, under, { y, spacing, half, bars }, { h, bottom, C: { buy, sell, txt } }) {
      for (const [cx, t, vol, d, imb] of under) {
        const b = barAt(bars, t), y0 = b && y(b[3]), y1 = b && y(b[2]);
        if (y0 == null || y1 == null) continue;
        let ib = 0, is = 0; for (const [, im] of imb) { if (im.buy) ib++; if (im.sell) is++; }
        const rows = [[short(vol), `rgb(${txt})`], [`${d >= 0 ? '+' : '−'}${short(Math.abs(d))}`, `rgb(${d >= 0 ? buy : sell})`]];
        if (spacing >= 64 && vol) rows.push([`${d >= 0 ? '+' : '−'}${Math.round(Math.abs(d) / vol * 100)}%${ib ? ` ${ib}↑` : ''}${is ? ` ${is}↓` : ''}`, `rgba(${txt},.6)`]);
        const bh = rows.length * 12 + 2, top = y0 + h / 2 + 6 + bh - 6 <= bottom ? y0 + h / 2 + 6 : y1 - h / 2 - bh; // under the candle, or over it near the bottom
        ox.fillStyle = 'rgba(15,15,15,.6)'; ox.fillRect(cx - half + 3, top - 6, half * 2 - 6, bh);
        rows.forEach(([s, col], i) => { ox.fillStyle = col; ox.fillText(s, cx, top + i * 12); });
      }
    }
    // Footprint, ATAS style (inputs in on.fp, the same groups as ATAS's footprint settings):
    //  Content – what a cell says: Bid × Ask (sold × bought), Volume, Trades, Volume and Trades, Volume and Delta, Delta.
    //  Mode – its shape: the full row, or a bar per row (Bid/Ask, Volume, Trades or Delta profile), or a Bid/Ask ladder,
    //    or split: a volume bar per row coloured by its delta. Bars stand beside the numbers, never under them.
    //  Color scheme – what colours it: volume, trades or bid/ask proportion, delta, a heatmap by volume / trades / delta,
    //    solid; against the busiest row of the candle or of the screen, the top `cut` % at full strength.
    //  Diagonal imbalances in bold in their side's colour, the maximum level framed, cells over a filter highlighted.
    // Zoomed out (no room for cells): a tick at each imbalance row of at least average volume, a dash at the maximum level.
    // Stacked imbalances run to the right until a later candle trades through them. The candle's delta along the bottom.
    drawFp(ox, v) {
      const { x, y, spacing, W, H, step, rowPx, half, c, bars } = v, p = fpInputs(v.on.fp);
      const buy = c('fp', 'up'), sell = c('fp', 'down'), cellC = c('fp', 'cell'), pocC = c('fp', 'poc'), txt = c('fp', 'text'), C = { buy, sell, cellC, txt, filtC: c('fp', 'filter') };
      const two = ['ba', 'vt', 'vd'].includes(p.mode), cells = spacing >= 14, side = cells && SIDE.includes(p.shape);
      const words = cells && p.text && p.mode !== 'none' && spacing >= (side ? p.textW * 1.5 : p.textW * (two ? 1 : 0.65) + 14); // 14: the gap and the candle's strip
      const g = Math.max(1, Math.ceil((words ? 13 : 3) / Math.max(rowPx, 0.01))), h = Math.max(2, rowPx * g - 1); // rows merged to a readable height
      // The column: as wide as the candle, which is drawn here too (a strip of sw px at its left edge), then the cells (cw).
      const colW = Math.max(1, half * 2 - (cells ? spacing >= 40 ? 6 : 2 : 2)), sw = cells ? (spacing >= 40 ? 8 : 4) : 0, cw = colW - sw;
      const fs = Math.max(10, Math.min(13, Math.floor(Math.min(h * 0.7, cw * (side ? 0.65 : 1) / 5.6)))), nw = side && words ? fs * 5.6 : 0; // the numbers grow with the rows
      const bottom = H - (p.delta === false ? 0 : 16), under = [], cols = [], stacks = [];
      const N = (r) => r[2] ?? NaN; // trades in a row: unknown for minutes the collector saw before it counted them
      // pass 1: the candles on screen, their rows merged, and what the colours are measured against
      const seen = [];
      for (const [t, col] of this.fp) {
        const cx = x(t);
        if (cx == null || cx < -half || cx > W + half) continue;
        const m = this.group(col, g), rows = [...m.values()];
        seen.push({ t, cx, col, m, ref: refs(rows, p.cut) });
      }
      const all = p.prop === 'visible' ? refs(seen.flatMap((s) => [...s.m.values()]), p.cut) : null;
      let dmax = 0;
      ox.font = `500 10px ${FONT}`; ox.textBaseline = 'middle';
      for (const { t, cx, col, m, ref: own } of seen) {
        const R = all || own, imb = this.imbalances(m, p.imb, p.imbMin, p.imbDiff, p.imbZero);
        let d = 0, vol = 0, best = -Infinity, pocR = null;
        const metric = { vol: (r) => r[0] + r[1], trades: N, bid: (r) => r[0], ask: (r) => r[1], nd: (r) => r[0] - r[1], pd: (r) => r[1] - r[0] }[p.maxBy] || ((r) => r[0] + r[1]);
        for (const [rw, r] of m) { d += r[1] - r[0]; vol += r[0] + r[1]; const q = metric(r); if (q > best) { best = q; pocR = rw; } }
        cols.push([cx, d]); dmax = Math.max(dmax, Math.abs(d));
        if (cells && p.stats !== false) under.push([cx, t, vol, d, imb]);
        if (p.stack > 0) for (const z of this.stacks(g === 1 ? imb : this.imbalances(col, p.imb, p.imbMin, p.imbDiff, p.imbZero), p.stack)) stacks.push({ t, cx, ...z }); // in the market's own rows at any zoom
        const xc = cx - colW / 2, x0 = xc + sw, avg = vol / m.size;
        const mid = x0 + cw / 2, nx = side ? x0 + nw / 2 : mid, bw = side ? nw : cw; // the numbers' middle; frames go around them
        const frame = (top) => { ox.lineWidth = 1.5; ox.strokeStyle = `rgb(${pocC})`; ox.strokeRect(x0 + 0.75, top + 0.75, bw - 1.5, h - 1.5); };
        if (cells) this.fpCandle(ox, v, t, xc, colW, sw, buy, sell);
        const edges = new Set();
        if (nw && p.shape === 'split' && p.ua !== false) for (const k of [Math.max(...col.keys()), Math.min(...col.keys())]) if (col.get(k)[0] > 0 && col.get(k)[1] > 0) edges.add(Math.floor(k / g));
        for (const [rw, r] of m) {
          const [s, b] = r, n = N(r), rv = s + b, rd = b - s, yy = y(((rw + 0.5) * g - 0.5) * step); // row k holds the prices around k × step
          if (yy == null || yy < -h || yy > bottom) continue;
          const im = imb.get(rw), top = yy - h / 2;
          if (!cells) {
            if (im && rv >= avg) { ox.fillStyle = `rgba(${im.buy ? buy : sell},.9)`; ox.fillRect(im.buy ? cx : cx - half, top, Math.max(1.5, half), h); }
            if (p.poc !== false && rw === pocR) { ox.fillStyle = `rgb(${pocC})`; ox.fillRect(cx - half, yy - 1, half * 2, 2); }
            continue;
          }
          const o = { r, s, b, n, cx: mid, x0, cw, top, h, half: cw / 2, yy, im, p, R, all, C, nx, nw, fs };
          this.fpCell(ox, o);
          if (words) this.fpText(ox, o);
          if (bw && ((p.poc !== false && rw === pocR) || edges.has(rw))) frame(top);
        }
      }
      ox.font = `500 10px ${FONT}`; ox.textAlign = 'center';
      if (!v.on.imbl) this.drawStacks(ox, v, stacks, buy, sell); // else the Imbalance levels layer has them
      this.underH = under.length ? h / 2 + 4 + (spacing >= 64 ? 3 : 2) * 12 : 0; // signals below a candle go under this block
      this.fpSums(ox, under, v, { h, bottom, C });
      if (cells && g > 1 && p.stats !== false) { ox.textAlign = 'right'; ox.fillStyle = `rgba(${txt},.5)`; ox.fillText(`Rows merged ×${g} to fit the figures`, W - 8, bottom - 8); ox.textAlign = 'center'; } // right: the empty space after the last candle
      if (p.delta === false) return;
      for (const [cx, d] of cols) { // delta: a bar at any zoom, its number when there's room
        const bh = dmax ? Math.max(1, 12 * Math.abs(d) / dmax) : 0;
        ox.fillStyle = `rgba(${d >= 0 ? buy : sell},.8)`;
        ox.fillRect(cx - half * 0.7, H - bh, half * 1.4, bh);
        if (cells && p.stats === false) ox.fillText(`Δ${d >= 0 ? '+' : '−'}${short(Math.abs(d))}`, cx, H - 20); // else it is in the block under the candle
      }
    }
    // The candle under the cells, exactly as wide as they are: a faint body and, at its left edge, a thin candle with its
    // wick, clear of the numbers (pane.js makes the chart's own transparent).
    fpCandle(ox, { y, bars }, t, x0, w, sw, buy, sell) {
      const b = barAt(bars, t);
      if (!b) return;
      const [, o, hi, lo, c] = b, yh = y(hi), yl = y(lo), y1 = Math.min(y(o), y(c)), y2 = Math.max(y(o), y(c));
      const col = c >= o ? buy : sell, bw = sw - 3, bh = Math.max(1, y2 - y1);
      ox.fillStyle = `rgba(${col},.1)`; ox.fillRect(x0, y1, w, bh);
      ox.fillStyle = `rgb(${col})`; ox.fillRect(x0 + (bw - 1) / 2, yh, 1, yl - yh); ox.fillRect(x0, y1, bw, bh);
    }
    // A band over the rows of each stacked imbalance, from its candle's right edge until the left edge of a later one that reaches its middle
    // (or the right edge of the chart, if none has). With its volume known, "rows× | volume" stands at the band's end.
    drawStacks(ox, { x, y, W, H, half, bars, bookW }, stacks, buy, sell) {
      const tags = [];
      for (const z of stacks) {
        const y1 = y((z.hi + 0.5) * this.step), y2 = y((z.lo - 0.5) * this.step), mid = (z.lo + z.hi) / 2 * this.step;
        if (y1 == null || y2 == null) continue;
        let i = bars.findIndex((b) => b[0] > z.t), x1 = W;
        for (; i >= 0 && i < bars.length; i++) if (bars[i][3] <= mid && bars[i][2] >= mid) { x1 = (x(bars[i][0]) ?? W + half) - half; break; }
        const x0 = z.cx + half, col = z.buy ? buy : sell;
        if (x1 < 0 || x0 > W) continue;
        ox.fillStyle = `rgba(${col},.12)`; ox.fillRect(x0, Math.min(y1, y2), Math.max(2, x1 - x0), Math.abs(y2 - y1));
        ox.fillStyle = `rgba(${col},.9)`; ox.fillRect(x0, Math.min(y1, y2), 2, Math.abs(y2 - y1));
        if (z.vol) tags.push([`${z.hi - z.lo + 1}× | ${short(z.vol)}`, Math.min(x1, W - bookW) - 4, (y1 + y2) / 2, x0, col]);
      }
      ox.font = `600 10px ${FONT}`; ox.textAlign = 'right'; ox.textBaseline = 'middle';
      const put = [];
      for (const [text, tx, ty, x0, col] of tags.reverse()) { // the newest first: it keeps its label where two would overlap
        const tw = ox.measureText(text).width;
        if (tx - tw < x0 + 4 || ty < 0 || ty > H || put.some(([px, py, pw]) => Math.abs(py - ty) < 12 && tx > px - pw && tx - tw < px)) continue;
        put.push([tx, ty, tw]); label(ox, text, tx, ty, `rgb(${col})`);
      }
    }
    // DOM: what rests in the book at each price as bars from the right edge, asks and bids in their colours, against the
    // biggest level on screen. As the book is now; a feed that has gone quiet draws nothing (pane.js passes no book).
    drawBook(ux, { y, W, H, step, rowPx, c, book, bookW }) {
      const g = Math.max(1, Math.ceil(2 / Math.max(rowPx, 0.01))), hh = Math.max(1, rowPx * g - (rowPx * g > 3 ? 1 : 0)), rows = [];
      let max = 0;
      for (const [side, k] of [['asks', 'down'], ['bids', 'up']]) {
        const m = new Map();
        for (const [p, s] of book[side]) { const r = Math.floor(this.idx(p) / g); m.set(r, (m.get(r) || 0) + s); }
        for (const [r, s] of m) { const yy = y(((r + 0.5) * g - 0.5) * step); if (yy == null || yy < 0 || yy > H) continue; rows.push([yy, s, k]); max = Math.max(max, s); }
      }
      for (const [yy, s, k] of rows) { const w = Math.max(2, bookW * s / max); ux.fillStyle = `rgba(${c('book', k)},.75)`; ux.fillRect(W - w, yy - hh / 2, w, hh); }
    }
    // Volume profile behind the candles: of the candles on screen (anchored to the right edge, or to the DOM there) or of each UTC day (from
    // the day's first candle). Rows in the value area brighter; POC a solid line, VAH / VAL thin ones; a day's POC that no
    // later candle has traded through stays as a dashed "naked POC" to the right edge.
    drawProfile(ux, v) {
      const { x, y, W, H, step, rowPx, half, c, bars, bookW } = v, p = v.on.vp === true ? IND_VP : { ...IND_VP, ...v.on.vp };
      const g = Math.max(1, Math.ceil(2 / Math.max(rowPx, 0.01))), groups = new Map();
      for (const [t, col] of this.fp) {
        const cx = x(t), seen = cx != null && cx >= -half && cx <= W + half;
        if (p.range !== 'day' && !seen) continue;
        const key = p.range === 'day' ? Math.floor(t / 86400) : 0;
        let gr = groups.get(key);
        if (!gr) groups.set(key, gr = { m: new Map(), x0: Infinity, x1: -Infinity, t1: 0 });
        for (const [k, [s, b]] of col) { const r = Math.floor(k / g), q = gr.m.get(r) || [0, 0]; q[0] += s; q[1] += b; gr.m.set(r, q); }
        if (cx != null) { gr.x0 = Math.min(gr.x0, cx - half); gr.x1 = Math.max(gr.x1, cx + half); }
        gr.t1 = Math.max(gr.t1, t);
      }
      const hh = Math.max(1, rowPx * g - (rowPx * g > 3 ? 1 : 0)), keys = [...groups.keys()].sort((a, b) => a - b);
      ux.font = `600 10px ${FONT}`; ux.textBaseline = 'middle';
      for (const key of keys) {
        const gr = groups.get(key), va = this.valueArea(gr.m, p.va);
        if (!va) continue;
        const price = (r) => ((r + 0.5) * g - 0.5) * step, py = (r) => y(price(r)), pocPrice = price(va.poc);
        if (p.range === 'day' && p.naked && key !== keys.at(-1)) { // untouched since its day ended?
          const after = bars.filter((b) => b[0] > gr.t1);
          if (after.length && !after.some((b) => b[3] <= pocPrice && b[2] >= pocPrice)) {
            const yy = y(pocPrice), x0 = Math.max(0, gr.x1);
            if (yy != null && yy >= 0 && yy <= H && x0 < W) {
              ux.setLineDash([4, 3]); ux.lineWidth = 1; ux.strokeStyle = `rgba(${c('vp', 'poc')},.8)`;
              ux.beginPath(); ux.moveTo(x0, yy); ux.lineTo(W, yy); ux.stroke(); ux.setLineDash([]);
              ux.textAlign = 'right'; label(ux, 'nPOC', W - 4, yy - 7, `rgb(${c('vp', 'poc')})`);
            }
          }
        }
        let width, left, fromRight = p.range !== 'day';
        if (fromRight) { width = W * p.width / 100; left = W - bookW - width; }
        else { if (!(gr.x1 > 0 && gr.x0 < W)) continue; left = gr.x0; width = (gr.x1 - gr.x0) * p.width / 100; }
        let max = 0;
        for (const [, [s, b]] of gr.m) max = Math.max(max, p.kind === 'delta' ? Math.abs(b - s) : s + b);
        if (!max) continue;
        for (const [r, [s, b]] of gr.m) {
          const yy = py(r);
          if (yy == null || yy < -hh || yy > H + hh) continue;
          const inVa = r >= va.val && r <= va.vah, a = inVa ? 0.6 : 0.28, bar = (x0, w, col) => { ux.fillStyle = `rgba(${col},${a})`; ux.fillRect(fromRight ? left + width - x0 - w : left + x0, yy - hh / 2, w, hh); };
          if (p.kind === 'delta') bar(0, width * Math.abs(b - s) / max, c('vp', b >= s ? 'up' : 'down'));
          else if (p.kind === 'vol') bar(0, width * (s + b) / max, c('vp', inVa ? 'va' : 'vol'));
          else { const ws = width * s / max; bar(0, ws, c('vp', 'down')); bar(ws, width * b / max, c('vp', 'up')); }
        }
        if (p.hvn) for (const r of this.nodes(gr.m, p.hvnMin)) { // across the candles the profile is made of; the POC has its own line
          const yy = py(r), x0 = Math.max(0, gr.x0), x1 = fromRight ? left + width : Math.min(W, gr.x1);
          if (yy == null || yy < 0 || yy > H || Math.abs(yy - py(va.poc)) < 10) continue;
          ux.fillStyle = `rgba(${c('vp', 'hvn')},.55)`; ux.fillRect(x0, yy - 0.5, x1 - x0, 1);
          ux.textAlign = 'left'; label(ux, 'HVN', left + 4, yy - 7, `rgb(${c('vp', 'hvn')})`);
        }
        const line = (r, col, w) => { const yy = py(r); if (yy == null) return; ux.fillStyle = col; ux.fillRect(left, yy - w / 2, width, w); return yy; };
        line(va.vah, `rgba(${c('vp', 'edge')},.8)`, 1); line(va.val, `rgba(${c('vp', 'edge')},.8)`, 1);
        const yp = line(va.poc, `rgb(${c('vp', 'poc')})`, 2);
        if (fromRight && yp != null) { ux.textAlign = 'left'; label(ux, 'POC', left + 4, yp - 8, `rgb(${c('vp', 'poc')})`); }
      }
    }
    // Absorption: a busy candle (`heavy` times the average volume on screen) where one side hit the market clearly harder
    // (by a quarter of the candle's volume or more) and the price still closed against it: resting orders took it all.
    // Returns [x, price row, what that side traded in its busiest row, buying (true) or selling was absorbed].
    absorbed({ x, W, half, bars }, heavy = 1.5) {
      const cols = [], out = []; let sum = 0;
      for (const [t, col] of this.fp) {
        const cx = x(t);
        if (cx == null || cx < -half || cx > W + half) continue;
        let sell = 0, buy = 0; for (const [, v] of col) { sell += v[0]; buy += v[1]; }
        cols.push([t, cx, col, sell, buy]); sum += sell + buy;
      }
      for (const [t, cx, col, sell, buy] of cols) {
        const b = barAt(bars, t), d = buy - sell, side = d > 0 ? 1 : 0;
        if (!b || sell + buy < sum / cols.length * heavy || Math.abs(d) < (sell + buy) * 0.25 || (d > 0 ? b[4] > b[1] : b[4] < b[1])) continue;
        let k = null, top = 0; for (const [row, v] of col) if (v[side] > top) { top = v[side]; k = row; }
        out.push([cx, k, top, d > 0]);
      }
      return out;
    }
    // Delta divergence per candle: a new high (over the last `look` candles) where sellers were ahead, a new low where
    // buyers were: the move wasn't carried by market orders. bars: [t, o, h, l, c, …]. Returns [{ t, k: 'D', bull }].
    signals(bars, p = {}) {
      const look = p.look || 10, out = [];
      for (let i = look; i < bars.length; i++) {
        const [t, , hi, lo] = bars[i], col = this.fp.get(t);
        if (!col?.size) continue;
        let d = 0; for (const [, v] of col) d += v[1] - v[0];
        const prev = bars.slice(i - look, i);
        if ((hi > Math.max(...prev.map((b) => b[2])) && d < 0) || (lo < Math.min(...prev.map((b) => b[3])) && d > 0)) out.push({ t, k: 'D', bull: d > 0 });
      }
      return out;
    }
    // A letter in a disc per signal: bearish above the candle, bullish below, stacked when a candle has several.
    drawSignals(ox, v) {
      const { x, y, W, half, bars } = v, p = v.on.sig === true ? {} : v.on.sig, seen = new Map();
      const from = bars.findIndex((b) => { const cx = x(b[0]); return cx != null && cx > -half; });
      if (from < 0) return;
      ox.font = `700 10px ${FONT}`; ox.textAlign = 'center'; ox.textBaseline = 'middle';
      for (const s of this.signals(bars.slice(Math.max(0, from - (p.look || 10) - 20)), p)) {
        const b = barAt(bars, s.t), cx = x(s.t);
        if (!b || cx == null || cx < -half || cx > W + half) continue;
        const key = `${s.t}:${s.bull}`, n = seen.get(key) || 0; seen.set(key, n + 1);
        const yy = s.bull ? y(b[3]) + 12 + (v.on.fp ? this.underH || 0 : 0) + n * 16 : y(b[2]) - 12 - n * 16;
        if (yy == null) continue;
        ox.fillStyle = `rgb(${v.c('sig', s.bull ? 'up' : 'down')})`; ox.beginPath(); ox.arc(cx, yy, 7, 0, 7); ox.fill();
        ox.fillStyle = '#fff'; ox.fillText(s.k, cx, yy + 0.5);
      }
    }
    // A bubble at the price where the absorbed side traded the most, with what it traded there (in the coin); over the
    // footprint's numbers only a ring, its number above.
    drawAbsorb(ox, v) {
      const put = [], cells = v.on.fp && v.spacing >= 14, list = this.absorbed(v, v.on.absorb.heavy).sort((a, b) => b[2] - a[2]);
      ox.font = `600 10px ${FONT}`; ox.textAlign = 'center'; ox.textBaseline = 'middle';
      for (const [cx, k, top, buying] of list) { // the biggest first
        const yy = v.y(k * v.step), r = 9 + 13 * Math.sqrt(top / list[0][2]), col = v.c('absorb', buying ? 'down' : 'up'); // buying absorbed = sellers held
        if (yy == null || yy < 0 || yy > v.H) continue;
        ox.beginPath(); ox.arc(cx, yy, r, 0, Math.PI * 2);
        if (!cells) { ox.fillStyle = `rgba(${col},.35)`; ox.fill(); }
        ox.lineWidth = 1; ox.strokeStyle = `rgba(${col},.8)`; ox.stroke();
        const ty = cells ? yy - r - 7 : yy;
        if (put.some(([px, py]) => Math.abs(px - cx) < 30 && Math.abs(py - ty) < 12)) continue;
        put.push([cx, ty]); label(ox, short(top), cx, ty, cells ? `rgb(${col})` : '#fff');
      }
    }
    // Marks of one candle on one side that would overlap (closer than 18 px) are one, as big as their sum.
    // list: { t (ms), price, usd, buy }.
    bubbles({ x, y, W, H }, list) {
      const byCandle = new Map(), out = [];
      for (const l of list) {
        const ts = Math.floor(l.t / 1000 / this.sec) * this.sec, cx = x(ts), yy = y(l.price);
        if (cx == null || yy == null || cx < -30 || cx > W + 30 || yy < -30 || yy > H + 30) continue;
        const key = `${ts}:${l.buy ? 1 : 0}`;
        if (!byCandle.has(key)) byCandle.set(key, []);
        byCandle.get(key).push({ x: cx, y: yy, usd: l.usd, buy: l.buy });
      }
      for (const list of byCandle.values()) {
        let cur = null;
        for (const l of list.sort((p, q) => p.y - q.y)) {
          if (cur && l.y - cur.y < 18) { cur.y = (cur.y * cur.usd + l.y * l.usd) / (cur.usd + l.usd); cur.usd += l.usd; } else out.push(cur = l);
        }
      }
      return out.sort((p, q) => q.usd - p.usd); // big ones first, so small ones stay on top
    }
    // A glowing dot per bubble: bright centre at the exact price, fading to a thin ring.
    drawLiqs(ox, v) {
      ox.textAlign = 'center'; ox.textBaseline = 'middle'; ox.font = `600 10px ${FONT}`;
      const tags = [], drawn = [];
      for (const l of this.bubbles(v, this.liqs)) {
        const r = Math.min(20, 4 + Math.sqrt(l.usd) / 16), c = v.c('liq', l.buy ? 'up' : 'down');
        // Its size in USD: inside when it fits, under a middle-sized one unless a bigger bubble is in the way.
        const text = usdText(l.usd), fits = r >= 13 && ox.measureText(text).width <= r * 2 - 2;
        const grad = ox.createRadialGradient(l.x, l.y, 0, l.x, l.y, r + 3);
        grad.addColorStop(0, `rgba(${c},${fits ? 0.5 : 0.75})`); grad.addColorStop(0.55, `rgba(${c},.26)`); grad.addColorStop(r / (r + 3), `rgba(${c},.14)`); grad.addColorStop(1, `rgba(${c},0)`);
        ox.beginPath(); ox.arc(l.x, l.y, r + 3, 0, Math.PI * 2); ox.fillStyle = grad; ox.fill();
        ox.beginPath(); ox.arc(l.x, l.y, r, 0, Math.PI * 2); ox.lineWidth = 1; ox.strokeStyle = `rgba(${c},.85)`; ox.stroke();
        // A label that would sit on a bigger bubble or on its label is left out: the bigger one keeps its number.
        const ty = fits ? l.y + 0.5 : l.y + r + 9, free = !tags.some((t) => Math.abs(t[1] - l.x) < 34 && Math.abs(t[2] - ty) < 12);
        const inside = fits && free, under = !fits && r >= 9 && free && !drawn.some((d) => Math.hypot(d.x - l.x, d.y - ty) < d.r + 8);
        if (!inside) { ox.beginPath(); ox.arc(l.x, l.y, 1.5, 0, Math.PI * 2); ox.fillStyle = 'rgba(255,255,255,.9)'; ox.fill(); }
        if (inside || under) tags.push([text, l.x, ty, inside ? '#fff' : `rgb(${c})`]);
        drawn.push({ x: l.x, y: l.y, r });
      }
      for (const [text, tx, ty, col] of tags) label(ox, text, tx, ty, col);
    }
  }
  return { Flow, short, rgb, SIDE };
})();
