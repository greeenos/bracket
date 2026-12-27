// The guard on the exchange page (see rr-base.js): what may open, close or change a position, the daily counter, cooldown
// and SL to break-even. Daily loss and losing streak need the account's fills: the Mac / phone engine has them (mac/engine.js).
// shortcut: trades here are counted from the open positions, read Lighter's public fills if this page needs those rules too
(() => {
  const R = RR, S = RR_SITE, { cfg, f, notify, flash, LOGO } = R;
  let wasCool;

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
  // The same wrappers hand the page's own responses to the adapter (contract data, fees, positions)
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
      R.positions = ps;
      pruneBEPlans(ps);
      g = rrTrack(g, ps.map((p) => p.id), t, c.cooldownMin * 60e3, t - t0 > 5000); // 5 s warm-up so a half-loaded list isn't read as "closed"
      try { localStorage.rrGuard = JSON.stringify(g); } catch {}
    }
    const day = new Date(t).toDateString(), n = g.day === day ? g.trades || 0 : 0, until = g.until || 0, left = until - t;
    try { localStorage.rrGuardView = JSON.stringify({ day, trades: n, until }); } catch {} // for the popup
    const mmss = (ms) => `${Math.floor(ms / 60e3)}:${String(Math.floor(ms / 1e3) % 60).padStart(2, '0')}`;
    R.block = n >= c.maxTrades ? `Daily limit ${n}/${c.maxTrades}`
      : left > 0 ? `Cooldown ${mmss(left)}` : '';
    if (wasCool && !(left > 0)) notify('Cooldown over', n >= c.maxTrades ? 'Still blocked for today' : 'Ready to trade');
    wasCool = left > 0;
    if (g.day) R.trades = `${n}/${c.maxTrades}`;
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
