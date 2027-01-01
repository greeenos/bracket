// Lighter public API for the Bracket workspace (app.html): markets, candles, an account by wallet address, and one shared
// WebSocket for order books, trades and liquidations. Everything here is public – no login, no keys. CORS is open (*).
globalThis.LX = (() => {
  const API = 'https://mainnet.zklighter.elliot.ai/api/v1', WS = 'wss://mainnet.zklighter.elliot.ai/stream';
  // Chart timeframes Lighter serves (1w isn't one): button value -> [API resolution, seconds].
  const RES = { 1: ['1m', 60], 5: ['5m', 300], 15: ['15m', 900], 30: ['30m', 1800], 60: ['1h', 3600], 240: ['4h', 14400], 720: ['12h', 43200], '1D': ['1d', 86400] };
  const get = (path) => fetch(API + path, { signal: AbortSignal.timeout(15e3) }).then((r) => { if (!r.ok) throw Error(`HTTP ${r.status} ${path.split('?')[0]}`); return r.json(); });
  // A GET for a server that may be busy (the order-flow collector): up to 3 tries with 20 / 40 / 60 s to answer, 2 s then 8 s
  // apart (`wait` scales that), while alive() says the asker still wants it. null when it never answers or refuses (4xx).
  const json = async (url, alive = () => true, wait = 2000) => {
    for (let i = 0; ; i++) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(20e3 * (i + 1)) });
        if (r.ok) return await r.json();
        if (r.status < 500) return null;
      } catch {}
      if (i === 2 || !alive()) return null;
      await new Promise((f) => setTimeout(f, wait * (i + 1) ** 2));
      if (!alive()) return null;
    }
  };
  // The same answer for everyone asking within 2.5 s: the Mac / phone engine and the account panel read the same account.
  const recent = new Map();
  const raw = (path) => { const c = recent.get(path); if (c && Date.now() - c.at < 2500) return c.p; const p = get(path); recent.set(path, { at: Date.now(), p }); p.catch(() => recent.delete(path)); return p; };

  // The numbers that move: last / mark / index price, 24 h change (%), range and volume (USD), open interest, funding (% per hour).
  const num = (v) => v == null || v === '' ? undefined : +v;
  const stat = (x) => Object.fromEntries(Object.entries({ last: num(x.last_trade_price), mark: num(x.mark_price), index: num(x.index_price), chg: num(x.daily_price_change),
    hi: num(x.daily_price_high), lo: num(x.daily_price_low), vol24: num(x.daily_quote_token_volume), oiUsd: num(x.open_interest_usd),
    funding: num(x.current_funding_rate ?? x.funding_rate) }).filter(([, v]) => v !== undefined));
  // Perp markets by symbol. Max leverage = 1 / the lowest initial margin fraction (in 1/10000: 200 = 2 % = 50x).
  let marketsP = null;
  const markets = () => marketsP ??= get('/orderBookDetails').then((d) => {
    const m = {};
    for (const x of d.order_book_details || []) if (x.market_type === 'perp' && x.status === 'active') m[x.symbol] = {
      id: x.market_id, symbol: x.symbol, dec: x.price_decimals, sizeDec: x.size_decimals,
      maxLev: Math.floor(10000 / (x.min_initial_margin_fraction || 10000)), minBase: +x.min_base_amount, minQuote: +x.min_quote_amount,
      fM: +x.maker_fee / 100, fT: +x.taker_fee / 100, ...stat(x),
    };
    return m;
  }).catch((e) => { marketsP = null; throw e; });

  // The last `count` bars up to `end` (ms): [time s, open, high, low, close, volume (base)]. Lighter serves 500 per request,
  // so more than that is fetched page by page, newest first.
  async function candles(id, res, count = 500, end = Date.now()) {
    const [r, sec] = RES[res] || RES[1];
    let out = [];
    while (out.length < count) {
      const n = Math.min(500, count - out.length);
      const d = await get(`/candles?market_id=${id}&resolution=${r}&start_timestamp=${end - n * sec * 1000}&end_timestamp=${end}&count_back=${n}`);
      const page = (d.c || []).map((x) => [x.t / 1000, x.o, x.h, x.l, x.c, x.v]).filter((x) => !out.length || x[0] < out[0][0]);
      if (!page.length) break;
      out = [...page, ...out]; end = page[0][0] * 1000 - 1;
      if (page.length < n) break;
    }
    return out;
  }

  const posOf = (p) => ({
    sym: p.symbol, id: p.market_id, side: p.sign > 0 ? 'LONG' : 'SHORT', size: Math.abs(+p.position), entry: +p.avg_entry_price,
    value: +p.position_value, upnl: +p.unrealized_pnl, liq: +p.liquidation_price || null, lev: +p.initial_margin_fraction > 0 ? Math.round(100 / +p.initial_margin_fraction) : null,
  });
  // Main account of a wallet (or the account with this index): equity, free margin and the open positions.
  async function account(addr) {
    const d = await raw(typeof addr === 'number' ? `/account?by=index&value=${addr}` : `/account?by=l1_address&value=${encodeURIComponent(addr)}`);
    if (!Array.isArray(d.accounts)) throw Error(d.message || 'Account unavailable');
    const a = d.accounts.sort((x, y) => +y.total_asset_value - +x.total_asset_value)[0];
    if (!a) return null;
    return {
      index: a.index, equity: +a.total_asset_value, avail: +a.available_balance, im: +a.cross_initial_margin_requirement || 0,
      positions: (a.positions || []).filter((p) => +p.position !== 0).map(posOf),
    };
  }

  // ---- one WebSocket, channels shared by every window; resubscribed after a drop, pinged so it stays open ----
  // A socket that goes quiet (sleep, Wi-Fi change, a drop nobody closes) is replaced; so is every socket after 30 min,
  // which brings fresh order book snapshots (one missed delete would otherwise leave a level there all day).
  const subs = new Map(); // 'order_book/1' -> Set(fn)
  let ws = null, lastMsg = 0, openedAt = 0, gotAt = 0; // gotAt: the last message on any socket (lastMsg also restarts with a new one)
  const send = (m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
  function open() {
    ws = new WebSocket(WS); openedAt = lastMsg = Date.now();
    ws.onopen = () => { for (const ch of subs.keys()) send({ type: 'subscribe', channel: ch }); };
    ws.onmessage = (e) => {
      lastMsg = gotAt = Date.now();
      let m; try { m = JSON.parse(e.data); } catch { return; }
      const fns = m.channel && subs.get(m.channel.replace(':', '/'));
      if (fns) for (const fn of fns) fn(m);
    };
    ws.onclose = () => { ws = null; if (subs.size) setTimeout(() => { if (!ws && subs.size) open(); }, 1000); };
  }
  setInterval(() => send({ type: 'ping' }), 60e3);
  setInterval(() => {
    const now = Date.now();
    if (ws && subs.size && (now - lastMsg > 20e3 || now - openedAt > 30 * 60e3)) { ws.onclose = null; ws.close(); ws = null; open(); }
  }, 5e3);
  // Live data flowing: a message in the last 20 s (only meaningful while something is subscribed).
  const live = () => !!ws && ws.readyState === 1 && Date.now() - gotAt < 20e3;
  // Is a number that came at `at` still the market's? Lighter sends a market's stats when they change (a quiet one: once a
  // minute) and at every subscribe, so: it came on the socket that is alive now.
  const fresh = (at) => live() && at >= openedAt;
  function sub(ch, fn) {
    let s = subs.get(ch);
    if (!s) { subs.set(ch, s = new Set()); if (!ws) open(); else send({ type: 'subscribe', channel: ch }); }
    s.add(fn);
    return () => { s.delete(fn); if (!s.size) { subs.delete(ch); send({ type: 'unsubscribe', channel: ch }); } };
  }

  // Order book per market, kept whole (snapshot on subscribe, then changes; size 0 = level gone). fn(book) on every change.
  const books = new Map();
  function book(id, fn) {
    let b = books.get(id);
    if (!b) {
      b = { asks: new Map(), bids: new Map(), fns: new Set(), at: 0 };
      books.set(id, b);
      b.off = sub(`order_book/${id}`, (m) => {
        const ob = m.order_book;
        if (!ob) return;
        if (m.type === 'subscribed/order_book') { b.asks.clear(); b.bids.clear(); }
        for (const side of ['asks', 'bids']) for (const l of ob[side] || []) {
          const p = +l.price, s = +l.size;
          if (s > 0) b[side].set(p, s); else b[side].delete(p);
        }
        b.at = Date.now();
        for (const f of b.fns) f(b);
      });
    }
    b.fns.add(fn);
    if (b.at) fn(b);
    return () => { b.fns.delete(fn); if (!b.fns.size) { b.off(); books.delete(id); } };
  }

  // Trades and liquidations per market: fn(trades) with { id, t (ms), price, size, usd, buy (taker bought), liq }.
  // A liquidated short is bought back (is_maker_ask true), a liquidated long sold.
  // The first message after subscribing carries the recent history; ids are unique, so callers can drop repeats.
  const norm = (x, liq) => ({ id: x.trade_id, t: x.timestamp, price: +x.price, size: +x.size, usd: +x.usd_amount, buy: !!x.is_maker_ask, liq }); // maker = the ask → the taker bought
  // One subscription per market, shared: whoever joins later (a tape opened next to a running chart) gets the last 200 trades at once.
  const tapes = new Map();
  function trades(id, fn) {
    let t = tapes.get(id);
    if (!t) {
      t = { recent: [], fns: new Set() };
      tapes.set(id, t);
      t.off = sub(`trade/${id}`, (m) => {
        const list = [...(m.trades || []).map((x) => norm(x, x.type === 'liquidation')), ...(m.liquidation_trades || []).map((x) => norm(x, true))].sort((a, b) => a.t - b.t);
        if (!list.length) return;
        const first = m.type === 'subscribed/trade';
        t.recent = first ? list : [...t.recent, ...list].slice(-200);
        for (const f of t.fns) f(list, first);
      });
    }
    t.fns.add(fn);
    if (t.recent.length) fn(t.recent.slice(), true);
    return () => { t.fns.delete(fn); if (!t.fns.size) { t.off(); tapes.delete(id); } };
  }

  // Live numbers of one market: fn({ SYMBOL: { last, mark, chg, … } }). Per market, not market_stats/all: that one
  // carries every market several times a second (~145 KB/s, most of a phone's data).
  const stats = (id, fn) => sub(`market_stats/${id}`, (m) => { const x = m.market_stats; if (x?.symbol) fn({ [x.symbol]: { ...stat(x), at: Date.now() } }); });

  // An account as it changes: fn({ positions }) with the markets that changed (size 0 = closed), fn({ equity, avail }).
  const follow = (index, fn) => {
    const offs = [sub(`account_all/${index}`, (m) => { const l = Object.values(m.positions || {}); if (l.length) fn({ positions: l.map(posOf) }); }),
      sub(`user_stats/${index}`, (m) => { const x = m.stats; if (x) fn({ equity: num(x.portfolio_value), avail: num(x.available_balance) }); })];
    return () => offs.forEach((off) => off());
  };

  // An account's own fills, newest first (public). known: what an earlier call returned, only newer ones are read then.
  // shortcut: at most 10 pages (1,000 fills) a read, `more` = there are older ones; raise it when that hides trades you need.
  const fills = async (index, known = { list: [], more: false }) => {
    const seen = new Set(known.list.map((t) => t.trade_id_str || t.trade_id)), list = [];
    let cursor = '', met = false;
    for (let i = 0; i < 10 && !met; i++) {
      const d = await get(`/trades?account_index=${index}&sort_by=timestamp&sort_dir=desc&limit=100${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
      if (!Array.isArray(d.trades)) throw Error(d.message || 'Trade history unavailable');
      for (const t of d.trades) {
        const id = t.trade_id_str || t.trade_id;
        if (seen.has(id)) met = true;
        else list.push(t);
      }
      cursor = d.trades?.length === 100 ? d.next_cursor : ''; if (!cursor) break;
    }
    // Ten pages without meeting the known ones leave a hole: those are dropped rather than joined across it.
    return met ? { list: [...list, ...known.list], more: known.more } : { list, more: !!cursor };
  };
  return { RES, markets, candles, account, follow, fills, book, trades, stats, live, fresh, raw, json, forget: () => recent.clear() };
})();
