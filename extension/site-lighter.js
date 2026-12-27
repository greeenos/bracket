// Lighter perps adapter for rr-*.js (page world). Market specs from the /api/v1/orderBookDetails the page loads, positions
// (and each market's leverage) from its account WebSocket / account responses, balance / fees / order type / fields from
// the order form. Orders go out as signed transactions on POST /api/v1/sendTx(Batch): tx_info is plain JSON, so the guard
// can read what each one does. The chart is Lighter's own TradingView.
(() => {
  const num = (s) => parseFloat(String(s).replace(/[^\d.-]/g, ''));
  const vis = (e) => !!e?.offsetParent;
  const $ = (tid) => [...document.querySelectorAll(`[data-testid="${tid}"]`)].find(vis) || null;
  const leaf = (re, root = document) => [...root.querySelectorAll('p,span,div,label')].find((e) => !e.children.length && re.test(e.textContent.trim()) && vis(e));
  const rowVal = (re) => leaf(re, formRoot() || document)?.parentElement?.nextElementSibling?.textContent ?? ''; // "Available to Trade" -> its value
  const sym = () => decodeURIComponent(location.pathname.match(/\/trade\/([^/?#]+)/)?.[1] || '').toUpperCase();

  const specs = {}, byId = {}; let specAt = 0;
  const pos = new Map(); let posAt = 0; // market_id -> { s, amt (signed), avg, liq, lev, cross }
  let wallet = ''; // the connected wallet, as the page's own account request / response names it (the terminal shows its equity)

  function onMarkets(list) {
    for (const m of list) {
      if (m?.market_type && m.market_type !== 'perp') continue;
      const dec = +(m.price_decimals ?? m.supported_price_decimals), qDec = +(m.size_decimals ?? m.supported_size_decimals);
      specs[m.symbol] = byId[m.market_id] = { id: m.market_id, s: m.symbol, dec, qDec, step: 10 ** -qDec, minQty: +m.min_base_amount,
        fM: num(m.maker_fee) / 100, fT: num(m.taker_fee) / 100, // "0.0000" (%) – the market's; the form shows the account's
        mmr: (+m.maintenance_margin_fraction || 120) / 1e4, defLev: 1e4 / (+m.default_initial_margin_fraction || 500), maxLev: 1e4 / (+m.min_initial_margin_fraction || 200) };
    }
    specAt = Date.now();
  }
  // Positions as Lighter sends them: { market_id, symbol, sign, position, avg_entry_price, liquidation_price,
  // initial_margin_fraction (%), margin_mode }. A market with leverage set but nothing held comes as position "0".
  // shortcut: positions of every account the page streams are merged – fine while the page shows one trading account.
  function onPositions(list) {
    for (const x of list) {
      if (x?.market_id == null || x.position == null) continue;
      const imf = num(x.initial_margin_fraction);
      pos.set(+x.market_id, { s: x.symbol || byId[x.market_id]?.s, amt: num(x.position) * (+x.sign < 0 ? -1 : 1), avg: num(x.avg_entry_price),
        liq: num(x.liquidation_price) || null, lev: imf > 0 ? +(100 / imf).toFixed(2) : null, cross: +x.margin_mode !== 1 });
    }
    posAt = Date.now();
  }
  const posLists = (j) => { // positions: an array (REST /account) or an object keyed by market_id (WebSocket account_all)
    const out = [], walk = (v, d) => {
      if (!v || typeof v !== 'object' || d > 5) return;
      if (v.positions && typeof v.positions === 'object') out.push(Array.isArray(v.positions) ? v.positions : Object.values(v.positions));
      for (const k in v) if (k !== 'positions') walk(v[k], d + 1);
    };
    walk(j, 0); return out;
  };
  const XWS = window.WebSocket;
  window.WebSocket = new Proxy(XWS, { construct(T, args) {
    const ws = Reflect.construct(T, args);
    ws.addEventListener('message', (e) => {
      if (typeof e.data !== 'string' || !e.data.includes('avg_entry_price')) return;
      try { posLists(JSON.parse(e.data)).forEach(onPositions); } catch {}
    });
    return ws;
  } });

  // Transactions the page sends: FormData { tx_type, tx_info } or { tx_types, tx_infos } (JSON arrays as strings).
  const TX = { CREATE: 14, CANCEL: 15, CANCEL_ALL: 16, MODIFY: 17, GROUPED: 28 };
  const field = (b, k) => b instanceof FormData || b instanceof URLSearchParams ? b.get(k) : typeof b === 'string' ? new URLSearchParams(b).get(k) : null;
  const json = (s) => { try { return typeof s === 'string' ? JSON.parse(s) : s; } catch { return null; } };
  const g = (o, k) => o?.[k] ?? o?.[k[0].toLowerCase() + k.slice(1)]; // Go field names, camelCase just in case
  const COND = new Set([2, 3, 4, 5]); // StopLoss, StopLossLimit, TakeProfit, TakeProfitLimit (0 limit, 1 market, 6 TWAP)

  globalThis.RR_SITE = {
    name: 'Lighter',
    hideCard: true, // the order-form card stays out of sight: everything is done in the Bracket app (the card still runs, hidden)
    OPEN_BTNS: '[data-rr-open]',
    // One submit button; its side is the Buy / Long – Sell / Short toggle above it.
    openBtn: (side) => document.querySelector(`[data-rr-open="${side === 'LONG' ? 'long' : 'short'}"]`),
    mark() {
      const b = submitBtn(), side = $('order-buy-button')?.getAttribute('aria-pressed') === 'true' ? 'long' : 'short';
      for (const x of document.querySelectorAll('[data-rr-open]')) if (x !== b) delete x.dataset.rrOpen;
      if (b && b.dataset.rrOpen !== side) b.dataset.rrOpen = side;
    },
    // What a transaction does to a position. One-way positions: an order against the held side closes, any other
    // non-reduce-only order opens (also adding). A new TP/SL is allowed (ok); cancelling / modifying orders while in a
    // trade is a TP/SL change.
    kind(url, body) {
      if (!/\/api\/v1\/sendTx(Batch)?\b/.test(url)) return null;
      const one = field(body, 'tx_type');
      const types = one != null ? [+one] : json(field(body, 'tx_types')) || [];
      const infos = one != null ? [json(field(body, 'tx_info'))] : (json(field(body, 'tx_infos')) || []).map(json);
      const orders = [];
      let edit = null;
      types.forEach((t, i) => {
        const info = infos[i];
        if (+t === TX.CREATE) orders.push(info);
        else if (+t === TX.GROUPED) orders.push(...(g(info, 'Orders') || []));
        else if (+t === TX.CANCEL || +t === TX.MODIFY) edit = { kind: 'tpsl', sym: byId[g(info, 'MarketIndex')]?.s };
        else if (+t === TX.CANCEL_ALL) edit = { kind: 'tpsl' };
      });
      if (!orders.length) return edit;
      const symOf = (o) => byId[g(o, 'MarketIndex')]?.s, ask = (o) => !!+g(o, 'IsAsk');
      const opens = (o) => {
        if (+g(o, 'ReduceOnly') || COND.has(+g(o, 'Type'))) return false;
        const held = pos.get(+g(o, 'MarketIndex'))?.amt || 0;
        return !(held > 0 && ask(o) || held < 0 && !ask(o));
      };
      const o = orders.find(opens);
      if (o) return { kind: 'open', sym: symOf(o), side: ask(o) ? 'SHORT' : 'LONG' };
      const c = orders.find((x) => !COND.has(+g(x, 'Type')));
      return c ? { kind: 'close', sym: symOf(c) } : { kind: 'tpsl', sym: symOf(orders[0]), ok: true };
    },

    // ---- network observation ----
    header() {},
    watches: (url) => /\/api\/v1\/(orderBookDetails|account)\b/.test(url),
    response(url, j) {
      if (/orderBookDetails/.test(url) && Array.isArray(j?.order_book_details)) onMarkets(j.order_book_details);
      else {
        const a = j?.accounts?.[0]?.l1_address || url.match(/by=l1_address&value=(0x[0-9a-f]{40})/i)?.[1];
        if (/^0x[0-9a-f]{40}$/i.test(a || '')) wallet = a;
        posLists(j).forEach(onPositions);
      }
    },
    // shortcut: no Position History yet – trades today / cooldown / loss limit come from the live position count only.
    // Add Lighter's trade history (needs its auth token) if the realized-PnL limits are wanted here.
    history: () => null,
    pullHistory() {},

    // ---- account / market ----
    loggedIn: () => !$('connect-wallet-button'),
    wallet: () => wallet,
    positions() {
      if (!posAt) return null;
      return [...pos.entries()].filter(([, p]) => p.amt).map(([id, p]) => ({ id: `${p.s}:${id}`, sym: p.s, side: p.amt < 0 ? 'SHORT' : 'LONG',
        vol: Math.abs(p.amt), avg: p.avg, liq: p.liq, lev: p.lev, cs: 1, unit: p.s }));
    },
    lastPrice: () => parseFloat(document.title.replace(/,/g, '')), // "47,171.9 • BTC • Lighter"
    info() {
      const s = specs[sym()] || {}, p = s.id != null ? pos.get(s.id) : null, price = this.lastPrice();
      const dec = s.dec ?? (document.title.match(/^[\d,]+\.(\d+)/)?.[1].length || 0);
      const fees = rowVal(/^Fees$/).match(/Taker:\s*([\d.]+)%.*?Maker:\s*([\d.]+)%/); // the account's fee tier, as the form shows it
      const fT = fees ? fees[1] / 100 : s.fT ?? 0, fM = fees ? fees[2] / 100 : s.fM ?? 0;
      const pressed = (t) => $(t)?.getAttribute('aria-pressed') === 'true';
      const mode = pressed('select-order-type-market') ? 'market' : pressed('select-order-type-limit') ? 'limit' : 'trigger';
      const formLev = num([...(formRoot()?.querySelectorAll('button') || [])].find((b) => vis(b) && /^\d+(\.\d+)?x$/i.test(b.textContent.trim()))?.textContent);
      const lev = p?.lev || formLev || s.defLev || 1, liq = num(rowVal(/^Est\. Liq\. Price$/));
      return {
        symbol: sym(), dec, tickSize: 10 ** -dec, cs: s.step, volScale: 0, qDec: s.qDec ?? 5, unitName: s.s || 'coin', baseCoin: s.s || '',
        fM, fT, feeSrc: fees ? 'lighter' : 'default', taker: fT, mmr: s.mmr ?? 0.012, maxLev: null, levCap: s.maxLev ?? null,
        mode, takerOpen: mode !== 'limit', lev, cross: p ? p.cross : true,
        bal: num(rowVal(/^Available to Trade$/)), orderMax: null, liq: liq > 0 ? liq : null, tiers: [],
        fillable: mode !== 'trigger', modeNote: mode === 'trigger' ? 'Advanced order type: Bracket fills Market and Limit – switch to one of them' : null,
        ready: !!s.step && price > 0,
      };
    },
    costK: (k) => 1 / k.lev + 2 * k.taker, // initial margin + open/close fee reserve
    // Amount field: in the base coin, or in USD when Lighter's coin selector is switched to it.
    qtyValue(vol, k, price) {
      const q = vol * k.cs;
      return usdUnit() ? (Math.floor(q * price * 100) / 100).toFixed(2) : q.toFixed(k.qDec);
    },
    fieldVol(value, k, price) {
      const v = num(value);
      if (!(v > 0) || !(k.cs > 0)) return 0;
      return Math.floor((usdUnit() ? v / price : v) / k.cs + 1e-6);
    },

    // ---- order form ----
    SLIDER: '[data-testid="percentage-slider-input"], [role="slider"]',
    setMode(m, press) { const t = $(m === 'market' ? 'select-order-type-market' : 'select-order-type-limit'); if (t) press(t); },
    // The side toggle follows the lines (the form's TP / SL fields are the same for both sides).
    fields(side) {
      if (side) {
        const want = $(side === 'SHORT' ? 'order-sell-button' : 'order-buy-button');
        if (want && want.getAttribute('aria-pressed') !== 'true' && Date.now() - sideAt > 800) { sideAt = Date.now(); want.click(); }
      }
      const cb = $('tpsl-checkbox');
      return { price: $('limit-order-limit-input'), qty: $('place-order-size-input'), pct: NaN, fake: null,
        tp: $('tp-price-input'), sl: $('sl-price-input'), tpsl: cb ? { on: cb.checked, el: cb } : null };
    },
    clearPct() {},

    // Under the submit button (logged out: under Connect Wallet to Trade). "top": first in the order form.
    mount(card, top) {
      const root = formRoot();
      if (top && root) { if (root.firstElementChild !== card) root.prepend(card); return; }
      const b = submitBtn(true);
      if (b) { if (b.nextElementSibling !== card) b.after(card); return; }
      if (root && root.lastElementChild !== card) root.append(card);
    },
    // Bracket app button: first in Lighter's top menu.
    mountApp(btn) { const a = document.querySelector('[data-testid="navbar-trade-link"]'); if (a && a.previousElementSibling !== btn) a.before(btn); },
    DIALOGS: '[role="dialog"], [role="alertdialog"]',
    TOASTS: '[data-sonner-toast], [role="status"], [class*="toast"], [class*="Toast"]',
    pageLayout() {},
  };
  let sideAt = 0;

  // The order form = the smallest block holding the side toggle and the Amount field.
  let rootCache;
  function formRoot() {
    const amt = document.querySelector('[data-testid="place-order-size-input"]');
    if (rootCache?.isConnected && rootCache.contains(amt)) return rootCache;
    let el = amt;
    while (el && !el.querySelector?.('[data-testid="order-buy-button"]')) el = el.parentElement;
    return rootCache = el;
  }
  // The order form's submit button (not the side toggle / order-type tabs); `any` also takes Connect Wallet (for mounting).
  const SKIP = /^(order-(buy|sell)-button|select-order-type-|tpsl|reduce-only|coin-selector)/;
  function submitBtn(any) {
    const pb = $('place-order-button');
    if (pb) return pb;
    return [...(formRoot()?.querySelectorAll('button') || [])].find((b) => vis(b) && !SKIP.test(b.dataset.testid || '')
      && (any && /Connect Wallet/i.test(b.textContent) || /^(Place|Buy|Sell|Long|Short|Open)\b/i.test(b.textContent.trim()))) || null;
  }
  const usdUnit = () => /USD/i.test($('coin-selector')?.textContent || '');

  // orderBookDetails is normally loaded by the page itself; if it came before this script or from a cache, fetch it too.
  setTimeout(() => { if (!specAt) fetch('https://mainnet.zklighter.elliot.ai/api/v1/orderBookDetails').catch(() => {}); }, 4000); // the guard's fetch wrapper hands it to response()
})();
