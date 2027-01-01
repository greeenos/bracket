// Indicators of the Bracket terminal (app.html), computed here from the candles: bars = [[time s, o, h, l, c, v], …].
// Every function returns arrays aligned with the bars (null where there isn't enough history yet).
globalThis.IND = (() => {
  const blank = (n) => Array(n).fill(null);
  function sma(v, n) {
    const out = blank(v.length); let s = 0;
    for (let i = 0; i < v.length; i++) { s += v[i]; if (i >= n) s -= v[i - n]; if (i >= n - 1) out[i] = s / n; }
    return out;
  }
  // Seeded with the SMA of the first n values, like TradingView's ta.ema.
  function ema(v, n) {
    const out = blank(v.length), k = 2 / (n + 1); let e = null, s = 0;
    for (let i = 0; i < v.length; i++) {
      if (e == null) { s += v[i]; if (i === n - 1) out[i] = e = s / n; } else out[i] = e = v[i] * k + e * (1 - k);
    }
    return out;
  }
  function rsi(v, n) { // Wilder's smoothing
    const out = blank(v.length); let g = 0, l = 0;
    for (let i = 1; i < v.length; i++) {
      const d = v[i] - v[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
      if (i <= n) { g += up / n; l += dn / n; if (i < n) continue; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
      out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    }
    return out;
  }
  function macd(v, fast, slow, sig) {
    const f = ema(v, fast), s = ema(v, slow), line = v.map((_, i) => f[i] == null || s[i] == null ? null : f[i] - s[i]);
    const from = line.findIndex((x) => x != null), signal = blank(v.length);
    if (from >= 0) ema(line.slice(from), sig).forEach((x, i) => { signal[from + i] = x; });
    return [line, signal, line.map((x, i) => x == null || signal[i] == null ? null : x - signal[i])];
  }
  function bb(v, n, mult) {
    const mid = sma(v, n), up = blank(v.length), lo = blank(v.length);
    for (let i = n - 1; i < v.length; i++) {
      let q = 0; for (let j = i - n + 1; j <= i; j++) q += (v[j] - mid[i]) ** 2;
      const sd = Math.sqrt(q / n); up[i] = mid[i] + mult * sd; lo[i] = mid[i] - mult * sd;
    }
    return [mid, up, lo];
  }
  // Anchored to the UTC day: typical price weighted by volume, reset at 00:00.
  function vwap(bars) {
    let day = null, pv = 0, vol = 0;
    return bars.map(([t, , h, l, c, v]) => {
      const d = Math.floor(t / 86400);
      if (d !== day) { day = d; pv = 0; vol = 0; }
      pv += (h + l + c) / 3 * v; vol += v;
      return vol > 0 ? pv / vol : c;
    });
  }
  function atr(bars, n) {
    const out = blank(bars.length); let a = 0;
    for (let i = 0; i < bars.length; i++) {
      const [, , h, l] = bars[i], pc = i ? bars[i - 1][4] : bars[i][1], tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
      if (i < n) { a += tr / n; if (i === n - 1) out[i] = a; } else out[i] = a = (a * (n - 1) + tr) / n;
    }
    return out;
  }
  // Heikin Ashi candles: [time, o, h, l, c] per bar.
  function heikin(bars) {
    const out = [];
    for (let i = 0; i < bars.length; i++) {
      const [t, o, h, l, c] = bars[i], hc = (o + h + l + c) / 4, ho = i ? (out[i - 1][1] + out[i - 1][4]) / 2 : (o + c) / 2;
      out.push([t, ho, Math.max(h, ho, hc), Math.min(l, ho, hc), hc]);
    }
    return out;
  }

  // What the Indicators dialog offers. where: main = on the price, sub = its own strip under the price, vol = volume strip,
  // flow = an order-flow layer drawn by orderflow.js. p = default settings, many = more than one allowed.
  // plots = what the settings dialog styles: L a line (colour, thickness, line style, shown or not; its series in this
  // order), F a colour only (bars, labels, bubbles). No colour here = the indicator's own.
  // The footprint's inputs, grouped as in ATAS's footprint settings (Content, Color scheme, Bid/Ask imbalance, Maximum level, Text, Filters).
  const FP_SCHEMA = [
    { k: 'mode', type: 'select', def: 'ba', group: 'Content', label: 'Content', options: [['ba', 'Bid × Ask'], ['vol', 'Volume'], ['trades', 'Trades'], ['vt', 'Volume and Trades'], ['vd', 'Volume and Delta'], ['delta', 'Delta'], ['none', 'None']], tip: 'What each cell says. Bid × Ask: sold by market orders × bought by market orders.' },
    { k: 'shape', type: 'select', def: 'full', group: 'Content', label: 'Mode', options: [['full', 'Full row'], ['baprof', 'Bid/Ask profile'], ['vprof', 'Volume profile'], ['tprof', 'Trades profile'], ['dprof', 'Delta profile'], ['ladder', 'Bid/Ask ladder'], ['split', 'Numbers + delta profile']], tip: 'The shape of each row: a coloured cell, a bar as long as its volume / trades / delta, or only the side that won the row. Numbers + delta profile: a thin candle, the numbers, and beside them a volume bar, green or red by who won the row.' },
    { k: 'border', type: 'bool', def: false, group: 'Content', label: 'Draw borders' },
    { k: 'paint', type: 'select', def: 'vol', group: 'Color scheme', label: 'Color scheme', options: [['vol', 'Volume proportion'], ['trades', 'Trades proportion'], ['ba', 'Bid/Ask volume proportion'], ['delta', 'Delta'], ['hvol', 'Heatmap by volume'], ['htr', 'Heatmap by trades'], ['hdelta', 'Heatmap by delta'], ['solid', 'Solid'], ['none', 'None']], tip: 'Proportion: the main colour, stronger the more volume or trades. Bid/Ask: each half by its own side. Delta: green or red by who won the row. Heatmap: cold to hot.' },
    { k: 'prop', type: 'select', def: 'bar', group: 'Color scheme', label: 'Proportion of', options: [['bar', 'Each candle'], ['visible', 'Visible area']], tip: 'The busiest row of each candle, or of everything on screen, gets the full colour.' },
    { k: 'cut', type: 'int', def: 0, min: 0, max: 50, group: 'Color scheme', label: 'Upper cut-off (%)', tip: 'The top % of rows all get the full colour, so one huge row doesn\'t pale the rest. 0 = off.' },
    { k: 'imb', type: 'int', def: 300, min: 0, step: 10, group: 'Bid/Ask imbalance', label: 'Imbalance rate (%, 0 = off)', tip: 'Buying against selling one row lower (selling against buying one row higher) at least this much: 300 = 3×.' },
    { k: 'imbMin', type: 'float', def: 0, min: 0, step: 0.01, group: 'Bid/Ask imbalance', label: 'Volume filter', tip: 'The stronger side traded at least this much (coin).' },
    { k: 'imbDiff', type: 'float', def: 0, min: 0, step: 0.01, group: 'Bid/Ask imbalance', label: 'Minimum difference', tip: 'Ahead of the other side by at least this much (coin).' },
    { k: 'imbZero', type: 'bool', def: false, group: 'Bid/Ask imbalance', label: 'Ignore zero values', tip: 'Nothing on the other side is no imbalance.' },
    { k: 'stack', type: 'int', def: 3, min: 0, group: 'Bid/Ask imbalance', label: 'Stacked imbalance (rows, 0 = off)' },
    { k: 'poc', type: 'bool', def: true, group: 'Maximum level', label: 'Frame the maximum level', inline: 'max' },
    { k: 'maxBy', type: 'select', def: 'vol', group: 'Maximum level', label: 'by', inline: 'max', options: [['vol', 'Volume'], ['trades', 'Trades'], ['bid', 'Bid (sold)'], ['ask', 'Ask (bought)'], ['nd', 'Negative delta'], ['pd', 'Positive delta']] },
    { k: 'ua', type: 'bool', def: true, group: 'Maximum level', label: 'Frame unfinished auctions', tip: 'Numbers + delta profile only: the candle\'s highest or lowest row, when both sides traded there.' },
    { k: 'text', type: 'bool', def: true, group: 'Text', label: 'Show text' },
    { k: 'div', type: 'float', def: 1, min: 0.0001, step: 1, group: 'Text', label: 'Values divider', tip: 'Every number is divided by this (1000 → thousands).' },
    { k: 'textW', type: 'int', def: 52, min: 20, group: 'Text', label: 'Width to show text (px)', tip: 'Numbers show once a candle is this wide; narrower, the cells are only coloured.' },
    { k: 'filter', type: 'select', def: 'off', group: 'Filters', label: 'Filter', inline: 'flt', options: [['off', 'Off'], ['vol', 'Volume ≥'], ['trades', 'Trades ≥'], ['bid', 'Bid ≥'], ['ask', 'Ask ≥'], ['rvol', 'Relative volume ≥ % of max'], ['rtr', 'Relative trades ≥ % of max']] },
    { k: 'fval', type: 'float', def: 0, min: 0, step: 1, group: 'Filters', inline: 'flt', tip: 'Cells at or over this get the filter background (Style tab).' },
    { k: 'stats', type: 'bool', def: true, group: 'Under the candles', label: 'Statistics (volume, delta, delta %, imbalances)' },
    { k: 'delta', type: 'bool', def: true, group: 'Under the candles', label: 'Delta bars' },
  ];
  const L = (k, name, color, dash) => ({ k, name, color, dash }), F = (k, name, color) => ({ k, name, color, fill: true });
  const GREEN = '#2ebd85', RED = '#f6465d', ONE = [L('line', 'Line')];
  const DEFS = {
    vol: { name: 'Volume', short: 'Vol', group: 'Volume', where: 'vol', hint: 'dark green / dark red bars', plots: [F('up', 'Up', '#14532d'), F('down', 'Down', '#7f1d1d')] },
    oi: { name: 'Open interest', short: 'OI', group: 'Volume', where: 'sub', hint: 'open positions, M USD, in its own strip', plots: [L('line', 'Open interest', '#42a5f5')] },
    ema: { name: 'Moving Average Exponential', short: 'EMA', group: 'Trend', where: 'main', p: { len: 20 }, many: true, plots: ONE },
    sma: { name: 'Moving Average Simple', short: 'SMA', group: 'Trend', where: 'main', p: { len: 50 }, many: true, plots: ONE },
    vwap: { name: 'VWAP', short: 'VWAP', group: 'Trend', where: 'main', hint: 'anchored to the UTC day', plots: ONE },
    bb: { name: 'Bollinger Bands', short: 'BB', group: 'Trend', where: 'main', p: { len: 20, mult: 2 }, plots: [L('line', 'Basis'), L('upper', 'Upper', null, true), L('lower', 'Lower', null, true)] },
    rsi: { name: 'Relative Strength Index', short: 'RSI', group: 'Oscillators', where: 'sub', p: { len: 14 }, plots: ONE },
    macd: { name: 'MACD', short: 'MACD', group: 'Oscillators', where: 'sub', p: { fast: 12, slow: 26, signal: 9 },
      plots: [L('line', 'MACD'), L('signal', 'Signal', '#ff9800'), F('up', 'Histogram above zero', '#089981'), F('down', 'Histogram below zero', '#f23645')] },
    atr: { name: 'Average True Range', short: 'ATR', group: 'Oscillators', where: 'sub', p: { len: 14 }, plots: ONE },
    fp: { name: 'Footprint (clusters)', short: 'Footprint', group: 'Order flow', where: 'flow', hint: 'bid × ask, volume, trades or delta per price; colour schemes, imbalances, maximum level, filters (ATAS)',
      schema: FP_SCHEMA, p: Object.fromEntries(FP_SCHEMA.map((x) => [x.k, x.def])),
      plots: [F('up', 'Ask (bought) / buy imbalance', '#4ade80'), F('down', 'Bid (sold) / sell imbalance', '#f87171'), F('cell', 'Main colour (volume, trades, solid)', '#2962ff'), F('poc', 'Maximum level', '#ffd54f'), F('text', 'Text', '#d1d4dc'), F('filter', 'Filter background', '#e040fb')] },
    vp: { name: 'Volume profile', short: 'Profile', group: 'Order flow', where: 'flow', hint: 'visible range or per day, POC, value area, high-volume nodes (HVN), naked POCs',
      p: { range: 'visible', kind: 'ba', va: 70, width: 25, naked: true, hvn: true, hvnMin: 50 },
      plots: [F('vol', 'Volume', '#5d606b'), F('va', 'Value area', '#2962ff'), F('up', 'Buying', '#26a69a'), F('down', 'Selling', '#ef5350'), F('poc', 'POC', '#ffd54f'), F('edge', 'VAH / VAL', '#b2b5be'), F('hvn', 'High-volume nodes', '#ba68c8')] },
    imbl: { name: 'Imbalance levels', short: 'Imbalance', group: 'Order flow', where: 'flow', hint: 'stacked imbalances as levels until the price trades through them, rows × | volume',
      p: { imb: 300, stack: 3, imbMin: 0 }, plots: [F('up', 'Buying', '#26a69a'), F('down', 'Selling', '#ef5350')] },
    book: { name: 'DOM (order book)', short: 'DOM', group: 'Order flow', where: 'flow', hint: 'resting orders per price at the right edge, live only',
      p: { width: 12 }, plots: [F('up', 'Bids', '#26a69a'), F('down', 'Asks', '#ef5350')] },
    cvd: { name: 'Cumulative delta', short: 'CVD', group: 'Order flow', where: 'sub', hint: 'running buying minus selling, as candles or a line',
      p: { style: 'candles', reset: 'day' }, plots: [L('line', 'Line', '#42a5f5'), F('up', 'Candle up', '#26a69a'), F('down', 'Candle down', '#ef5350')] },
    liqh: { name: 'Liquidations histogram', short: 'Liq', group: 'Order flow', where: 'sub', hint: 'USD liquidated per candle, shorts up, longs down',
      plots: [F('up', 'Shorts liquidated', GREEN), F('down', 'Longs liquidated', RED)] },
    liq: { name: 'Liquidations', short: 'Liquidations', group: 'Order flow', where: 'flow', hint: 'bubbles, size = USD', plots: [F('up', 'Shorts liquidated', GREEN), F('down', 'Longs liquidated', RED)] },
    absorb: { name: 'Heavy absorption', short: 'Absorption', group: 'Order flow', where: 'flow', hint: 'heavy buying or selling that moved nothing, bubbles with the volume', p: { heavy: 1.5 }, plots: [F('up', 'Selling absorbed', GREEN), F('down', 'Buying absorbed', RED)] },
    sig: { name: 'Delta divergence', short: 'Divergence', group: 'Order flow', where: 'flow', hint: 'a new high with selling ahead, a new low with buying ahead',
      p: { look: 10 }, plots: [F('up', 'Bullish', GREEN), F('down', 'Bearish', RED)] },
  };
  // The look of each plot of an indicator: what was set in its settings (ind.s) over the defaults.
  const style = (ind, base) => Object.fromEntries((DEFS[ind.type].plots || []).map((pl) =>
    [pl.k, { color: pl.color || base?.[pl.k] || ind.color, width: 1, style: pl.dash ? 2 : 0, hidden: false, ...ind.s?.[pl.k] }]));
  const LABEL = { len: 'Length', mult: 'StdDev', fast: 'Fast', slow: 'Slow', signal: 'Signal',
    mode: 'Mode', paint: 'Cell colour', imb: 'Imbalance ratio (%, 0 = off)', imbMin: 'Imbalance min volume (coin)', stack: 'Stacked imbalance (rows, 0 = off)',
    poc: 'POC of each candle', delta: 'Delta under the candles', stats: 'Statistics under each candle (volume, delta, delta %, imbalances)',
    look: 'New high / low over (candles)', range: 'Range', kind: 'Show', va: 'Value area (%)', width: 'Width (% of the range)', naked: 'Naked POCs (untouched)',
    hvn: 'High-volume nodes (HVN)', hvnMin: 'HVN from (% of the busiest level)', heavy: 'Candle volume at least (× average)',
    style: 'Style', reset: 'Reset' };
  // Inputs that are a choice: their options [value, label]. Booleans are switches, the rest numbers.
  const OPTS = {
    mode: [['ba', 'Bid × Ask'], ['delta', 'Delta'], ['vol', 'Volume'], ['hist', 'Bid × Ask histogram'], ['prof', 'Volume profile']],
    paint: [['vol', 'By volume'], ['delta', 'By delta'], ['none', 'None']],
    range: [['visible', 'Visible range'], ['day', 'Each day (UTC)']], kind: [['ba', 'Buy / sell'], ['vol', 'Volume'], ['delta', 'Delta']],
    style: [['candles', 'Candles'], ['line', 'Line']], reset: [['day', 'Each day (UTC)'], ['none', 'Never']],
  };
  // Step and lower bound of a number input.
  const NUM = { look: [3, 1], mult: [0.1, 0.1], imbMin: [0, 0.01], stack: [0, 1], imb: [0, 10], va: [10, 1], width: [5, 1], hvnMin: [10, 5], heavy: [0.1, 0.1] };
  // The lines of one indicator: arrays aligned with the bars.
  function calc(type, p, bars) {
    const close = bars.map((b) => b[4]);
    switch (type) {
      case 'ema': return [ema(close, p.len)];
      case 'sma': return [sma(close, p.len)];
      case 'vwap': return [vwap(bars)];
      case 'bb': return bb(close, p.len, p.mult);
      case 'rsi': return [rsi(close, p.len)];
      case 'macd': return macd(close, p.fast, p.slow, p.signal);
      case 'atr': return [atr(bars, p.len)];
      default: return [];
    }
  }
  const title = (ind) => { const d = DEFS[ind.type], v = d.where === 'flow' || d.schema ? [] : Object.values(ind.p || {}).filter((x) => typeof x === 'number'); return v.length ? `${d.short} ${v.join(' ')}` : d.short; }; // a layer's thresholds stay in its settings
  // An indicator's inputs: its defaults under what was set (older saved ones lack the newer inputs).
  const inputs = (ind) => {
    if (!DEFS[ind.type].p) return null;
    const p = { ...DEFS[ind.type].p, ...ind.p };
    if (ind.type === 'fp' && p.mode === 'hist') Object.assign(p, { mode: 'ba', shape: 'baprof' }); // the footprint's modes before Content and Mode were split (ATAS)
    if (ind.type === 'fp' && p.mode === 'prof') Object.assign(p, { mode: 'vol', shape: 'vprof' });
    return p;
  };
  return { DEFS, LABEL, OPTS, NUM, inputs, calc, title, style, sma, ema, rsi, macd, bb, vwap, atr, heikin };
})();
if (typeof module === 'object') module.exports = globalThis.IND;
