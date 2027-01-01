// extension/orderflow.js: the order-flow layers worked out here: footprint, absorption, delta divergence, profile,
// CVD, liquidations, and history from the collector joining what the window saw.
const assert = require('node:assert');
require('../extension/indicators.js'); require('../extension/orderflow.js');
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

const T = 1_800_000_000_000, MIN = T / 1000; // a whole minute, ms and s
let id = 0;
const tr = (t, price, usd, buy, liq = false) => ({ id: ++id, t, price, size: usd / price, usd, buy, liq });
const f = new OF.Flow(); f.reset(60, 'BTC'); f.setStep(47000, 1); f.t0 = T;
assert.equal(f.step, 5);

// ---- trades: the stream repeats its recent ones (counted once); liquidations kept apart for their bubbles
const a2 = [tr(T, 47000, 100, true), tr(T + 1, 47000, 5000, false, true)];
f.addTrades(a2); f.addTrades(a2);
assert.equal(f.liqs.length, 1); assert.equal(f.fp.get(MIN).get(f.idx(47000))[2], 2);
const bars = [[MIN - 60, 47000, 47010, 46990, 47000, 1], [MIN, 47000, 47010, 46990, 47000, 1], [MIN + 60, 47000, 47010, 46990, 47000, 1]];

// ---- absorption: a busy candle sold hard that closed up (buyers held at 46990), one bought hard that closed down;
// heavy selling in a candle that fell is just selling
const h = new OF.Flow(); h.reset(60, 'BTC'); h.setStep(47000, 1);
const hb = [], col = (i, rows, o, c) => { h.fp.set(MIN + i * 60, new Map(rows.map(([p, s, b]) => [h.idx(p), [s, b]]))); hb.push([MIN + i * 60, o, 47050, 46950, c, 1]); };
for (let i = 0; i < 6; i++) col(i, [[47000, 2, 2]], 47000, 47001);
col(6, [[46990, 20, 1], [47000, 3, 2]], 47000, 47010); col(7, [[47020, 1, 18], [47010, 2, 3]], 47015, 47005); col(8, [[46980, 20, 1]], 47000, 46985);
const view = { x: (t) => (t - MIN) / 60 * 10, y: (p) => 47100 - p, W: 400, H: 200, half: 5, spacing: 10, ref: 47000, unit: 'BTC', bars: hb };
assert.deepEqual(h.absorbed(view), [[60, h.idx(46990), 20, false], [70, h.idx(47020), 18, true]]);

// ---- history from the server: liquidations join what this window saw (once), open interest, 1500 candles at most
const k = new OF.Flow(); k.reset(60, 'BTC'); k.setStep(47000, 1);
const lq = { ts: [T - 5000, T + 1], p: [47000, 47000], usd: [3000, 5000], buy: [false, false] }, srv = { oi: { t: [MIN - 60, MIN], oi: [180e6, 181e6] } };
k.addTrades(a2); k.backfill(null, lq, srv); k.backfill(null, lq, srv);
assert.deepEqual(k.liqs.map((l) => l.t - T), [-5000, 1]);
assert.deepEqual(k.oiSeries(bars, 182e6)[0], [180, 181, 182]);
k.backfill({ t: Array.from({ length: 1600 }, (_, i) => MIN - 120000 + i * 60), p: Array(1600).fill(47000), buy: Array(1600).fill(1), sell: Array(1600).fill(0) });
assert.equal(k.fp.size, 1500); assert.ok(k.fp.has(MIN)); // the oldest go first

// ---- every layer draws (a canvas that swallows the calls)
const ctx = () => new Proxy({}, { get: (_, k) => k === 'measureText' ? () => ({ width: 40 }) : /^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}, set: () => true });
const types = ['fp', 'vp', 'liq', 'absorb', 'sig', 'imbl', 'book'], g = h, live = { asks: new Map([[47005, 2], [47010, 5]]), bids: new Map([[46995, 3]]) };
g.liqs = [{ t: T, price: 47000, usd: 9000, buy: true }];
g.draw(ctx(), ctx(), { ...view, book: live, col: Object.fromEntries(types.map((type) => [type, IND.style({ type, color: '#fff' })])) },
  Object.fromEntries(types.map((type) => [type, IND.DEFS[type].p || true])));
