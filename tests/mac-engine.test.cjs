// mac/engine.js: the Mac app's order engine sizes by risk like the extension and builds the bracket Lighter gets.
// The app (signing, sending) and Lighter's account API are played here; nothing leaves this process.
const assert = require('node:assert'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), wait = () => new Promise((r) => setTimeout(r, 5));

(async () => {
  // ---- the order in Lighter's units (prices in ticks, size in steps), exits past their trigger on the filling side
  const { build } = require('../mac/engine.js'), eth = { id: 0, dec: 2 };
  assert.deepEqual(build(eth, { side: 'SHORT', vol: 1000 }, { entry: 2500, sl: 5000, tp: 1500 }, false),
    { market: 0, isAsk: true, base: 1000, price: 250000, ioc: false, sl: { trigger: 500000, price: 505000 }, tp: { trigger: 150000, price: 151500 } });
  assert.deepEqual(build(eth, { side: 'LONG', vol: 5 }, { entry: 2000, sl: 1900, tp: null }, true),
    { market: 0, isAsk: false, base: 5, price: 200600, ioc: true, sl: { trigger: 190000, price: 188100 }, tp: null }); // market: up to 0.3 % past the last price

  // ---- the account's fills as trades, and what the discipline rules make of them
  const { guard } = require('../mac/engine.js'), { rrRounds: rounds } = require('../extension/calc.js'), T0 = new Date(2026, 11, 20, 10).getTime(), MIN = 60e3;
  const F = (timestamp, sell, size, price, before, quote, fee = 0) => ({ timestamp, market_id: 1, market_symbol: 'BTC', size: String(size), price: String(price), usd_amount: String(size * price),
    ask_account_id: sell ? 77 : 5, bid_account_id: sell ? 5 : 77, is_maker_ask: !sell, taker_position_size_before: String(before), taker_entry_quote_before: String(quote), taker_fee: fee });
  const day = [F(T0 + 30 * MIN, false, 0.03, 47100, -0.02, 940), F(T0 + 20 * MIN, true, 0.02, 47000, 0, 0), // a short, bought back with a loss and on into a long
    F(T0 + 10 * MIN, true, 0.01, 46765, 0.01, 470), F(T0, false, 0.01, 47000, 0, 0),                       // a long stopped out
    F(T0 - 1440 * MIN, true, 0.01, 48000, 0.01, 470, 100)];                                               // yesterday's close of a long opened before these fills
  const r = rounds(day, 77), near = (a, b) => Math.abs(a - b) < 1e-6;
  assert.deepEqual(r.closed.map((x) => [x.side, x.openedAt, x.closedAt]), [['SHORT', T0 + 20 * MIN, T0 + 30 * MIN], ['LONG', T0, T0 + 10 * MIN], ['LONG', 0, T0 - 1440 * MIN]]);
  assert(near(r.closed[0].pnl, -2) && near(r.closed[1].pnl, -2.35) && near(r.closed[2].pnl, 10 - 0.048), JSON.stringify(r.closed)); // 100 millionths of 480 USD in fees
  assert.deepEqual(r.open, [{ sym: 'BTC', side: 'LONG', size: 0, cost: 0, got: 0, pnl: 0, fee: 0, openedAt: T0 + 30 * MIN }]);
  assert(near(r.closed[1].size, 0.01) && near(r.closed[1].entry, 47000) && near(r.closed[1].exit, 46765) && near(r.closed[2].fee, 0.048), JSON.stringify(r.closed)); // what the History tab lists
  assert.deepEqual(rounds(day.map((t) => ({ ...t, ask_account_id: t.bid_account_id, bid_account_id: t.ask_account_id })), 77).closed, []); // the other side of those fills was the maker: no position data of ours in them
  // Why a trade closed: the order of its last fill, by its exact id. Too big for a JS number without the string = unknown.
  const why = (id) => rounds(day.map((t) => t.timestamp === T0 + 10 * MIN ? { ...t, ...id } : t), 77, { '1:9001': 'SL', '1:9007199254740993': 'TP' }).closed[1].reason;
  assert.deepEqual([why({ ask_id: 9001 }), why({ ask_id: 9002 }), why({ ask_id: 2 ** 53 + 2, ask_id_str: '9007199254740993' }), why({ ask_id: 2 ** 53 })], ['SL', undefined, 'TP', undefined]);
  const rule = { risk: 2, maxTrades: 3, cooldownMin: 15, maxLossPct: 3, lossStreak: 2, lossPauseMin: 60 }, at = T0 + 31 * MIN;
  globalThis.rrLossStreak = require('../extension/calc.js').rrLossStreak; // calc.js is a page script: its functions are globals there
  assert.equal(guard(rule, r, 100, at), 'Daily limit 3/3');                                                    // two closed today + the one running
  assert.equal(guard({ ...rule, maxTrades: 10 }, r, 100, at), 'Daily loss limit −4.17 % (max 3 %)');           // −4.35 on a day that began with 104.35
  assert.equal(guard({ ...rule, maxTrades: 10, maxLossPct: 0 }, r, 100, at), '2 SL in a row – pause 59:00');   // yesterday's win ends the streak
  assert.equal(guard({ ...rule, maxTrades: 10, maxLossPct: 0, lossStreak: 0 }, r, 100, at), 'Cooldown 14:00');
  assert.equal(guard({ ...rule, maxTrades: 10, maxLossPct: 0, lossStreak: 0 }, r, 100, T0 + 50 * MIN), '');
  assert.equal(guard({ ...rule, maxTrades: 10, maxLossPct: 0, lossStreak: 0 }, r, 100, T0 + 50 * MIN), ''); // any risk

  // ---- the engine as the terminal drives it
  let key = { ready: false, account: null, msg: 'Add your Lighter API key: menu Bracket → Lighter API Key…' }, pos = '0', answer = { ok: true, msg: '0xhash' }, fills = [], stop = { ok: true, sl: null }, imf = '5.00', mmode = 0, levAnswer = { ok: true, msg: '0xlev' };
  let tape = null, bookFn = null, live = true, resting = 0, onBook = null, book = null, down = false; const orders = [], got = [], moves = [], levs = [], flats = [];
  const ctx = vm.createContext({
    location: { pathname: '/app.html' }, chrome: {}, queueMicrotask, Date, Math, JSON, Object,
    markets: { BTC: { id: 1, symbol: 'BTC', dec: 1, sizeDec: 5, maxLev: 50, minBase: 0.0002, minQuote: 10, fM: 0, fT: 0, last: 47000 }, ETH: { id: 0, symbol: 'ETH', dec: 2, sizeDec: 4, maxLev: 50, minBase: 0.005, minQuote: 10, fM: 0, fT: 0, last: 1550 } },
    cfg: { risk: 2, rr: 2, beAt: 5, beLock: 0.1, tradeLock: true, labelValues: true, maxTrades: 3, cooldownMin: 15, maxLossPct: 3, lossStreak: 2, lossPauseMin: 60 }, active: { st: { sym: 'BTC' } }, panes: [],
    webkit: { messageHandlers: { trade: { postMessage: async (m) => m.op === 'status' ? key : m.op === 'stop' ? stop : m.op === 'be' ? (moves.push(m), { ok: true, msg: '' }) : m.op === 'lev' ? (levs.push(m), levAnswer) : m.op === 'flat' ? (flats.push(m), { ok: true, msg: 'position closed · 2 of 2 orders cancelled' }) : (orders.push(m), answer) } } },
    fetch: async (url) => ({ json: async () => /\/trades\?account_index=77&/.test(url) ? { trades: fills } : (assert.match(url, /account\?by=index&value=77$/), { accounts: [{ available_balance: '70', collateral: '70', l1_address: '0xabc',
      positions: [{ market_id: 1, symbol: 'BTC', initial_margin_fraction: imf, margin_mode: mmode, open_order_count: resting, position: pos, sign: 1, avg_entry_price: '47000' }] }] }) }),
  });
  ctx.LX = { raw: (p) => down ? Promise.reject(Error('down')) : ctx.fetch(`https://mainnet.zklighter.elliot.ai/api/v1${p}`).then((r) => r.json()), fresh: () => live, trades: (id, fn) => { tape = fn; return () => { tape = null; }; },
    book: (id, fn) => { onBook = id; bookFn = fn; if (book) fn(book); return () => { onBook = null; }; } }; // lighter.js's shared read, without its sockets
  vm.runInContext(read('extension/calc.js'), ctx); vm.runInContext(read('mac/engine.js'), ctx);
  const port = ctx.chrome.tabs.connect(1, { name: 'chart' }), send = async (m) => { port.postMessage(m); await wait(); await wait(); };
  port.onMessage.addListener((m) => got.push(m));
  const last = (rr = 'state') => got.filter((m) => m.rr === rr).at(-1);
  assert.equal((await ctx.chrome.tabs.query({})).length, 1);

  await send({ type: 'hello' });
  assert.equal(last().symbol, 'BTC'); assert.match(last().block, /Add your Lighter API key/); // no key: nothing to trade with
  await send({ type: 'open', side: 'LONG' });
  assert.equal(last('event').ok, false); assert.equal(orders.length, 0);

  key = { ready: true, account: 77, msg: '' };
  let skew = 60000; // jumps past the status / account polling pauses
  ctx.Date = class extends Date { static now() { return Date.now() + skew; } };
  await send({ type: 'tick' }); await send({ type: 'tick' });
  assert.equal(last().hud.ready, false); assert.match(last().warns[0], /Reading your trades/); // the rules aren't known yet: nothing opens
  await send({ type: 'tick' });
  // 2 % of 70 USDT = 1.40 at risk; the starting stop is 0.5 % (235.0) away: 0.00595 BTC, target 2R above.
  let s = last();
  assert.equal(s.wallet, '0xabc');
  assert.deepEqual(s.lines, { entry: 47000, sl: 46765, tp: 47470 });
  assert.deepEqual([s.hud.side, s.hud.mode, s.hud.margin, s.hud.qty, s.hud.coin, s.hud.risk, s.hud.riskPct, s.hud.reward, s.hud.ready], ['LONG', 'Limit', '20x', '0.00595', 'BTC', '1.40', '2.00', '2.80', true]);
  assert.equal(s.texts.sl, 'SL · −1.40 USDT');
  assert(s.hud.maxRisk > 2 && s.hud.maxRisk < Infinity, s.hud.maxRisk); // the Trade panel caps risk and fills Max with it
  // Simulated capital: ten times the balance gives ten times the size, on the lines too, and nothing can be sent.
  Object.assign(ctx.cfg, { simOn: true, simCap: 700 }); await send({ type: 'tick' });
  assert.deepEqual([last().hud.qty, last().hud.risk, last().sim, last().avail], ['0.05957', '14.00', 700, 70]);
  assert.match(last().texts.entry, /^SIM · ENTRY · 0\.05957/);
  await send({ type: 'open', side: 'LONG' });
  assert.equal(last('event').ok, false); assert.match(last('event').msg, /Simulated capital: orders are off/); assert.equal(orders.length, 0);
  ctx.cfg.simOn = false; await send({ type: 'tick' }); assert.deepEqual([last().hud.qty, last().sim, last().hold], ['0.00595', 0, '']);
  // Max held: the biggest size the margin allows (70 USDT at 20x), wherever the stop is moved, and no margin warning.
  ctx.cfg.riskHold = true;
  for (const sl of [46000, 46900, 46765]) {
    await send({ type: 'move', k: 'sl', price: sl });
    assert.deepEqual([last().hud.qty, last().hud.riskPct, last().warns], ['0.02978', last().hud.maxRisk.toFixed(2), []]);
  }
  ctx.cfg.riskHold = false; await send({ type: 'tick' }); assert.equal(last().hud.qty, '0.00595');
  assert.equal('order' in JSON.parse(JSON.stringify(s)), false); // the terminal isn't sent the raw order

  // ---- leverage: the market's own (5 % margin = 20x) is shown, a new one is one UpdateLeverage with the margin mode kept
  assert.deepEqual(s.lever, { cur: 20, max: 50, mode: 'cross', busy: false });
  for (const bad of [0, 51, 2.5]) { await send({ type: 'lev', lev: bad }); assert.match(last('event').msg, /whole number from 1x to 50x/); }
  await send({ type: 'lev', lev: 20 }); assert.deepEqual([last('event').ok, last('event').msg], [true, 'BTC is already at 20x']);
  assert.equal(levs.length, 0);
  await send({ type: 'lev', lev: 10 });
  assert.deepEqual(levs, [{ op: 'lev', market: 1, lev: 10, mode: 0 }]);
  assert.deepEqual([last('event').kind, last('event').ok, last('event').msg], ['lev', true, 'BTC leverage set to 10x on Lighter']);
  assert.equal(last().hud.margin, '10x'); assert.equal(last().lever.cur, 10);
  imf = '10.00'; mmode = 1; skew += 4000; await send({ type: 'tick' }); await send({ type: 'tick' });
  assert.deepEqual(last().lever, { cur: 10, max: 50, mode: 'isolated', busy: false }); // as Lighter then has it
  levAnswer = { ok: false, msg: 'invalid leverage' };
  await send({ type: 'lev', lev: 25 });
  assert.deepEqual(levs.at(-1), { op: 'lev', market: 1, lev: 25, mode: 1 }); assert.deepEqual([last('event').ok, last('event').msg], [false, 'Lighter: invalid leverage']);
  assert.equal(last().lever.cur, 10); // refused: unchanged
  imf = '5.00'; mmode = 0; skew += 4000; await send({ type: 'tick' }); await send({ type: 'tick' });

  await send({ type: 'open', side: 'SHORT' }); // the lines say LONG
  assert.match(last('event').msg, /set for a LONG/); assert.equal(orders.length, 0);
  await send({ type: 'open', side: 'LONG' });
  assert.deepEqual(orders[0], { op: 'open', market: 1, isAsk: false, base: 595, price: 470000, ioc: false, sl: { trigger: 467650, price: orders[0].sl.price }, tp: { trigger: 474700, price: 469953 } });
  assert.ok(Math.abs(orders[0].sl.price - 462973.5) <= 0.5);
  assert.equal(last('event').ok, true); assert.match(last('event').msg, /LONG 0\.00595 BTC sent to Lighter \(limit 47,000\.0, SL 46,765\.0, TP 47,470\.0\)/);

  // ---- one trade at a time counts orders too: one just sent, then one resting in the book; the daily limit counts them as trades
  await send({ type: 'open', side: 'LONG' }); assert.match(last('event').msg, /last BTC order isn’t on the account yet/);
  resting = 1; skew += 4000; await send({ type: 'tick' }); await send({ type: 'tick' });
  await send({ type: 'open', side: 'LONG' }); assert.match(last('event').msg, /BTC order is already waiting in the book/);
  ctx.cfg.tradeLock = false; ctx.cfg.maxTrades = 1; await send({ type: 'tick' }); assert.equal(last().block, 'Daily limit 1/1');
  ctx.cfg.tradeLock = true; ctx.cfg.maxTrades = 3; resting = 0; skew += 11000; await send({ type: 'tick' }); await send({ type: 'tick' });
  assert.deepEqual([last().hold, last().block, orders.length], ['', undefined, 1]);

  // SL above ENTRY = a short; Market = filled now, bounded 0.3 % below the last price.
  await send({ type: 'move', k: 'sl', price: 47235 }); await send({ type: 'mode', mode: 'market' });
  s = last(); assert.deepEqual([s.hud.side, s.hud.mode, s.lines.tp], ['SHORT', 'Market', 46530]);
  answer = { ok: false, msg: 'not enough margin' };
  await send({ type: 'open', side: 'SHORT' });
  assert.deepEqual([orders[1].isAsk, orders[1].ioc, orders[1].price, orders[1].sl.trigger, orders[1].tp.trigger], [true, true, 468590, 472350, 465300]);
  assert.deepEqual([last('event').ok, last('event').msg], [false, 'Lighter: not enough margin']); // Lighter's own words
  // Market without a live price waits; so does everything once the account can't be read.
  live = false; await send({ type: 'open', side: 'SHORT' }); assert.match(last('event').msg, /No live BTC price/); live = true;
  down = true; skew += 21000; await send({ type: 'tick' }); await send({ type: 'open', side: 'SHORT' }); assert.match(last('event').msg, /isn’t answering about your account/);
  down = false; skew += 4000; await send({ type: 'tick' }); await send({ type: 'tick' }); assert.equal(orders.length, 2);
  // The size of a market order counts with where the book fills it: 46,953 here (0.10 % lower), never past the 0.3 % it may slip.
  const { fillPx } = require('../mac/engine.js'), B = { asks: new Map([[102, 1], [101, 1]]), bids: new Map([[99, 1], [100, 1]]) };
  assert.deepEqual([fillPx(B, true, 1), fillPx(B, true, 2), fillPx(B, false, 2), fillPx(B, true, 3)], [101, 101.5, 99.5, 0]);
  const sized = +last().hud.qty; assert.equal(onBook, 1);
  book = { asks: new Map(), bids: new Map([[46953, 5]]) }; await send({ type: 'mode', mode: 'limit' }); assert.equal(onBook, null);
  await send({ type: 'mode', mode: 'market' });
  assert.equal(last().lines.entry, 46953); assert.ok(+last().hud.qty < sized && +last().hud.risk <= 1.4, last().hud.qty); assert.match(last().warns.join(), /Expected fill 46,953\.0, 0\.10 %/);
  book.bids = new Map([[46000, 5]]); await send({ type: 'tick' }); assert.equal(last().lines.entry, 46859);
  await send({ type: 'open', side: 'SHORT' }); assert.equal(orders[2].price, 468590); orders.pop(); book = null; // the worst price stays 0.3 % past the last one

  // Too little risk for one size step, and an open position with the trade lock: no order.
  await send({ type: 'mode', mode: 'limit' }); await send({ type: 'move', k: 'sl', price: 30000 }); await send({ type: 'move', k: 'entry', price: 47000 });
  ctx.cfg.risk = 0.01; await send({ type: 'tick' });
  assert.equal(last().hud.ready, false); assert.match(last().warns[0], /less than one BTC size step/);
  await send({ type: 'open', side: 'LONG' });
  assert.match(last('event').msg, /less than one BTC size step/); assert.equal(orders.length, 2);
  ctx.cfg.risk = 2; pos = '0.001'; skew += 10000; await send({ type: 'reset' }); await send({ type: 'tick' }); await send({ type: 'tick' });
  assert.match(last().hold, /BTC position is open/); assert.equal(last().position.side, 'LONG');
  await send({ type: 'open', side: 'LONG' });
  assert.match(last('event').msg, /position is open/); assert.equal(orders.length, 2);

  // ---- flat: the open 0.001 BTC long closes as a reduce-only sell up to 1 % below the last price (in ticks), allowed under the trade lock
  await send({ type: 'flat' });
  assert.deepEqual(flats, [{ op: 'flat', market: 1, close: { base: 100, isAsk: true, price: 465300 } }]);
  assert.deepEqual([last('event').kind, last('event').ok, last('event').msg], ['flat', true, 'BTC: position closed · 2 of 2 orders cancelled']);

  // ---- break-even: Lighter holds the stop at 46,765 (1 R = 235); at 5 R the app asks for it at entry + 0.1 R, once per 10 s, until Lighter shows it there
  stop = { ok: true, sl: 46765 }; skew += 6000; await send({ type: 'tick' }); await send({ type: 'tick' });
  assert.equal(last().warns.at(-1), 'SL 46,765.0 → 47,023.5 at 1:5 (48,175.0)'); assert.deepEqual([last().position.beTrigger, last().position.beHit, last().position.sl], [48175, false, 46765]); assert.equal(moves.length, 0);
  // ---- fast stop: a trade 0.01 % before the 46,765 stop (46,769.7) closes the long at once and leaves Lighter's stop alone
  const tick = async (...px) => { tape(px.map((price) => ({ price, t: 5000 })), false); await wait(); }, shots = () => flats.filter((x) => x.keep);
  assert.equal(tape, null); Object.assign(ctx.cfg, { fastSl: true, slEarly: 0.01 }); await send({ type: 'tick' });
  tape([{ price: 40000, t: 1 }], true); await tick(46770); assert.equal(shots().length, 0); // history on subscribing never fires
  await tick(46769, 46760);
  assert.deepEqual(shots(), [{ op: 'flat', keep: true, market: 1, close: { base: 100, isAsk: true, price: 463013 } }]);
  assert.deepEqual([last('event').kind, last('event').sym, last('event').at], ['fast', 'BTC', 5000]);
  assert.equal(onBook, 1);
  await tick(46700); assert.equal(shots().length, 1); // on its way: not sent twice
  skew += 3100; await tick(46700); assert.equal(shots().length, 2); // filled only in part: what is left goes too
  skew += 3100;
  ctx.markets.BTC.last = 48200; await send({ type: 'tick' }); await send({ type: 'tick' });
  assert.deepEqual(moves, [{ op: 'be', market: 1, trigger: 470235, price: 465533 }]); assert.equal(last().position.beHit, true);
  skew += 6000; await send({ type: 'tick' }); assert.equal(moves.length, 1); // not asked twice within 10 s
  stop = { ok: true, sl: 47023.5 }; skew += 6000; await send({ type: 'tick' }); await send({ type: 'tick' });
  assert.equal(last().warns.at(-1), 'SL at break-even+ 47,023.5 ✓'); assert.deepEqual([last().position.beTrigger, last().position.beHit, moves.length], [48175, true, 1]);
  assert.deepEqual(got.filter((m) => m.kind === 'note').map((m) => m.text), ['BTC LONG: stop loss moved to break-even 47,023.5']); // told once
  skew += 6000; await tick(47010); assert.equal(shots().length, 2); // the stop now lies past the entry: not armed until the price was above it
  await tick(47100, 47020); assert.equal(shots().length, 3);
  // No trade at all: the book's middle, then the mark price, reach 47,028.2 on their own; a book with a hole in it says nothing.
  const quote = async (bid, ask) => { bookFn({ bids: new Map([[bid - 5, 1], [bid, 1]]), asks: new Map([[ask + 5, 1], [ask, 1]]) }); await wait(); };
  skew += 3100; await quote(47099, 47101); await quote(46000, 47100); assert.equal(shots().length, 3);
  await quote(47027, 47029); assert.equal(shots().length, 4);
  skew += 3100; ctx.markets.BTC.mark = 47020; await quote(47099, 47101); assert.equal(shots().length, 5); delete ctx.markets.BTC.mark;
  ctx.cfg.fastSl = false; await send({ type: 'tick' }); assert.equal(tape, null); assert.equal(onBook, null);
  stop = { ok: false, msg: 'no answer' }; skew += 6000; await send({ type: 'tick' }); await send({ type: 'tick' });
  assert.equal(last().warns.at(-1), 'Stop not read: no answer'); assert.equal(moves.length, 1); // the stop unknown: nothing is moved
  ctx.markets.BTC.last = 46500; await send({ type: 'tick' }); // 1.1 % under the 47,023.5 stop and still open: said out loud, once
  assert.match(last().warns.at(-1), /past the stop 47,023\.5 and the position is still open/);
  await send({ type: 'tick' }); assert.equal(got.filter((m) => m.kind === 'toast').length, 1);
  ctx.markets.BTC.last = 47000;

  // ---- the rules on the account's own fills: a close 5 minutes ago keeps new trades out for the cooldown, the lines of the open trade stay
  const now = Date.now() + skew;
  fills = [F(now - 5 * MIN, true, 0.001, 46765, 0.001, 47), F(now - 20 * MIN, false, 0.001, 47000, 0, 0)].map((t) => ({ ...t, market_id: 0, market_symbol: 'ETH' }));
  skew += 16000; await send({ type: 'tick' }); await send({ type: 'tick' });
  assert.match(last().block, /^Cooldown 9:\d\d$/); assert.equal(last().position.side, 'LONG');
  await send({ type: 'move', k: 'sl', price: 46000 }); assert.deepEqual([last().lines.sl, !!last().hud, !!last().block], [46000, true, true]); // the plan can still be set, only opening waits
  await send({ type: 'open', side: 'LONG' });
  assert.match(last('event').msg, /^Cooldown/); assert.equal(orders.length, 2);
  fills = []; skew += 16000; await send({ type: 'tick' }); await send({ type: 'tick' }); assert.equal(last().block, undefined);

  await send({ type: 'symbol', base: 'ETH' }); // the terminal changed the chart's market
  assert.equal(last().symbol, 'ETH'); assert.equal(last().lines.entry, 1550); assert.equal(last().hold, '');
  await send({ type: 'flat' }); assert.deepEqual(flats.at(-1), { op: 'flat', market: 0, close: null }); // no ETH position: only its orders are cancelled

  // ---- two charts: each market keeps its own lines, a move names its market, an order takes only its own market's
  ctx.panes = [{ st: { sym: 'BTC', res: '5' } }, { st: { sym: 'ETH', res: '5' } }]; pos = '0'; skew += 4000;
  await send({ type: 'tick' }); await send({ type: 'tick' });
  await send({ type: 'move', k: 'sl', price: 46500, sym: 'BTC' }); await send({ type: 'move', k: 'sl', price: 1540, sym: 'ETH' });
  assert.deepEqual([last().symbol, last().lines.sl, last().others.map((o) => [o.symbol, o.lines.sl])], ['ETH', 1540, [['BTC', 46500]]]);
  assert.match(last().others[0].texts.entry, /BTC$/);
  await send({ type: 'open', side: 'LONG' });
  assert.deepEqual([orders.at(-1).market, orders.at(-1).sl.trigger], [0, 154000]);
  await send({ type: 'symbol', base: 'BTC' });
  assert.deepEqual([last().symbol, last().lines.sl, last().others[0].lines.sl], ['BTC', 46500, 1540]); // switching charts keeps both
  await send({ type: 'reset' }); assert.deepEqual([last().lines.sl, last().others[0].lines.sl], [46765, 1540]); // only the active one
  ctx.panes = [{ st: { sym: 'ETH', res: '5' } }]; await send({ type: 'symbol', base: 'ETH' }); assert.deepEqual(last().others, []);
  console.log('ok: mac engine (sizing, bracket in Lighter units, refusals, market mode, leverage, flat, fills → trades, discipline rules, break-even)');
})().catch((e) => { console.error(e); process.exit(1); });
