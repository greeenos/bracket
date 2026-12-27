// Link to the Bracket app tab (app.html, through bridge.js): page state, bars and ticks out, commands in, and Open
// Long / Short from the app pressing the exchange's own button (see rr-base.js). Started by rr-card.js with its card.
(() => {
  const R = RR, S = RR_SITE, { tv, press } = R;
  RR.linkApp = (card) => {
    const { update, setMode, goMarket, ensureLines, isMarket, moveTo } = card;
    // ---- Terminal (app.html), fed only while one is connected (data-rr-chart, set by bridge.js). ----
    // During a cooldown / daily limit it gets no editable order lines; a live position is sent read-only for protection.
    let lastPub;
    function publish(pub, warns, status, trade) {
      if (!document.documentElement.dataset.rrChart) return;
      // A discipline block still sends the active trade's read-only prices so its protective lines remain visible.
      const s = R.block ? { block: R.block, position: R.beVisual } : { ...pub, warns, status, hold: R.hold, trade };
      s.site ||= S.name;
      s.wallet = S.wallet?.() || undefined;
      s.closedToday = R.closedToday;
      s.dayRisk = R.dayRisk;
      if (!Array.isArray(s.positions)) s.positions = R.positions.map((p) => ({ ...p, upnl: null }));
      const j = JSON.stringify(s);
      if (j !== lastPub) { lastPub = j; postMessage({ rr: 'state', ...s }, location.origin); }
    }
    // Bars as the exchange's TradingView has them loaded: OHLC + Volume + the indicator plots (EMAs / MAs) on that chart.
    let volumePending = false;
    async function ensureVolume() {
      const ch = tv()?.activeChart();
      if (!ch || volumePending) return;
      volumePending = true;
      try {
        if (!ch.getAllStudies().some(s => /volume/i.test(s.name))) await ch.createStudy('Volume', false, false);
        await sendBars();
      } catch { postMessage({ rr: 'event', kind: 'volume', ok: false, msg: 'Enable Volume in the exchange TradingView chart to supply volume data.' }, location.origin); }
      finally { volumePending = false; }
    }
    async function sendBars() {
      const ch = tv()?.activeChart(), k = S.info();
      if (!document.documentElement.dataset.rrChart || !ch) return;
      try {
        const d = await ch.exportData({ includeTime: true, includeSeries: true, includedStudies: 'all' });
        const vi = d.schema.findIndex((x) => /^volume$/i.test(x.plotTitle));
        const plots = d.schema.map((x, i) => x.plotTitle === 'Plot' && !/^Volume/.test(x.sourceTitle) && [x.sourceTitle, i]).filter(Boolean);
        postMessage({ rr: 'bars', site: S.name, symbol: k.symbol, res: ch.resolution(), dec: k.dec,
          volumeAvailable: vi >= 0,
          bars: d.data.map((x) => [x[0], x[1], x[2], x[3], x[4], vi >= 0 ? x[vi] || 0 : 0]),
          studies: plots.map(([name, i]) => [name, d.data.filter((x) => Number.isFinite(x[i])).map((x) => [x[0], x[i]])]) }, location.origin);
      } catch {}
    }
    // No live ticks from this chart (no onTick): the last bar is read on the app's heartbeat.
    let lastBarT = 0; // lastBarT: time (s) of the newest polled bar
    async function pollBar() {
      const ch = tv()?.activeChart();
      if (!ch) return;
      try {
        // Only the newest bars: the whole loaded history on every heartbeat (500 ms) grows with every "more history".
        const d = await ch.exportData({ includeTime: true, includeSeries: true, includedStudies: 'all',
          from: lastBarT ? (lastBarT > 1e11 ? lastBarT / 1000 : lastBarT) : undefined }), x = d.data[d.data.length - 1]; // from = seconds
        lastBarT = x ? x[0] : 0; // nothing back (other symbol / timeframe): full export next time
        const vi = d.schema.findIndex(s => /^volume$/i.test(s.plotTitle));
        if (x) postMessage({ rr: 'tick', bar: [x[0], x[1], x[2], x[3], x[4], vi >= 0 ? x[vi] : null] }, location.origin);
      } catch {}
    }
    // Commands from the chart window. Moving lines is refused during a block; timeframe / history (just viewing) aren't.
    const tell = (text) => postMessage({ rr: 'event', kind: 'toast', text }, location.origin); // shown in the app, never silent
    addEventListener('message', ({ source, data: m }) => {
      if (source !== window || m?.rr !== 'cmd') return;
      const chart = tv()?.activeChart();
      if (m.type === 'hello') { lastPub = null; sendBars(); }
      else if (m.type === 'tick') { // heartbeat
        R.guardTick(); postMessage({ rr: 'event', kind: 'alive' }, location.origin);
        if (document.hidden) ensureLines(); // a background tab's own timers slow down to one a minute: after a reload the lines are made on the app's beat
        if (Date.now() < scanUntil) scanSite();
        if (Date.now() - R.tickAt > 2000) pollBar();
      }
      else if (m.type === 'symbol') { // the app picked another symbol: this tab opens its page (same quote) and reloads
        const cur = S.info()?.symbol, base = String(m.base || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!cur || !base) return;
        const next = base + (cur.match(/_?(USDT|USDC|USD)$/)?.[0] ?? ''), path = location.pathname.replace(new RegExp(cur, 'i'), next);
        if (path === location.pathname) return postMessage({ rr: 'event', kind: 'open', ok: false, msg: `Can't switch to ${next} from this page` }, location.origin);
        return location.assign(path + location.search + location.hash);
      }
      else if (!chart) return ['move', 'mode', 'reset', 'open'].includes(m.type) && tell(`the chart in the ${S.name} tab hasn't loaded yet: open that tab once`);
      else if (m.type === 'res') chart.setResolution(String(m.res));
      else if (m.type === 'volume') { ensureVolume(); }
      else if (m.type === 'more') {
        (async () => {
          try {
            const r = chart.getVisibleRange(), to = Number(m.before) || r.from;
            const span = Math.max(3600, Math.min(366 * 86400, Number(m.span) || 2 * (r.to - r.from)));
            await chart.setVisibleRange({ from: to - span, to: r.to });
            await sendBars();
            postMessage({ rr: 'event', kind: 'history', ok: true }, location.origin);
          } catch { postMessage({ rr: 'event', kind: 'history', ok: false }, location.origin); }
        })();
      }
      else if (R.block) return;
      else if (m.type === 'move' && m.price > 0 && !card.ids[m.k]) return tell('the order lines are still being placed on its chart: try again in a moment');
      else if (m.type === 'move' && m.price > 0) {
        if (m.k === 'entry' && isMarket()) { setMode('limit'); card.holdEntry(); }
        moveTo(chart, card.ids[m.k], m.price);
      } else if (m.type === 'reset') ensureLines(true);
      else if (m.type === 'mode') { if (m.mode === 'market') return goMarket(); setMode('limit'); card.holdEntry(); }
      else if (m.type === 'open') return openOrder(m.side);
      else if (m.type === 'lev' && S.setLeverage) {
        const say = (ok, msg) => postMessage({ rr: 'event', kind: 'open', ok, msg }, location.origin);
        if (R.hold) return say(false, R.hold);
        S.setLeverage(m.lev, press).then((err) => { say(!err, err || `Leverage ${m.lev}x set on ${S.name}`); scanUntil = Date.now() + 5000; });
      }
      else if (m.type === 'modal') { const d = dialog(), b = d && dlgButtons(d)[m.i]; if (b) press(b); scanUntil = Date.now() + 5000; }
      update();
    });

    // Open Long / Short from the app: the real button in this tab is pressed – the exchange's web interface, as if you clicked it –
    // only when the guard allows it, the lines are set for that side and the form holds the bracket (qty + SL).
    function openOrder(sd) {
      const side = sd;
      const say = (ok, msg) => postMessage({ rr: 'event', kind: 'open', ok, msg }, location.origin);
      R.guardTick(); update();
      const h = card.pub.hud;
      if (R.block || R.hold) return say(false, R.block || R.hold);
      if (!h) return say(false, `Not ready – is the ${S.name} tab logged in with a balance?`);
      if (h.side !== side) return say(false, `The lines are set for a ${h.side}. Move SL to the other side of entry for a ${side}.`);
      if (!h.ready) return say(false, `${S.name} order form isn't filled yet: ${h.form.filter(([, ok]) => !ok).map(([l]) => l).join(', ') || 'size'}`);
      S.mark();
      const btn = S.openBtn(side);
      if (!btn) return say(false, `${S.name} Open buttons not found – are you logged in?`);
      press(btn);
      say(true, `${side} ${h.qty} sent to ${S.name} (${h.mode === 'Market' ? 'market' : `limit ${h.entry}`}, SL ${h.sl.split(' ')[0]}${h.tp ? `, TP ${h.tp}` : ''})`);
      seen.clear();
      scanUntil = Date.now() + 6000; // scanned on the app's heartbeats: this tab's own timers are throttled in the background
    }
    // The exchange's confirmation dialog / result messages after an order, relayed to the app (this tab may be in the background).
    const seen = new Set(), vis = (e) => e.getClientRects().length > 0; // offsetParent is null for fixed dialogs
    let scanUntil = 0;
    const dialog = () => [...document.querySelectorAll(S.DIALOGS)].find((d) => vis(d) && d.innerText.trim());
    const dlgButtons = (d) => [...d.querySelectorAll('button')].filter((b) => vis(b) && b.innerText.trim());
    function scanSite() {
      const d = dialog(); // null = gone, the app closes its copy
      postMessage({ rr: 'event', kind: 'modal', text: d ? d.innerText.trim().slice(0, 800) : null, buttons: d ? dlgButtons(d).map((b) => b.innerText.trim()) : [] }, location.origin);
      for (const n of document.querySelectorAll(S.TOASTS)) {
        const t = n.innerText.trim();
        if (t && !seen.has(t)) { seen.add(t); postMessage({ rr: 'event', kind: 'toast', text: t.slice(0, 300) }, location.origin); }
      }
    }
    return { publish, sendBars };
  };
})();