g.draw(ctx(), ctx(), { ...view, spacing: 60, half: 30, col: { fp: IND.style({ type: 'fp' }) } }, { fp: true }); // the footprint's numbers

// ---- clusters (ATAS-style): diagonal imbalances, stacked imbalances, value area, cumulative delta, liquidations
const cl = new OF.Flow(); cl.reset(60, 'BTC'); cl.setStep(47000, 1);
// buying 30 at rows 11/12/13 against selling 2 / 5 one row lower → three buy imbalances in a row; row 14 sells 40 with
// nothing bought above it (busier than the average row of 30: counts), row 13 sells 5 against 1 bought at 14
const fpc = new Map([[10, [2, 2]], [11, [5, 30]], [12, [5, 30]], [13, [5, 30]], [14, [40, 1]]]);
const im = cl.imbalances(fpc, 300);
assert.deepEqual([...im.keys()].sort(), [11, 12, 13, 14]); // row 10: nothing sold below it, but 2 is under the average row
assert.equal(im.get(11).buy, true); assert.deepEqual(im.get(13), { buy: true, sell: true }); assert.deepEqual(im.get(14), { buy: false, sell: true });
assert.equal(cl.imbalances(fpc, 0).size, 0); // ratio 0 = off
assert.equal(cl.imbalances(fpc, 300, 31).get(11), undefined); // too little traded
assert.deepEqual(cl.stacks(im, 3), [{ lo: 11, hi: 13, buy: true }]);
assert.deepEqual(cl.stacks(im, 4), []);
// value area: 70 % of 180 from the busiest row outwards, always to the busier side
const va = cl.valueArea(new Map([[1, [5, 5]], [2, [10, 10]], [3, [30, 30]], [4, [20, 20]], [5, [10, 0]], [6, [5, 5]]]), 70);
assert.deepEqual(va, { poc: 3, vah: 4, val: 2 });
// cumulative delta: per candle buying − selling, back to 0 at a new UTC day; a candle without a footprint stays empty
const D0 = 86400 * 20000, cb = [[D0 - 120, 0, 0, 0, 0, 0], [D0 - 60, 0, 0, 0, 0, 0], [D0, 0, 0, 0, 0, 0], [D0 + 60, 0, 0, 0, 0, 0]];
cl.fp = new Map([[D0 - 120, new Map([[1, [1, 4]]])], [D0 - 60, new Map([[1, [3, 1]]])], [D0, new Map([[1, [0, 2]]])]]);
const [o, hh, ll, c] = cl.cvd(cb, 'day');
assert.deepEqual(c, [3, 1, 2, null]); assert.deepEqual(o, [0, 3, 0, null]); assert.deepEqual([hh[1], ll[1]], [3, 1]);
assert.deepEqual(cl.cvd(cb, 'none')[3], [3, 1, 3, null]);
// liquidations per candle: shorts up, longs down
cl.liqs = [{ t: (D0 - 60) * 1000 + 5, usd: 100, buy: true }, { t: (D0 - 60) * 1000 + 9, usd: 40, buy: false }, { t: D0 * 1000, usd: 7, buy: false }];
assert.deepEqual(cl.liqHist(cb), [[null, 100, null, null], [null, -40, -7, null]]);
// every new layer and footprint mode draws without throwing
for (const mode of ['ba', 'delta', 'vol', 'hist', 'prof']) for (const paint of ['vol', 'delta', 'none'])
  g.draw(ctx(), ctx(), { ...view, spacing: 60, half: 30, col: { fp: IND.style({ type: 'fp' }) } }, { fp: { ...IND.DEFS.fp.p, mode, paint } });
for (const range of ['visible', 'day']) for (const kind of ['ba', 'vol', 'delta'])
  g.draw(ctx(), ctx(), { ...view, col: { vp: IND.style({ type: 'vp' }) } }, { vp: { ...IND.DEFS.vp.p, range, kind } });
