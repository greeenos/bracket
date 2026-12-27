// The guard on the exchange page (see rr-base.js): what may open, close or change a position, the daily counter, cooldown,
// loss limits, the losing-streak pause and SL to break-even.
(() => {
  const R = RR, S = RR_SITE, { cfg, f, notify, flash, LOGO } = R;
  // knownClosed = closes already seen, so a reload doesn't repeat their notifications.
  let knownClosed = null, lastClosed = '', wasCool, wasLoss;

  // ---- Guard: no new positions while over the daily limit or in cooldown; an open trade can't be added to, closed by hand
  // or have its TP/SL changed – it ends at its SL or TP (Bracket itself only moves SL to break-even). ----
  addEventListener('click', (e) => {
    const b = e.target.closest?.(S.OPEN_BTNS);
    if (!b) return;
    const long = S.openBtn('LONG'), sd = long && (long === b || long.contains(b) || b.contains(long)) ? 'LONG' : 'SHORT';
    const why = R.block || R.hold;
    if (why) { e.stopImmediatePropagation(); e.preventDefault(); flash(why); }
  }, true);
  // The network layer catches every entry point (position table, chart buttons, quick trade, order book): S.kind knows
  // what the exchange's requests do to a position.
  const LOCK = { open: 'no adding to an open trade', close: 'the trade closes at its SL or TP', tpsl: 'TP/SL stay as set (Bracket moves SL to break-even itself)' };
  function veto(url, body) {
    const r = S.kind(url, body);
    if (!r) return '';
    if (r.kind === 'open' && R.block) return R.block;
    const held = cfg().tradeLock && !r.ok && R.positions.some((p) => !r.sym || p.sym === r.sym);
    return held ? `Trade locked – ${LOCK[r.kind]}` : '';
  }
  const refuse = (why) => { flash(why); return new Error('Bracket: ' + why); };
  // The same wrappers hand the page's own responses to the adapter (Position History, contract data, fees, positions)
  // and the session headers it sends, so nothing has to come from anywhere but the page.
  const xOpen = XMLHttpRequest.prototype.open, xSend = XMLHttpRequest.prototype.send, xHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (m, url) { this.rrUrl = String(url); this.rrMethod = m; this.rrHeaders = {}; return xOpen.apply(this, arguments); };
  XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
    if (this.rrHeaders) this.rrHeaders[k] = v;
    S.header(this.rrUrl, k, v);
    return xHeader.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const no = veto(this.rrUrl, body);
    if (no) throw refuse(no);
    S.request?.(this.rrUrl, { method: this.rrMethod, headers: this.rrHeaders, body });
    if (S.watches(this.rrUrl)) this.addEventListener('load', () => {
      try { S.response(this.rrUrl, this.responseType === 'json' ? this.response : JSON.parse(this.responseText)); } catch {}
    });
    return xSend.apply(this, arguments);
  };
  const xFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = String(input?.url ?? input), body = init?.body;
    const no = veto(url, body);
    if (no) return Promise.reject(refuse(no));
    const h = init?.headers ?? input?.headers, headers = h instanceof Headers ? Object.fromEntries(h) : { ...h };
    for (const k in headers) S.header(url, k, headers[k]);
    S.request?.(url, { method: init?.method ?? input?.method, headers, body });
    const res = xFetch.apply(this, arguments);
    if (S.watches(url)) res.then((r) => r.clone().json()).then((j) => S.response(url, j), () => {});
    return res;
  };
  // Position History refresh: the same web request the exchange's own Position History makes (see the adapter).
  let histAt = 0, histBusy = false;
  function pullHistory() {
    if (histBusy) return;
    histAt = Date.now();
    const p = S.pullHistory(xFetch);
    if (p) { histBusy = true; p.finally(() => { histBusy = false; }); }
  }

  // ---- Daily trade counter + cooldown ----
  // Runs every 500 ms – and on every heartbeat from the app tab, since a background tab's timers fire once a second
  // at best (once a minute after 5 minutes).
  const t0 = Date.now();
  const BE_STORE = 'rrBEPlans';
  let bePlans = {};
  try { bePlans = JSON.parse(localStorage[BE_STORE] || '{}') || {}; } catch {}
  const beKey = (p) => `${p.sym}:${p.id}`;
  const saveBEPlans = () => { try { localStorage[BE_STORE] = JSON.stringify(bePlans); } catch {} };
  function pruneBEPlans(ps) {
    const active = new Set(ps.map(beKey));
    let changed = false;
    for (const key of Object.keys(bePlans)) if (!active.has(key)) { delete bePlans[key]; changed = true; }
    if (changed) saveBEPlans();
  }
  function guardTick() {
    const c = cfg(), t = Date.now();
    S.mark();
    let g; try { g = JSON.parse(localStorage.rrGuard || '{}'); } catch { g = {}; }
    const ps = S.positions(); // null = not known yet
    if (ps) {
      if (ps.length < R.positions.length) histAt = t - 57e3; // a position closed: refresh the history in ~3 s
      R.positions = ps;
      pruneBEPlans(ps);
      g = rrTrack(g, ps.map((p) => p.id), t, c.cooldownMin * 60e3, t - t0 > 5000); // 5 s warm-up so a half-loaded list isn't read as "closed"
      try { localStorage.rrGuard = JSON.stringify(g); } catch {}
    }
    // Trades today: the exchange's Position History (every device) + open positions, refreshed every minute. The live
    // count above stays as a floor, so a close that isn't in the history yet can't free a trade.
    if (t - histAt > 60e3) pullHistory();
    let n = g.day === new Date(t).toDateString() ? g.trades || 0 : 0, until = g.until || 0, src = 'live';
    const hist = S.history();
    let closedAll = null; // every closed position in the history, newest first (losing-streak pause)
    if (hist) {
      const day0 = new Date(t).setHours(0, 0, 0, 0);
      const val = (...xs) => { const v = xs.find((x) => x != null && x !== ''); return v == null || !Number.isFinite(Number(v)) ? null : Number(v); };
      const closed = hist.list.filter((p) => Number(p.state) === 3).map((p) => ({
        id: String(p.positionId), sym: p.symbol, side: Number(p.positionType) === 2 ? 'SHORT' : 'LONG', lev: val(p.leverage),
        qty: val(p.closeVol, p.holdVol, p.vol), unit: String(p.symbol || '').replace(/USD[TC]$/, ''),
        entry: val(p.holdAvgPrice, p.openAvgPrice), exit: val(p.closeAvgPrice),
        pnl: val(p.closeProfitLoss, p.realised), fee: val(p.fee), openedAt: val(p.createTime), closedAt: val(p.updateTime),
      })).sort((a, b) => b.closedAt - a.closedAt);
      R.closedToday = closed.filter((p) => p.closedAt >= day0); closedAll = closed;
      const j = JSON.stringify(closed);
      if (j !== lastClosed) { lastClosed = j; postMessage({ rr: 'closed', site: S.name, list: closed }, location.origin); }
      if (knownClosed) for (const p of closed) if (!knownClosed.has(p.id) && p.closedAt > t0)
        notify(`${p.sym?.replace('_', '')} ${p.side} closed`, p.pnl == null ? 'Position closed' : `${p.pnl >= 0 ? '+' : '−'}${f(Math.abs(p.pnl), 2)} USDT`);
      knownClosed = new Set(closed.map((p) => p.id));
    }
    if (hist && t - hist.at < 5 * 60e3) {
      const hx = rrFromHistory(hist.list, R.positions.map((p) => ({ positionId: p.id, createTime: p.createTime })), t, c.cooldownMin * 60e3);
      n = Math.max(n, hx.trades); until = Math.max(until, hx.until); src = 'history';
    }
    const left = until - t;
    // Daily loss limit: today's realized PnL against the day's starting balance = available + today's loss, taken while
    // flat (in a trade its margin is missing from "available", so the last flat value is kept for the day).
    // shortcut: open limit orders also reserve margin, which makes the limit a bit stricter; equity from the API if that matters.
    const pnlToday = R.closedToday ? R.closedToday.reduce((a, x) => a + (x.pnl ?? 0), 0) : 0, bal = S.info().bal, day = new Date(t).toDateString();
    let db; try { db = JSON.parse(localStorage.rrDayBal || '{}'); } catch { db = {}; }
    if (bal > 0 && R.closedToday && ps && !ps.length) { db = { day, bal: bal - pnlToday }; try { localStorage.rrDayBal = JSON.stringify(db); } catch {} }
    const dayBal = db.day === day ? db.bal : bal - pnlToday, lossPct = pnlToday < 0 && dayBal > 0 ? -pnlToday / dayBal * 100 : 0;
    R.dayRisk = db.day === day && db.bal > 0 && c.risk > 0 ? db.bal * c.risk / 100 : null;
    const lossHit = c.maxLossPct > 0 && lossPct >= c.maxLossPct;
    try { localStorage.rrGuardView = JSON.stringify({ day, trades: n, until, src, lossHit }); } catch {} // for the popup
    // Losing streak: `lossStreak` stop-outs in a row (≤ −0.5 R of today's 1 R) pause new trades for lossPauseMin after the last one.
    const mmss = (ms) => `${Math.floor(ms / 60e3)}:${String(Math.floor(ms / 1e3) % 60).padStart(2, '0')}`;
    let streak = '';
    if (closedAll && c.lossStreak > 0 && c.lossPauseMin > 0) {
      const ls = rrLossStreak(closedAll, R.dayRisk ?? (bal > 0 ? bal * c.risk / 100 : 0)), pause = ls.lastAt + c.lossPauseMin * 60e3 - t;
      if (ls.n >= c.lossStreak && pause > 0) streak = `${ls.n} SL in a row – pause ${mmss(pause)}`;
    }
    R.block = n >= c.maxTrades ? `Daily limit ${n}/${c.maxTrades}`
      : lossHit ? `Daily loss limit −${f(lossPct, 2)} % (max ${c.maxLossPct} %)`
      : streak || (left > 0 ? `Cooldown ${mmss(left)}` : '');
    if (wasCool && !(left > 0)) notify('Cooldown over', n >= c.maxTrades || lossHit ? 'Still blocked for today' : 'Ready to trade');
    if (R.closedToday) { // history known: not "hit on page load"
      if (wasLoss === false && lossHit) notify('Daily loss limit reached', `−${f(-pnlToday, 2)} USDT today – no new trades until tomorrow`);
      wasLoss = lossHit;
    }
    wasCool = left > 0;
    if (g.day || src === 'history') R.trades = `${n}/${c.maxTrades} · ${src}`;
    const sym = S.info().symbol, mine = c.tradeLock ? R.positions.find((p) => p.sym === sym) : null;
    R.hold = mine ? `In a trade – ${mine.side} ${sym.replace('_', '')} closes at its SL or TP` : '';
    beTick();
    const h = document.documentElement, why = R.block || R.hold;
    h.classList.toggle('rr-block', !!why);
    h.classList.toggle('rr-reason', !!why && c.btnReason); // reason drawn over the Open buttons (CSS in the card)
    h.classList.toggle('rr-flash', t < R.flashUntil);
    if (why) h.style.setProperty('--rr-block', JSON.stringify(R.block ? `⛔ ${R.block}` : '🔒 In a trade')); // CSS string for content:
    S.pageLayout(c);
    S.mountApp?.(appBtn);
  }

  // ---- SL to break-even (+ beLock R) once the trade on the page's market has run beAt R ("1:5"): the exchange's own
  // TP/SL order is changed, the TP stays. Retried every 10 s until the exchange shows the new SL. ----
  const beTried = {};
  let beFail = '';
  function beTick() {
    const c = cfg(), k = S.info(), p = R.positions.find((x) => x.sym === k.symbol);
    R.beText = '';
    R.beVisual = null;
    if (!p || !S.stop || !(p.avg > 0)) { beFail = ''; return; }
    const o = S.stop(p, xFetch), s = p.side === 'LONG' ? 1 : -1, f2 = (x) => f(x, k.dec);
    R.beVisual = { id: p.id, sym: p.sym, side: p.side, entry: p.avg, sl: o?.sl > 0 ? o.sl : null,
      tp: o?.tp > 0 ? o.tp : null, beTrigger: null, beAt: c.beAt, beHit: false };
    if (!(o?.sl > 0)) return void (R.beText = 'no stop loss found on this trade – set one');
    const key = beKey(p), saved = bePlans[key], protectedNow = s * (o.sl - p.avg) >= 0;
    // Keep the activation level visible after Bracket has moved the exchange SL to break-even.
    if (protectedNow && saved?.avg === p.avg && saved.trigger > 0) {
      R.beVisual.beTrigger = saved.trigger; R.beVisual.beAt = saved.at; R.beVisual.beHit = true;
      return void (R.beText = `SL at break-even+ ${f2(o.sl)} ✓`);
    }
    const be = rrBreakEven({ side: p.side, avg: p.avg, sl: o.sl, last: S.lastPrice(), at: c.beAt, lock: c.beLock,
      fOpen: k.fT, fClose: k.fT, fTp: S.setStops ? k.fM : k.fT, tick: k.tickSize, dec: k.dec }); // open fee unknown for a live position: taker
    if (!be) return void (R.beText = c.beAt > 0 && s * (o.sl - p.avg) >= 0 ? `SL at break-even+ ${f2(o.sl)} ✓` : `SL ${f2(o.sl)}`);
    const samePlan = saved?.avg === p.avg && saved?.sl === o.sl && saved?.at === c.beAt && saved?.lock === c.beLock;
    if (!samePlan) { bePlans[key] = { avg: p.avg, sl: o.sl, trigger: be.trigger, price: be.price, at: c.beAt, lock: c.beLock }; saveBEPlans(); }
    R.beVisual.beTrigger = be.trigger; R.beVisual.beAt = c.beAt; R.beVisual.beHit = be.hit;
    R.beText = `SL ${f2(o.sl)} → ${f2(be.price)} at 1:${c.beAt} (${f2(be.trigger)})${o.tp && s * (be.trigger - o.tp) >= 0 ? ' – TP comes first' : ''}${beFail}`;
    if (!be.hit || Date.now() - (beTried[p.id] || 0) < 10e3) return;
    beTried[p.id] = Date.now();
    S.setStops(xFetch, o, { sl: be.price, tp: o.tp, long: s > 0, dec: k.dec }).then((r) => { beFail = r.ok ? '' : ` · move failed: ${r.msg}, retrying`; });
  }
  // Bracket app button in the exchange's top bar: opens the app tab (or brings it forward) through bridge.js.
  const appBtn = document.createElement('button');
  appBtn.id = 'rr-app'; appBtn.type = 'button'; appBtn.title = 'Open the Bracket app tab – chart, order and positions without the clutter';
  appBtn.innerHTML = `<style>#rr-app{display:inline-flex;align-items:center;gap:8px;flex:none;align-self:center;height:36px;margin:0 12px;padding:0 16px;border:0;border-radius:6px;background:#3b82f6;color:#fff;font:600 14px/1 Inter,system-ui,"Segoe UI",sans-serif;white-space:nowrap;cursor:pointer}#rr-app:hover{background:#2563eb}#rr-app svg{width:15px;height:14px}</style>${LOGO}Bracket app`;
  appBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); postMessage({ rr: 'app' }, location.origin); };
  setInterval(guardTick, 500);
  addEventListener('resize', () => setTimeout(() => S.pageLayout(cfg()), 100)); // after the page's own layout re-measures
  Object.assign(R, { guardTick, beTick });
})();
