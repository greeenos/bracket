// Stand-in for site-lighter.js: a fixed contract, an order form in the harness page and positions / history / TP-SL
// that the test sets through window.__state. Request kinds follow the real adapters: /open, /close, /tpsl.
(() => {
  const $ = (s) => document.querySelector(s);
  const st = (window.__state ||= { positions: [], hist: null, stop: null, mode: 'limit', bal: 1000, last: 100, setStops: [] });
  globalThis.RR_SITE = {
    name: 'Lighter',
    OPEN_BTNS: '[data-testid="open-long"],[data-testid="open-short"]',
    openBtn: (side) => $(`[data-testid="open-${side === 'LONG' ? 'long' : 'short'}"]`),
    mark() {},
    kind(url, body) {
      if (/\/close/.test(url)) return { kind: 'close' };
      if (/\/tpsl/.test(url)) return { kind: 'tpsl' };
      if (!/\/open/.test(url)) return null;
      let b = {}; try { b = JSON.parse(body); } catch {}
      return { kind: 'open', sym: b.symbol, side: b.side || null };
    },
    header() {},
    watches: () => false,
    response() {},
    history: () => st.hist,
    pullHistory: () => null,
    stops: () => [],
    stop: () => st.stop,
    async setStops(xFetch, o, a) { st.setStops.push({ id: o.id, ...a }); return { ok: true, msg: '' }; },
    loggedIn: () => true,
    positions: () => st.positions,
    lastPrice: () => st.last,
    info: (long) => ({
      symbol: 'BTC_USDT', dec: 1, tickSize: 0.1, cs: 0.001, volScale: 0, unitName: 'Cont', baseCoin: 'BTC',
      fM: 0.0001, fT: 0.0004, feeSrc: 'lighter', taker: 0.0004, mmr: 0.004, mode: st.mode, takerOpen: st.mode === 'market',
      lev: long ? 20 : 10, cross: false, maxLev: 100, bal: st.bal, orderMax: 1e6, tiers: [], unit: 1, byCost: false, coinDec: 4,
    }),
    qtyValue: (vol) => String(vol),
    fieldVol: (v) => parseFloat(v),
    costK: (k) => 1 / k.lev + 2 * k.taker,
    FORM: '.form', SLIDER: '.slider',
    setMode(m) { st.mode = m; },
    fields: () => ({ price: $('#price'), qty: $('#qty'), pct: NaN, fake: null, tp: $('#tp'), sl: $('#sl'),
      tpsl: { on: $('#tpslcb').checked, el: $('#tpslcb') } }),
    tpslSide: () => ({}),
    setLeverage: async () => '',
    clearPct() {},
    mount(card, top) { const b = $(top ? '.form' : '.btns'); if (top) { if (b.firstElementChild !== card) b.prepend(card); } else if (b.nextElementSibling !== card) b.after(card); },
    mountApp(btn) { if (!$('#nav').contains(btn)) $('#nav').append(btn); },
    DIALOGS: '.dlg', TOASTS: '.toast',
    pageLayout() {},
  };
})();