// numbers + delta profile: the bar beside the numbers is as long as the row's volume, in the colour of the side that won;
// the busiest row and an edge row where both sides traded are framed, an edge with one side only isn't
{
  const s = new OF.Flow(); s.reset(60, 'BTC'); s.step = 5;
  s.fp.set(MIN, new Map([[9400, [0, 4]], [9399, [2, 6]], [9398, [10, 6]], [9397, [1, 1]]]));
  const rects = [], frames = [], words = [], c = { set() {} };
  const rec = new Proxy(c, { get: (o, k) => k === 'fillRect' ? (...a) => rects.push([o.fillStyle, ...a]) : k === 'strokeRect' ? (...a) => frames.push(a[1]) : k === 'fillText' ? (t) => words.push(t) : o[k] ?? (() => {}), set: (o, k, v) => { o[k] = v; return true; } });
  s.draw(ctx(), rec, { x: () => 100, y: (p) => (47010 - p) * 4, W: 400, H: 400, half: 55, spacing: 110, ref: 47000, bars: [[MIN, 46985, 47004, 46985, 47000, 1]], col: { fp: IND.style({ type: 'fp' }) } },
    { fp: { ...IND.DEFS.fp.p, shape: 'split', stats: false, delta: false, stack: 0 } });
  const bars2 = rects.filter((r) => /,\.85\)$/.test(r[0])), len = bars2.map((r) => r[3] / bars2[2][3]);
  assert.deepEqual(len, [4 / 16, 8 / 16, 1, 2 / 16]);
  assert.deepEqual(bars2.map((r) => r[0].startsWith(`rgba(${OF.rgb('#f87171')}`)), [false, false, true, false]);
  assert.equal(new Set(bars2.map((r) => r[1])).size, 1); // all from the same edge
  assert.deepEqual(bars2.map((r) => r[2] + r[4] / 2), [40, 60, 80, 100]); // each bar centred on its own price: 47000, 46995, …
  assert.equal(frames.length, 2); assert.ok(!words.includes('×')); assert.equal(words.length, 8);
}
console.log('ok: order flow (trades, liquidations, history, absorption, clusters, profile, CVD, drawing)');

// ---- delta divergence on hand-made candles; step 5 at 47000, rows = price / 5
{
  const s = new OF.Flow(); s.reset(60, 'BTC'); s.setStep(47000, 1);
  const r = (p) => s.idx(p), put = (t, rows) => s.fp.set(t, new Map(rows.map(([p, sell, buy]) => [r(p), [sell, buy]])));
  const B = []; // ten quiet candles 47000–47010, 2 sold 2 bought in the middle row
  for (let i = 0; i < 10; i++) { const t = MIN + i * 60; B.push([t, 47005, 47010, 47000, 47005, 1]); put(t, [[47005, 2, 2]]); }
  const at = (t, x) => s.signals(B, x).filter((q) => q.t === t).map((q) => q.k + (q.bull ? '+' : '-'));
  // a new high with selling ahead: bearish; a new low with buying ahead: bullish; a new high bought: nothing
  let t = MIN + 600; B.push([t, 47005, 47030, 47000, 47008, 1]); put(t, [[47005, 30, 10]]);
  assert.deepEqual(at(t), ['D-']);
  t = MIN + 660; B.push([t, 47005, 47010, 46990, 47002, 1]); put(t, [[47000, 2, 9]]);
  assert.deepEqual(at(t), ['D+']);
  t = MIN + 720; B.push([t, 47005, 47040, 47000, 47030, 1]); put(t, [[47020, 1, 9]]);
  assert.deepEqual(at(t), []);
}

