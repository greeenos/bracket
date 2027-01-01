// The Mac app's stand-in for the Lighter tab (chrome.tabs of the terminal, extension/app.js): it keeps the ENTRY / SL
// lines of every market on screen, sizes the order by risk with the same maths as the extension (calc.js) and hands the finished bracket to the app,
// which signs it with your API key and sends it to Lighter. The key itself never comes here.
// The discipline rules are the extension's (calc.js): trades per day, the day's loss, a losing streak and the
// cooldown. They are judged on the account's own fills, which Lighter shows to anyone, so trades made while the
// app was shut count too. The stop goes to break-even while the app is open (see beOf). The Trade panel can set the
// market's leverage (setLev), which also changes what the margin allows the order to be.
(() => {
  const SLIP = 0.003, EXIT_SLIP = 0.01; // a market entry may fill up to 0.3 % past the last price; a stop / target up to 1 % past its trigger
  // The order as Lighter counts it: whole size steps, prices in ticks. An exit's limit sits past its trigger so it fills
  // (lighter-python, create_grouped_ioc_with_attached_sl_tp): below for a long's sell, above for a short's buy.
  const build = ({ id, dec }, { side, vol }, { entry, sl, tp, px }, market) => {
    const k = 10 ** dec, s = side === 'LONG' ? 1 : -1, int = (p) => Math.round(p * k);
    const exit = (p) => ({ trigger: int(p), price: int(p * (1 - s * EXIT_SLIP)) });
    return { market: id, isAsk: s < 0, base: vol, price: int(market ? (px || entry) * (1 + s * SLIP) : entry), ioc: !!market, sl: exit(sl), tp: tp > 0 ? exit(tp) : null };
  };
  // What a market order of `qty` would pay on average in this book ({ asks, bids }: price → size); 0 = the book doesn't hold that much.
  const fillPx = (book, buy, qty) => {
    let left = qty, cost = 0;
    for (const [p, s] of [...(buy ? book.asks : book.bids)].sort((a, b) => buy ? a[0] - b[0] : b[0] - a[0])) {
      const q = Math.min(left, s); cost += q * p; left -= q;
      if (left <= 1e-12) return cost / qty;
    }
    return 0;
  };
  // Size and target for the lines, or why there is none. acct: { avail, levs: { market id: leverage } }.
  // A market order is sized from where the book would fill it, never past the worst price it may take (SLIP).
  const plan = (m, acct, cfg, lines, market, book) => {
    const px = m.last || m.mark;
    if (!market || !book) return planAt(m, acct, cfg, lines, market, px);
    const p = planAt(m, acct, cfg, lines, market, px);
    if (!p.r) return p;
    const s = p.r.side === 'LONG' ? 1 : -1, worst = px * (1 + s * SLIP), est = fillPx(book, s > 0, p.r.qty) || worst;
    const at = s > 0 ? Math.min(est, worst) : Math.max(est, worst);
    return s * (at - px) > 0 ? { ...planAt(m, acct, cfg, lines, market, px, +at.toFixed(m.dec)), slip: s * (at - px) / px * 100 } : p;
  };
  const planAt = (m, acct, cfg, lines, market, px, fill = px) => {
    const entry = market ? fill : lines.entry, sl = lines.sl, lev = acct?.levs?.[m.id] || m.maxLev || 1, cs = 10 ** -m.sizeDec;
    const o = { balance: acct?.avail, riskPct: cfg.riskHold ? Infinity : cfg.risk, entry, sl, fOpen: market ? m.fT : m.fM, fClose: m.fT, fTp: m.fT, rr: cfg.rr, lev, cs, volScale: 0,
      maxVol: acct?.avail > 0 ? Math.floor(acct.avail * lev / (entry * cs)) : 0 };
    const r = rrSize(o), tp = rrTp(o), out = { entry, sl, tp: tp > 0 ? +tp.toFixed(m.dec) : null, px, o, r, lev, cs };
    if (!(entry > 0 && sl > 0 && entry !== sl)) out.why = 'ENTRY and SL need two different prices';
    else if (!acct) out.why = 'Reading your Lighter account…';
    else if (!(acct.avail > 0)) out.why = 'Nothing available to trade on this Lighter account';
    else if (!r || !(r.vol > 0)) out.why = `This risk is less than one ${m.symbol} size step: move SL closer or raise the risk`;
    else if (r.qty < m.minBase - cs / 2 || r.notional < m.minQuote) out.why = `Below Lighter's smallest ${m.symbol} order (${m.minBase} ${m.symbol}, ${m.minQuote} USD)`;
    return out;
  };
  // Why no new trade may open now ('' = it may), in the extension's order (rr-guard.js). r: rrRounds(), bal: the account's
  // collateral, waiting: entry orders not filled yet (each may still become a trade today).
  const guard = (c, r, bal, now, waiting = 0) => {
    const day0 = new Date(now).setHours(0, 0, 0, 0), mmss = (ms) => `${Math.floor(ms / 60e3)}:${String(Math.floor(ms / 1e3) % 60).padStart(2, '0')}`;
    const n = r.open.filter((x) => !x.openedAt || x.openedAt >= day0).length + r.closed.filter((x) => (x.openedAt || x.closedAt) >= day0).length + waiting; // open time unknown: counts
    // shortcut: a deposit or withdrawal today shifts the day's starting balance, read Lighter's transfers if that matters
    const pnl = r.closed.filter((x) => x.closedAt >= day0).reduce((a, x) => a + x.pnl, 0), dayBal = bal - pnl, lossPct = pnl < 0 && dayBal > 0 ? -pnl / dayBal * 100 : 0;
    const ls = rrLossStreak(r.closed, dayBal > 0 ? dayBal * c.risk / 100 : 0), pause = ls.lastAt + c.lossPauseMin * 60e3 - now;
    const left = (r.closed[0]?.closedAt || 0) + c.cooldownMin * 60e3 - now;
    return n >= c.maxTrades ? `Daily limit ${n}/${c.maxTrades}`
      : c.maxLossPct > 0 && lossPct >= c.maxLossPct ? `Daily loss limit −${lossPct.toFixed(2)} % (max ${c.maxLossPct} %)`
      : c.lossStreak > 0 && c.lossPauseMin > 0 && ls.n >= c.lossStreak && pause > 0 ? `${ls.n} SL in a row – pause ${mmss(pause)}`
      : left > 0 ? `Cooldown ${mmss(left)}` : '';
  };
  if (typeof module === 'object') module.exports = { build, plan, guard, fillPx };
  if (typeof location !== 'object' || !location.pathname.endsWith('/app.html')) return;

  const app = (m) => webkit.messageHandlers.trade.postMessage(m), listeners = [], emit = (m) => { for (const l of listeners) l(m); };
  const f = (x, d) => x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  let sym = '', market = false, key = { ready: false, msg: '' }, acct = null, sending = false, sent = '', keyAt = 0, acctAt = 0, acctOk = 0, levBusy = false, flatBusy = false;
  const plans = {}; // market symbol → its { entry, sl }: every market on screen keeps its own lines
  let hist = null, histAt = 0, histOk = 0, nOpen = -1; // the account's trades (rrRounds), when they were read, how many positions were open then
  const API = 'https://mainnet.zklighter.elliot.ai/api/v1';
  const sentAt = {}; // market symbol → { t, rest }: an entry Lighter took that the account doesn't show yet (at most 10 s)
  const waits = (s) => !!sentAt[s] && Date.now() - sentAt[s].t < 10e3 && !(acct?.open.some((p) => p.sym === s) || (acct?.rest[s] || 0) > sentAt[s].rest);
  // The order book of the market on screen, only while Market is on: what the fill is estimated from.
  let book = null, bookOf = null, bookOff = null;
  function watchBook(id) {
    if (id === bookOf) return;
    bookOff?.(); bookOff = book = null; bookOf = id;
    if (id != null) bookOff = LX.book(id, (b) => { if (bookOf === id) book = b; });
  }

  // The API key's own account (a wallet can have several): what is free to trade, each market's leverage, open positions.
  async function readAccount() {
    const d = await LX.raw(`/account?by=index&value=${key.account}`), a = d.accounts?.[0]; // shared with the account panel's read
    if (!a) return;
    const pos = a.positions || [];
    acctOk = Date.now();
    acct = { avail: +a.available_balance, coll: +a.collateral, wallet: a.l1_address, levs: Object.fromEntries(pos.filter((p) => +p.initial_margin_fraction > 0).map((p) => [p.market_id, Math.round(100 / +p.initial_margin_fraction)])),
      modes: Object.fromEntries(pos.map((p) => [p.market_id, +p.margin_mode === 1 ? 1 : 0])),
      rest: Object.fromEntries(pos.map((p) => [p.symbol, p.open_order_count || 0])), // orders resting in each market's book
      open: pos.filter((p) => +p.position !== 0).map((p) => ({ sym: p.symbol, side: p.sign > 0 ? 'LONG' : 'SHORT', entry: +p.avg_entry_price, size: Math.abs(+p.position) })) };
  }
  async function readTrades() {
    const d = await fetch(`${API}/trades?account_index=${key.account}&sort_by=timestamp&sort_dir=desc&limit=100`).then((r) => r.json());
    if (Array.isArray(d.trades)) { hist = rrRounds(d.trades, key.account); histOk = Date.now(); } // shortcut: the last 100 fills, follow next_cursor if a day ever holds more
  }
  function refresh() {
    const now = Date.now();
    if (now - keyAt > (key.ready ? 5000 : 1000)) { keyAt = now; app({ op: 'status' }).then((k) => { if (k.account !== key.account) acct = hist = null; key = k; publish(); }); }
    if (key.ready && now - acctAt > 3000) { acctAt = now; readAccount().then(publish, () => {}); }
    // every 15 s, and at once when a position opens or closes
    if (key.ready && acct && (now - histAt > 15000 || acct.open.length !== nOpen)) { histAt = now; nOpen = acct.open.length; readTrades().then(publish, () => {}); }
    for (const p of acct?.open || []) if (markets[p.sym]) beOf(p, markets[p.sym]); // every open trade, not only the one on screen
    // shortcut: works only while the app is open and its feed lives; Lighter's own stop stays behind it either way
    const watch = (cfg.fastSl && acct?.open.map((p) => p.sym)) || [];
    for (const k of watch) if (markets[k]) guards[k] ||= guardOf(k, markets[k].id);
    for (const k in guards) if (!watch.includes(k)) { guards[k](); delete guards[k]; }
    for (const k in stops) if (!acct?.open.some((p) => p.sym === k)) delete stops[k];
  }
  // SL to break-even (+ beLock R) once a trade has run beAt R: the app changes Lighter's own stop order, and only ever
  // towards profit; the TP stays. Asked again every 10 s until Lighter shows the new stop. Only while the app is open.
  // shortcut: no watcher on the server, add one if the stop must move with the phone's app shut
  // The app's own stop: Lighter fires its stop on the mark price, which can trail the trades by seconds. A price slEarly %
  // before the stop closes the position at once (reduce-only, Lighter's stop stays for whatever is left).
  // Quiet markets move without a trade (ETH 27.12.: the stop's own fill was the first print past it), so the middle of the
  // book and the mark price count too, whichever is nearer the stop.
  const guards = {}; // market symbol → ends its feeds
  function guardOf(s, id) {
    const offs = [LX.trades(id, (list, first) => { if (!first) fastStop(s, list); }), LX.book(id, (bk) => {
      const pos = acct?.open.find((p) => p.sym === s), m = markets[s];
      if (!pos || !m) return;
      let bid = 0, ask = Infinity;
      for (const p of bk.bids.keys()) if (p > bid) bid = p;
      for (const p of bk.asks.keys()) if (p < ask) ask = p;
      if (!(bid > 0 && ask > bid && ask - bid < bid * 0.001)) return; // half-read or thin book: no price in it
      const mid = (bid + ask) / 2, mark = m.mark > 0 && LX.fresh(m.at) ? m.mark : mid;
      fastStop(s, [{ price: pos.side === 'LONG' ? Math.min(mid, mark) : Math.max(mid, mark), t: Date.now() }]);
    })];
    return () => offs.forEach((off) => off());
  }
  function fastStop(s, list) {
    const pos = acct?.open.find((p) => p.sym === s), b = stops[s], m = markets[s];
    if (!pos || !m || !(b?.fast > 0) || !key.ready || Date.now() < (b.next || 0)) return;
    const k = pos.side === 'LONG' ? 1 : -1, trig = b.fast * (1 + k * cfg.slEarly / 100);
    // Armed once the price has been on the safe side of this stop: one moved past the entry must not fire at once.
    if (b.armOf !== b.fast) { b.armOf = b.fast; b.armed = k * (pos.entry - trig) > 0; }
    for (const t of list) {
      if (k * (t.price - trig) > 0) { b.armed = true; continue; }
      if (!b.armed) continue;
      b.next = Infinity;
      emit({ rr: 'event', kind: 'fast', sym: s, at: t.t });
      const failed = (why) => { b.next = Date.now() + 1000; if (!b.toldFail) { b.toldFail = true; emit({ rr: 'event', kind: 'toast', text: `${s}: the fast stop didn’t close the trade (${why}). Trying again, the stop on Lighter stays.` }); } };
      app({ op: 'flat', keep: true, market: m.id, close: { base: Math.round(pos.size * 10 ** m.sizeDec), isAsk: k > 0, price: Math.round(t.price * (1 - k * EXIT_SLIP) * 10 ** m.dec) } })
        .then((r) => { if (r.ok) b.next = Date.now() + 3000; else failed(r.msg); }, (e) => failed(e.message || e)).finally(() => { acctAt = histAt = 0; });
      return;
    }
  }
  const stops = {}; // market symbol → { sl: the stop Lighter holds, note, at, busy, trigger, tried, fail }
  function beOf(pos, m) {
    if (stops[pos.sym]?.of !== `${pos.side}${pos.entry}`) stops[pos.sym] = { of: `${pos.side}${pos.entry}` }; // another trade: nothing known of the last one's stop
    const b = stops[pos.sym], now = Date.now(), s = pos.side === 'LONG' ? 1 : -1, k = 10 ** m.dec, f2 = (x) => f(x, m.dec);
    const calc = () => b.sl > 0 ? rrBreakEven({ side: pos.side, avg: pos.entry, sl: b.sl, last: m.last || m.mark, at: cfg.beAt, lock: cfg.beLock, fOpen: m.fT, fClose: m.fT, fTp: m.fT, tick: 1 / k, dec: m.dec }) : null;
    const due = () => Date.now() - (b.tried || 0) >= 10e3, x = calc();
    // The stop is read every 5 s, and at once when the trade gets to its trigger: a move is only ever asked for right after a fresh read.
    if (!b.busy && (now - (b.at || 0) > 5000 || (x?.hit && due()))) {
      b.at = now; b.busy = true;
      app({ op: 'stop', market: m.id }).then((r) => {
        if (r.ok && r.sl > 0 && b.held > 0 && r.sl !== b.held) emit({ rr: 'event', kind: 'note', text: `${pos.sym} ${pos.side}: stop loss moved ${s * (r.sl - pos.entry) >= 0 ? 'to break-even' : 'to'} ${f2(r.sl)}` });
        if (r.ok) b.fast = r.sl; // the last stop known to be there, also while a read fails
        b.sl = r.ok ? r.sl : undefined; if (b.sl > 0) b.held = b.sl; b.note = r.ok ? (r.sl > 0 ? '' : 'No stop loss on this trade: set one on Lighter') : `Stop not read: ${r.msg}`;
        const y = calc();
        if (!y?.hit || !due()) return;
        b.tried = Date.now();
        return app({ op: 'be', market: m.id, trigger: Math.round(y.price * k), price: Math.round(y.price * (1 - s * EXIT_SLIP) * k) }).then((r2) => { b.fail = r2.ok ? '' : ` · move failed: ${r2.msg}, retrying`; b.at = 0; });
      }).catch(() => {}).finally(() => { b.busy = false; });
    }
    // The stop is a limit order up to 1 % past its trigger (Lighter refuses one too far from it, 21735): a jump over that
    // leaves the position open, so say it out loud.
    if (b.held > 0 && s * ((m.last || m.mark) - b.held * (1 - s * EXIT_SLIP)) < 0) {
      if (!b.told) { b.told = true; emit({ rr: 'event', kind: 'toast', text: `${pos.sym} jumped past its stop and the position is still open. Close it now.` }); }
      return { text: `Price is past the stop ${f2(b.held)} and the position is still open: close it now` };
    }
    b.told = false;
    if (!(b.sl > 0)) return { text: b.note || '' };
    if (!x) return s * (b.sl - pos.entry) >= 0 ? { trigger: b.trigger, hit: true, text: `SL at break-even+ ${f2(b.sl)} ✓` } : {};
    b.trigger = x.trigger;
    return { ...x, text: `SL ${f2(b.sl)} → ${f2(x.price)} at 1:${cfg.beAt} (${f2(x.trigger)})${b.fail || ''}` };
  }
  const sim = () => cfg.simOn && cfg.simCap > 0 ? cfg.simCap : 0; // simulated capital: only the planning uses it, the rules judge the real account
  // One market's plan: its lines (a long with a 0.5 % stop to start from), the size they give and its open trade. null = no price yet.
  function planOf(s) {
    const m = markets[s], px = m?.last || m?.mark;
    if (!(px > 0)) return null;
    if (!(plans[s]?.entry > 0 && plans[s].sl > 0)) plans[s] = { entry: +px.toFixed(m.dec), sl: +(px * 0.995).toFixed(m.dec) };
    const p = plan(m, sim() ? { ...acct, avail: sim() } : acct, cfg, plans[s], market, s === sym ? book : null), r = p.r, pos = acct?.open.find((x) => x.sym === s), be = pos ? beOf(pos, m) : {};
    const view = { lines: { entry: p.entry, sl: p.sl, tp: p.tp }, calc: { fOpen: p.o.fOpen, fClose: p.o.fClose, fTp: p.o.fTp },
      position: pos ? { sym: s, side: pos.side, entry: pos.entry, beTrigger: be.trigger ?? null, beAt: cfg.beAt, beHit: !!be.hit, sl: stops[s]?.sl || null } : null };
    if (r) view.texts = cfg.labelValues ? { entry: `${sim() ? 'SIM · ' : ''}ENTRY · ${(r.vol * p.cs).toFixed(m.sizeDec)} ${s}`, sl: `SL · −${f(r.risk, 2)} USDT`, tp: `TP ${cfg.rr}R · +${f(r.profit, 2)} USDT` } : {};
    return { m, p, pos, be, view };
  }
  function state() {
    const base = { site: 'Lighter', symbol: sym };
    watchBook(market && key.ready ? markets[sym]?.id : null);
    if (!key.ready) return { ...base, block: key.msg || 'Checking your Lighter API key…' };
    // The other markets on screen show their own lines too; orders go to `sym`. A market no chart shows any more forgets its lines.
    const shown = new Set(panes.map((x) => x.st.sym));
    for (const k in plans) if (k !== sym && !shown.has(k)) delete plans[k];
    base.others = [...shown].filter((x) => x !== sym).flatMap((x) => { const o = planOf(x); return o ? [{ symbol: x, ...o.view }] : []; });
    const now = planOf(sym);
    if (!now) return { ...base, warns: [`Waiting for ${sym} prices…`] };
    const { m, p, pos, be, view } = now, r = p.r;
    const no = hist && acct ? guard(cfg, hist, acct.coll, Date.now(), waiting()) : '';
    if (acct && (!hist || Date.now() - histOk > 60e3)) p.why ||= 'Reading your trades for the discipline rules…';
    if (acct && Date.now() - acctOk > 20e3) p.why ||= 'Lighter isn’t answering about your account: orders wait';
    if (market && !LX.fresh(m.at)) p.why ||= `No live ${sym} price: a market order waits for it`;
    // A rule that says no (block) stops a trade from opening, not its planning: the lines stay and can be moved.
    // The market's leverage on this account (null = never set, Lighter then uses the market's maximum) and the most it allows.
    const lever = acct ? { cur: acct.levs[m.id] ?? null, max: m.maxLev, mode: acct.modes[m.id] ? 'isolated' : 'cross', busy: levBusy } : null;
    // openSyms: break-even needs their live price (app.js subscribes it); acct: the account panel reads that same account.
    const s = { ...base, ...(no && { block: no }), lever, wallet: acct?.wallet, openSyms: acct?.open.map((x) => x.sym), acct: key.account ?? undefined, ...view,
      sim: sim(), avail: acct?.avail, hold: sim() ? 'Simulated capital: orders are off. Press Sim to trade your real balance.' : pos && cfg.tradeLock ? `A ${sym} position is open: one trade at a time (trade lock)`
        : !cfg.tradeLock || pos ? '' : waits(sym) ? `Your last ${sym} order isn’t on the account yet` : acct?.rest[sym] ? `A ${sym} order is already waiting in the book: cancel it first (trade lock)` : '',
      warns: [p.why, r?.capped && !cfg.riskHold && `Your margin allows only ${f(r.riskPct, 2)} % risk here`,
        now.p.slip >= 0.05 && `Expected fill ${f(p.entry, m.dec)}, ${f(p.slip, 2)} % past the last price: the size counts with it`, be.text].filter(Boolean) };
    if (!r) return s;
    const qty = (r.vol * p.cs).toFixed(m.sizeDec);
    s.hud = { side: r.side, mode: market ? 'Market' : 'Limit', margin: `${acct?.levs?.[m.id] ? '' : 'max '}${p.lev}x`, qty, coin: sym, risk: f(r.risk, 2), riskPct: f(r.riskPct, 2),
      reward: p.tp ? f(r.profit, 2) : null, rr: cfg.rr, entry: f(p.entry, m.dec), sl: `${f(p.sl, m.dec)} · ${f(r.distPct, 2)} %`, tp: p.tp ? f(p.tp, m.dec) : null, ready: !p.why, maxRisk: r.maxRiskPct };
    s.order = p.why || sim() ? null : build(m, r, p, market); // not shown: what open() sends
    return s;
  }
  // Entries that may still fill: resting in markets without a position, and those just sent.
  const waiting = () => Object.entries(acct.rest).reduce((n, [s, k]) => n + (acct.open.some((p) => p.sym === s) ? 0 : k), 0) + Object.keys(sentAt).filter(waits).length;
  function publish() {
    const s = state(), j = JSON.stringify(s);
    if (j !== sent) { sent = j; emit({ rr: 'state', ...s, order: undefined }); }
    return s;
  }
  async function open(side) {
    const say = (ok, msg) => emit({ rr: 'event', kind: 'open', ok, msg });
    const s = state(), h = s.hud;
    if (sending) return say(false, 'The last order is still on its way');
    if (s.block || s.hold) return say(false, s.block || s.hold);
    if (!h) return say(false, s.warns[0] || 'Not ready');
    if (h.side !== side) return say(false, `The lines are set for a ${h.side}. Move SL to the other side of entry for a ${side}.`);
    if (!s.order) return say(false, s.warns[0]);
    const to = sym;
    sending = true; say(null, `Sending ${side} ${h.qty} ${sym}…`);
    const t0 = Date.now(); // how long Lighter took to take the order is shown with its answer
    try {
      const res = await app({ op: 'open', ...s.order });
      if (res.ok) sentAt[to] = { t: Date.now(), rest: acct?.rest[to] || 0 };
      say(res.ok, res.ok ? `${side} ${h.qty} ${sym} sent to Lighter (${market ? 'market' : `limit ${h.entry}`}, SL ${h.sl.split(' ')[0]}${h.tp ? `, TP ${h.tp}` : ''}) · ${Date.now() - t0} ms` : `Lighter: ${res.msg}`);
    } catch (e) { say(false, `Not sent: ${e.message || e}`); }
    sending = false; acctAt = 0;
  }
  // A new leverage for the market on screen: one signed UpdateLeverage, margin mode kept. Allowed while a rule blocks
  // new trades (it opens nothing); Lighter refuses what the market or an open position's margin can't take.
  async function setLev(lev) {
    const say = (ok, msg) => emit({ rr: 'event', kind: 'lev', ok, msg }), m = markets[sym];
    if (levBusy) return say(false, 'The last leverage change is still on its way');
    if (!key.ready || !acct || !m) return say(false, key.msg || 'Reading your Lighter account…');
    if (!(Number.isInteger(lev) && lev >= 1 && lev <= m.maxLev)) return say(false, `${sym} leverage is a whole number from 1x to ${m.maxLev}x`);
    if (acct.levs[m.id] === lev) return say(true, `${sym} is already at ${lev}x`);
    levBusy = true; say(null, `Setting ${sym} leverage to ${lev}x…`); publish();
    try {
      const res = await app({ op: 'lev', market: m.id, lev, mode: acct.modes[m.id] || 0 });
      if (res.ok) acct.levs[m.id] = lev; // shown at once, the next account read confirms it
      say(res.ok, res.ok ? `${sym} leverage set to ${lev}x on Lighter` : `Lighter: ${res.msg}`);
    } catch (e) { say(false, `Not sent: ${e.message || e}`); }
    levBusy = false; acctAt = 0; publish();
  }
  // Flat in the market on screen: its position closed reduce-only at up to 1 % past the last price, then its resting
  // orders cancelled (the app does both, and cancels nothing if the close fails). Allowed while a rule blocks: it opens nothing.
  async function goFlat() {
    const say = (ok, msg) => emit({ rr: 'event', kind: 'flat', ok, msg }), m = markets[sym], pos = acct?.open.find((x) => x.sym === sym), px = m?.last || m?.mark;
    if (flatBusy) return say(false, 'Still closing');
    if (!key.ready || !acct || !(px > 0)) return say(false, key.msg || 'Reading your Lighter account…');
    const s = pos?.side === 'LONG' ? 1 : -1;
    const close = pos ? { base: Math.round(pos.size * 10 ** m.sizeDec), isAsk: s > 0, price: Math.round(px * (1 - s * EXIT_SLIP) * 10 ** m.dec) } : null;
    flatBusy = true; say(null, pos ? `Closing ${sym} ${pos.side}…` : `Cancelling ${sym} orders…`);
    try { const r = await app({ op: 'flat', market: m.id, close }); say(r.ok, `${sym}: ${r.msg}`); } catch (e) { say(false, `Not sent: ${e.message || e}`); }
    flatBusy = false; delete sentAt[m.symbol]; acctAt = 0; histAt = 0;
  }
  function handle(m) {
    if (m.type === 'hello') sym ||= active?.st.sym || 'BTC';
    else if (m.type === 'symbol' && markets[m.base]) sym = m.base;
    else if (m.type === 'mode') market = m.mode === 'market';
    else if (m.type === 'reset') delete plans[sym];
    else if (m.type === 'account') acctAt = 0; // a position opened or closed: read it now
    else if (m.type === 'move' && m.price > 0 && (m.k === 'entry' || m.k === 'sl') && markets[m.sym || sym]) (plans[m.sym || sym] ||= {})[m.k] = m.price;
    else if (m.type === 'open') return void open(m.side);
    else if (m.type === 'lev') return void setLev(m.lev);
    else if (m.type === 'flat') return void goFlat();
    refresh(); publish();
  }
  // The terminal looks for a Lighter tab and connects to it: this is that tab.
  chrome.tabs = {
    query: async () => [{ id: 1, lastAccessed: Date.now() }],
    connect: () => ({ onMessage: { addListener: (l) => listeners.push(l) }, onDisconnect: { addListener() {} }, postMessage: (m) => queueMicrotask(() => handle(m)) }),
  };
})();