// ---- footprint (ATAS settings): trades counted per row live, unknown for history without counts; imbalance difference and zero values
{
  const q = new OF.Flow(); q.reset(60, 'BTC'); q.setStep(47000, 1); q.t0 = T;
  q.addTrades([tr(T + 1, 47000, 100, true), tr(T + 2, 47000, 50, false), tr(T + 3, 47000, 10, true)]);
  assert.equal(q.fp.get(MIN).get(q.idx(47000))[2], 3);
  q.backfill({ t: [MIN - 60, MIN - 60], p: [47000, 47005], buy: [1, 2], sell: [1, 0], n: [4, null] });
  const old = q.fp.get(MIN - 60);
  assert.equal(old.get(q.idx(47000))[2], 4); assert.equal(old.get(q.idx(47005))[2], undefined);
  assert.ok(Number.isNaN(q.group(old, 2).values().next().value[2]) || [...q.group(old, 2).values()].some((r) => Number.isNaN(r[2]))); // a merged row with an unknown part is unknown
  const m = new Map([[10, [1, 0]], [11, [0, 3.5]], [12, [0, 3]]]); // row 11 bought 3.5 against 1 sold below; row 12 bought 3 (over the 2.5 average) against nothing
  assert.deepEqual([...q.imbalances(m, 300).keys()], [11, 12]);
  assert.deepEqual([...q.imbalances(m, 300, 0, 3).keys()], [12]); // 3.5 − 1 < 3, 3 − 0 = 3
  assert.deepEqual([...q.imbalances(m, 300, 0, 0, true).keys()], [11]); // nothing on the other side doesn't count
  assert.deepEqual(IND.inputs({ type: 'fp', p: { mode: 'hist' } }).shape, 'baprof');
}

// ---- imbalance levels: a candle's stacked imbalances with the winning side's volume, worked out again after a trade in it;
// the band ends at the candle that trades through it. High-volume nodes: both humps of a profile. DOM: bars from the right edge.
{
  const s = new OF.Flow(); s.reset(60, 'BTC'); s.setStep(47000, 1);
  s.fp.set(MIN, new Map([[9400, [2, 2]], [9401, [5, 30]], [9402, [5, 30]], [9403, [5, 30]]]));
  const p = IND.DEFS.imbl.p;
  assert.deepEqual(s.levels(p), [{ t: MIN, lo: 9401, hi: 9403, buy: true, vol: 90 }]);
  s.addTrades([tr(T + 5, 47010, 47010 * 10, true)]); // 10 more bought at row 9402
  assert.equal(s.levels(p)[0].vol, 100);
  assert.deepEqual(s.levels({ ...p, stack: 4 }), []);

  const rects = [], words = [], c = {};
  const rec = new Proxy(c, { get: (o, k) => k === 'fillRect' ? (...a) => rects.push([o.fillStyle, ...a]) : k === 'fillText' ? (t) => words.push(t) : k === 'measureText' ? () => ({ width: 40 }) : o[k] ?? (() => {}), set: (o, k, v) => { o[k] = v; return true; } });
  const bars = [[MIN, 47000, 47015, 47000, 47015, 1], [MIN + 60, 47015, 47030, 47014, 47020, 1], [MIN + 120, 47020, 47020, 47000, 47005, 1]];
  const vw = { x: (t) => 50 + (t - MIN) / 60 * 100, y: (p) => (47050 - p) * 4, W: 400, H: 400, half: 5, spacing: 10, ref: 47000, bars };
  s.draw(ctx(), rec, { ...vw, col: { imbl: IND.style({ type: 'imbl' }) } }, { imbl: p });
  assert.deepEqual(rects[0].slice(1), [55, 130, 190, 60]); // from its candle to the left edge of the third one
  assert.deepEqual(words, ['3× | 100']);

  rects.length = 0;
  const book = { asks: new Map([[47005, 2], [47010, 8], [60000, 99]]), bids: new Map([[46995, 4]]) }, on = { book: { width: 10 } }, col = { book: IND.style({ type: 'book' }) };
  s.draw(rec, ctx(), { ...vw, col, book }, on);
  assert.deepEqual(rects.map((r) => [r[1], r[3]]), [[390, 10], [360, 40], [380, 20]]); // against the biggest on screen: 60000 is off it
  rects.length = 0; s.draw(rec, ctx(), { ...vw, col, book: null }, on); assert.equal(rects.length, 0); // no live book, no bars

  const hump = (r, at) => 100 * Math.exp(-((r - at) ** 2) / 50), prof = new Map(Array.from({ length: 101 }, (_, r) => [r, [hump(r, 25), hump(r, 75) * 0.7]]));
  assert.deepEqual(s.nodes(prof, 50), [25, 75]); assert.deepEqual(s.nodes(prof, 80), [25]); assert.deepEqual(s.nodes(new Map(), 50), []);
}
console.log('ok: imbalance levels, high-volume nodes, DOM');
