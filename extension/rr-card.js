// The Bracket card in the exchange's order form, its ENTRY / SL / TP lines on the exchange chart, the hotkeys and the
// order form filled from the lines (see rr-base.js). The app link (rr-app.js) is started from here.
(() => {
  const R = RR, S = RR_SITE, { cfg, tv, num, fmt, f, rgba, esc, now, press, LOGO } = R;

  // ---- Card in the order form + one ENTRY/SL/TP set on the chart ----
  function init() {
    const TAG = '​'; // invisible marker in the line text = "this line is ours" (survives reloads with the chart layout)
    const NAMES = { entry: 'ENTRY', sl: 'SL', tp: 'TP' };
    const style = (k, c) => ({ linecolor: c[k + 'Color'], textcolor: c[k + 'Color'], linewidth: c.lineWidth, linestyle: +c.lineStyle,
      fontsize: +c.labelSize, horzLabelsAlign: c.labelSide });
    let holdEntryUntil = 0, ids = {}, busy = false, lastMkt, lastTp, lastHtml, crossPrice = NaN, hoverAt = 0;
    let manual = false, maxRisk = Infinity; // manual = Quantity set by you in the exchange's form; maxRisk = risk % of the biggest openable size
    const hooked = new WeakSet(), styled = {}, texts = {}, zones = {}, zoneKey = {};

    const card = document.createElement('div');
    card.id = 'rr-card';
    card.innerHTML = `<style>
      #rr-card{margin:12px 0;padding:10px 12px;border:1px solid color-mix(in srgb,currentColor 14%,transparent);border-radius:8px;font-size:12px;line-height:20px;font-variant-numeric:tabular-nums}
      #rr-card .h{display:flex;align-items:center;gap:8px;margin-bottom:6px}
      #rr-card .h svg{width:14px;height:13px;flex:none}
      #rr-card .h b{flex:1;font-weight:500;opacity:.6}
      #rr-card .h button{background:none;border:0;padding:0;color:inherit;cursor:pointer;font:inherit;white-space:nowrap}
      #rr-card .seg{display:flex;border:1px solid color-mix(in srgb,currentColor 14%,transparent);border-radius:4px;overflow:hidden}
      #rr-card .seg button{padding:0 8px;opacity:.5}
      #rr-card .seg[data-on=limit] [data-m=limit],#rr-card .seg[data-on=market] [data-m=market]{opacity:1;background:color-mix(in srgb,currentColor 12%,transparent)}
      #rr-card .h .rs{font-size:16px;line-height:20px;opacity:.6} #rr-card .h .rs:hover{opacity:1}
      #rr-card .rk{display:flex;align-items:center;gap:6px;margin-bottom:6px}
      #rr-card .rk>span{opacity:.6}
      #rr-card .rk input{width:56px;height:22px;padding:0 6px;border:1px solid color-mix(in srgb,currentColor 14%,transparent);border-radius:4px;background:transparent;color:inherit;font:inherit}
      #rr-card .rk input:disabled{opacity:.5}
      #rr-card .rk .mx{flex:none;padding:0 6px;border:1px solid color-mix(in srgb,currentColor 20%,transparent);border-radius:4px;background:none;color:inherit;font:inherit;font-size:11px;white-space:nowrap;cursor:pointer;opacity:.8}
      #rr-card .rk .mx:hover:not(:disabled){opacity:1;border-color:#3b82f6;color:#3b82f6} #rr-card .rk .mx:disabled{cursor:default;opacity:.5;border-color:transparent}
      #rr-card .rk .mx:empty{display:none} #rr-card .rk .au{margin-left:auto}
      #rr-card .rk.noin>:not(.au){display:none} #rr-card .rk.noin{justify-content:flex-end}
      #rr-card .rk .au{padding:0 6px;border:1px solid #f0b90b;border-radius:4px;background:none;color:#f0b90b;cursor:pointer;font:inherit;font-size:11px;white-space:nowrap}
      #rr-card .w{margin-bottom:8px;padding:4px 8px;border-radius:4px;background:color-mix(in srgb,#f6465d 14%,transparent);color:#f6465d;font-weight:600;white-space:pre-wrap}
      #rr-card .t{margin-bottom:8px;padding:4px 8px;border-radius:4px;background:color-mix(in srgb,#3b82f6 14%,transparent);color:#3b82f6;font-weight:600;white-space:pre-wrap}
      #rr-card .k{display:flex;gap:6px;margin:6px 0 8px}
      #rr-card .k div{flex:1 0 auto;padding:4px 8px;border-radius:6px;background:color-mix(in srgb,currentColor 6%,transparent);line-height:16px}
      #rr-card .k span,#rr-card .k small{display:block;opacity:.6;font-size:11px}
      #rr-card .k b{display:block;font-size:14px;font-weight:600;line-height:20px;white-space:nowrap}
      #rr-card .k em{font-style:normal;font-size:11px;font-weight:400;opacity:.6}
      #rr-card .r{display:flex;justify-content:space-between;gap:8px}
      #rr-card .r>span:first-child{flex:none;opacity:.6;white-space:nowrap} #rr-card .r>span:last-child{text-align:right}
      #rr-card .L{color:#2ebd85} #rr-card .S{color:#f6465d}
      #rr-card i{font-style:normal;margin-left:8px} #rr-card i.ok{color:#2ebd85} #rr-card i.no{color:#f6465d} #rr-card i.wait{opacity:.6}
      ${S.hideCard ? '#rr-card{display:none!important}' : ''}
      html.rr-block :is(${S.OPEN_BTNS}){opacity:.35;cursor:not-allowed}
      html.rr-reason :is(${S.OPEN_BTNS}){opacity:1;position:relative}
      html.rr-reason :is(${S.OPEN_BTNS})::after{content:var(--rr-block);position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:0 6px;overflow:hidden;border-radius:inherit;background:#474d57;color:#fff;font-size:12px;font-weight:600;line-height:1.15;text-align:center;white-space:normal}
      html.rr-reason.rr-flash :is(${S.OPEN_BTNS})::after{background:#f6465d}
    </style><div class="h">${LOGO}<b>Bracket</b><span class="seg"><button type="button" data-m="limit">Limit</button><button type="button" data-m="market">Market</button></span><button type="button" class="rs" title="Reset lines – move them to the current price">↺</button></div>`
      + `<div class="rk"><span>Risk</span><input type="number" step="0.01" min="0.01" title="Risk per trade, capped at the biggest size you can open"><span>%</span><button type="button" class="mx" title="Use the biggest risk you can open"></button>`
      + `<button type="button" class="au" hidden title="You set the quantity in ${S.name}'s form – click to size by risk again">↺ Auto</button></div><div class="b"></div>`;
    const body = card.querySelector('.b'), rk = card.querySelector('.rk'), riskIn = rk.querySelector('input'), autoBtn = rk.querySelector('.au');
    // Risk typed here applies at once (capped to what can really be opened) and is saved like the popup setting.
    riskIn.addEventListener('input', () => {
      let v = parseFloat(riskIn.value);
      if (!(v > 0)) return;
      if (maxRisk >= 0.01 && v > maxRisk) riskIn.value = v = Math.floor(maxRisk * 100) / 100;
      R.riskOverride = v; manual = false;
      postMessage({ rr: 'risk', value: v }, location.origin);
      update();
    });
    // Back to sizing by risk; a slider % in the Quantity field is cleared first so the real field comes back to be filled.
    // Max = the risk of the biggest size you can open right now (margin, leverage, order and tier limits).
    rk.querySelector('.mx').onclick = () => {
      if (!(maxRisk < Infinity) || cfg().locked) return;
      riskIn.value = Math.floor(maxRisk * 100) / 100;
      riskIn.dispatchEvent(new Event('input'));
    };
    autoBtn.onclick = () => { S.clearPct(fields(side), press); manual = false; update(); };
    card.querySelector('.rs').onclick = () => ensureLines(true);
    // Limit/Market switch drives the exchange's own order-type tab, so the page stays the source of truth.
    const seg = card.querySelector('.seg');
    seg.onclick = ({ target: { dataset: { m } } }) => m && setMode(m);
    // Some forms focus their size field on an order-type switch; left there, that focus would swallow the next hotkey.
    const setMode = (m) => {
      const was = document.activeElement;
      S.setMode(m, press);
      setTimeout(() => { const a = document.activeElement; if (a !== was && a?.matches?.('input')) a.blur(); }, 80);
    };
    const isMarket = () => S.info().mode === 'market';
    // Re-mounted after React re-renders. Setting "top": first thing in the order form, always in view.
    const mount = () => S.mount(card, cfg().cardPos === 'top');
    const lastPrice = () => S.lastPrice();
    const priceOf = (chart, id) => { try { return chart.getShapeById(id).getPoints()[0].price; } catch { return NaN; } };
    const moveTo = (chart, id, price) => { try { chart.getShapeById(id).setPoints([{ time: now(), price }]); } catch {} };

    // Exactly one ENTRY/SL/TP set: adopt ours from the saved layout, delete duplicates, create what's missing.
    async function ensureLines(reset = false) {
      const chart = tv()?.activeChart(), p = lastPrice();
      if (busy || !chart || !(p > 0)) return;
      busy = true;
      try {
        const found = { entry: [], sl: [], tp: [] };
        for (const { id } of chart.getAllShapes()) {
          let text; try { text = chart.getShapeById(id).getProperties().text; } catch {}
          const k = text?.endsWith(TAG) && Object.keys(NAMES).find((k) => text.startsWith(NAMES[k])); // "SL · −19.99 USDT" + TAG
          const old = Object.keys(NAMES).find((k) => text === NAMES[k]) || (/^TP [\d.]+R$/.test(text) && 'tp'); // lines from v1/v2.0
          if (k) found[k].unshift(id); else if (old) found[old].push(id);
        }
        for (const k in NAMES) if (!reset && ids[k] && !found[k].includes(ids[k]) && priceOf(chart, ids[k]) > 0) found[k].unshift(ids[k]); // never re-create a live line
        const c = cfg(), want = { entry: p, sl: p * 0.99, tp: c.rr > 0 ? p * 1.02 : 0 }, next = {};
        for (const k in NAMES) {
          const [keep, ...extra] = reset || !want[k] ? [undefined, ...found[k]] : found[k];
          for (const id of extra) chart.removeEntity(id);
          next[k] = keep ?? (want[k] ? await chart.createShape({ time: now(), price: want[k] }, {
            shape: 'horizontal_line', text: NAMES[k] + TAG, lock: k === 'tp', zOrder: 'top', // TP follows entry/SL
            overrides: { ...style(k, c), showLabel: true, showPrice: true, vertLabelsAlign: 'bottom' },
          }) : undefined);
        }
        ids = next;
        if (reset) lastMkt = lastTp = null;
        for (const k in ids) { // settings changes apply to existing lines too
          const id = ids[k], s = style(k, c), key = JSON.stringify(s);
          if (id && styled[id] !== key) try { chart.getShapeById(id).setProperties(s); styled[id] = key; } catch {}
        }
      } finally { busy = false; }
      hook();
    }

    // Line text with size / P&L. The TAG stays at the end, so ensureLines still recognises the line.
    function label(chart, k, text) {
      const id = ids[k];
      if (!id || texts[id] === text) return;
      try { chart.getShapeById(id).setProperties({ text: text + TAG }); texts[id] = text; } catch {}
    }

    // Shaded ENTRY–SL / ENTRY–TP band: a locked, unsaved rectangle extended across the whole chart.
    // Its two points only carry the prices; the times just need to land on different bars.
    function zone(chart, k, a, b, color, c) {
      let sh; try { sh = zones[k] && chart.getShapeById(zones[k]); } catch {}
      if (!(c.zones && a > 0 && b > 0)) { if (sh) chart.removeEntity(zones[k]); if (zones[k] !== 0) zones[k] = null; return; }
      const key = [a, b, color, c.zoneOpacity].join();
      if (sh && zoneKey[k] === key) return;
      const pts = [{ time: now() - 400 * 86400, price: a }, { time: now(), price: b }];
      const ov = { backgroundColor: rgba(color, c.zoneOpacity / 100), color: 'rgba(0,0,0,0)', fillBackground: true, extendLeft: true, extendRight: true };
      if (sh) { try { sh.setPoints(pts); sh.setProperties(ov); zoneKey[k] = key; } catch {} return; }
      if (zones[k] === 0) return; // creation in flight
      zones[k] = 0;
      Promise.resolve(chart.createMultipointShape(pts, { shape: 'rectangle', lock: true, disableSelection: true, disableSave: true,
        disableUndo: true, showInObjectsTree: false, zOrder: 'bottom', overrides: ov }))
        .then((id) => { zones[k] = id; zoneKey[k] = key; }, () => { zones[k] = null; });
    }

    // Per chart: crosshair price for the hotkeys and a bar re-export whenever the page (re)loads bars – subscribed again
    // whenever the chart object changes (some pages re-create it after loading). Per iframe window: live ticks, and a
    // recompute on every mouse move so TP moves in the same frame as SL.
    let hookedChart, hookedTz, lastMove = null;
    const onCross = (p) => { if (p?.price > 0) crossPrice = p.price; }, onLoaded = () => app.sendBars();
    function hook() {
      const w = document.querySelector('iframe[id^="tradingview_"]')?.contentWindow;
      if (!w) return;
      let ch; try { ch = w.tradingViewApi.activeChart(); } catch {}
      // Same handler objects every time + unsubscribe first: activeChart() can hand out a new wrapper for the same chart,
      // and stacked subscriptions made every data load export the whole history N times (the tab froze after a while).
      if (ch && ch !== hookedChart) try { // throws while the chart is still loading: then tried again on the next pass
        ch.crossHairMoved().unsubscribe(null, onCross); ch.crossHairMoved().subscribe(null, onCross); // fallback for priceAtMouse
        ch.onDataLoaded().unsubscribe(null, onLoaded); ch.onDataLoaded().subscribe(null, onLoaded);
        hookedChart = ch;
      } catch {}
      try { // exchange chart in the browser's time zone (same as the terminal)
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone, api = ch?.getTimezoneApi?.();
        if (api && api.getTimezone?.().id !== tz) api.setTimezone(tz);
        else if (!api && ch && hookedTz !== ch) { w.tradingViewApi.applyOverrides?.({ timezone: tz }); hookedTz = ch; }
      } catch {}
      if (hooked.has(w)) return;
      hooked.add(w);
      try { // chart window feed: live bar (tick.time is seconds / 1000)
        w.tradingViewApi.subscribe('onTick', (b) => { R.tickAt = Date.now(); if (R.hold) R.beTick(); // live even in a background tab
          if (document.documentElement.dataset.rrChart)
          postMessage({ rr: 'tick', bar: [Math.round(b.time * 1000), b.open, b.high, b.low, b.close, b.volume ?? null] }, location.origin); });
      } catch {}
      w.addEventListener('mousemove', (e) => { lastMove = { target: e.target, y: e.clientY }; hoverAt = Date.now(); update(); });
      w.document.documentElement.addEventListener('mouseleave', () => { hoverAt = 0; });
      w.addEventListener('keydown', onKey, true);
      w.addEventListener('keypress', onKey, true);
    }
    // Over the chart: S = SL here, L (or E) = Limit with ENTRY here, M = Market with ENTRY at the last price – the mode
    // switches and the lines move at once. (TradingView would otherwise open symbol search on a letter key.)
    function onKey(e) {
      const k = { s: 'sl', l: 'entry', e: 'entry', m: 'market' }[e.key.toLowerCase()];
      if (!k || !cfg().hotkeys) return;
      if (e.ctrlKey || e.metaKey || e.altKey || !hoverAt || e.target.closest?.('input,textarea,[contenteditable="true"]')) return;
      if (k === 'market') { e.preventDefault(); e.stopImmediatePropagation(); if (e.type === 'keydown' && !e.repeat) goMarket(); return; }
      const chart = tv()?.activeChart(), price = chart && priceAtMouse(chart);
      if (!chart || !ids[k] || !(price > 0)) return; // not over the price pane: TradingView keeps the key
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.type !== 'keydown' || e.repeat) return;
      if (k === 'entry' && isMarket()) { setMode('limit'); holdEntryUntil = Date.now() + 1500; } // until the page's own state lands
      moveTo(chart, ids[k], price); update();
    }
    // Price under the mouse, from where it is on the price pane's canvas (linear or log scale); anywhere else (volume
    // pane, legends) there is none. TradingView's crosshair events are only the fallback for a TradingView without pane
    // heights: some lag one position behind and stop after loads and order-type switches.
    function priceAtMouse(chart) {
      const pane = chart.getPanes?.()[0], sc = pane?.getMainSourcePriceScale?.(), r = sc?.getVisiblePriceRange?.(), h = pane?.getHeight?.();
      const lo = r && Math.min(r.from, r.to), hi = r && Math.max(r.from, r.to), m = lastMove;
      if (r && h > 0 && m) {
        const box = m.target?.tagName === 'CANVAS' && m.target.getBoundingClientRect(), f = box && (m.y - box.top) / box.height;
        if (!box || Math.abs(box.height - h) > 3 || !(f >= 0 && f <= 1)) return NaN;
        return sc.getMode?.() === 1 ? Math.exp(Math.log(hi) - f * (Math.log(hi) - Math.log(lo))) : hi - f * (hi - lo);
      }
      return crossPrice > 0 && !(r && (crossPrice < lo || crossPrice > hi)) ? crossPrice : NaN;
    }
    // Market right away: the order type is switched and ENTRY jumps to the last price now, not once the page follows.
    function goMarket() {
      setMode('market'); holdEntryUntil = 0;
      const chart = tv()?.activeChart(), p = lastPrice();
      if (chart && ids.entry && p > 0) moveTo(chart, ids.entry, lastMkt = p);
      update();
    }
    addEventListener('keydown', onKey, true); // focus can stay in the page while the mouse is over the chart
    addEventListener('keypress', onKey, true);

    // ---- Order form: Price (limit), Quantity and the TP/SL section follow the lines, so Open Long/Short is one click ----
    const setVal = (el, v) => {
      if (!el || el === document.activeElement || Math.abs(num(el.value) - num(v)) < 1e-9) return; // don't fight typing; "81,511.0" = 81511
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true })); // React-controlled input
    };
    // The exchange's fields (see the adapter): { price, qty, pct, fake, tp, sl, tpsl: { on, el } }; TP / SL for that side.
    let side = 'LONG';
    const fields = (sd = side) => S.fields(sd);
    // Returns [field, filled] pairs for the status chips: true = filled, false = not found, null = still enabling.
    // qty null = yours (manual), left alone.
    let tpslClickAt = 0;
    function fillForm({ limit, entry, qty, sl, tp, dec }) {
      const F = fields();
      if (!F.qty && !(F.pct >= 0)) return [['Form', false]];
      if (limit && F.price) setVal(F.price, entry.toFixed(dec));
      if (qty != null && F.qty) setVal(F.qty, qty);
      const done = [...(limit ? [['Price', !!F.price]] : []), [qty == null ? 'Your qty' : 'Qty', qty == null || !!F.qty]];
      const cb = F.tpsl;
      if (!cb) return [...done, ['TP/SL', false]];
      if (!cb.on) { if (Date.now() - tpslClickAt > 1500) { tpslClickAt = Date.now(); cb.el.click(); } return [...done, ['TP/SL', null]]; }
      if (!F.sl) return [...done, ['TP/SL', false]];
      if (tp) setVal(F.tp, tp.toFixed(dec));
      setVal(F.sl, sl.toFixed(dec));
      return [...done, ...(tp ? [['TP', true]] : []), ['SL', true]];
    }

    // What you do in the exchange's form wins over the lines: a typed limit Price / Stop Loss moves ENTRY / SL there
    // (so leaving the field doesn't snap it back), Quantity typed or set with the % slider switches to your own size.
    // Recomputed right after every keystroke / slider step, not on the next frame.
    function onForm(e) {
      const t = e.target, typed = e.type === 'input' || e.type === 'change';
      if (!e.isTrusted || !t?.closest) return; // our own setVal events aren't trusted
      const slid = !!t.closest(S.SLIDER);
      if (!typed && !slid) return;
      const F = slid ? {} : fields(), chart = tv()?.activeChart();
      if (slid || t === F.qty) manual = true;
      else if (chart && (t === F.price || t === F.sl)) {
        const v = num(t.value);
        if (!(v > 0 && Math.abs(v / lastPrice() - 1) < 0.5)) return; // half-typed number
        moveTo(chart, ids[t === F.price ? 'entry' : 'sl'], v);
      } else return;
      setTimeout(update); // right after React has taken the keystroke; writing the form inside its event drops characters
    }
    for (const type of ['input', 'change', 'pointerdown', 'keydown']) addEventListener(type, onForm, true);
    const CHIP = { true: ['ok', '✓'], false: ['no', '✗'], null: ['wait', '…'] };

    function update() {
      pub = {};
      mount();
      const chart = ids.sl && tv()?.activeChart();
      if (!chart) return render([['Status', tv() ? 'Loading lines…' : `Switch the chart to TradingView`]]);
      const c = cfg(), rawE = priceOf(chart, ids.entry), rawS = priceOf(chart, ids.sl);
      let k = S.info(rawE > rawS); // contract, fees, leverage, limits, balance, order type – as the exchange page has them
      const market = k.mode === 'market', taker = k.takerOpen;
      seg.dataset.on = market ? 'market' : 'limit';
      const { fM, fT, bal, dec } = k, tick = (p) => +(Math.round(p / k.tickSize) * k.tickSize).toFixed(dec); // prices the exchange accepts
      let entry = tick(rawE);
      if (market && Date.now() > holdEntryUntil) {
        entry = lastPrice();
        if (entry > 0 && entry !== lastMkt) moveTo(chart, ids.entry, lastMkt = entry);
      }
      const sl = tick(rawS), long = entry > sl;
      if (long !== rawE > rawS) k = S.info(long); // leverage can differ per side
      side = long ? 'LONG' : 'SHORT';
      const { lev, cross, mmr } = k, costK = S.costK?.(k);
      const q = (vol) => k.unitName === 'Cont' ? `${vol} Cont` : `${+(vol * k.cs).toFixed(k.qDec ?? 6)} ${k.unitName}`; // size as the exchange counts it
      // Your own Quantity: read back every frame (the % slider changes it without input events). Emptied (e.g. after
      // the order went out) = back to sizing by risk.
      const maxVol = rrMaxVol({ balance: bal, price: entry, cs: k.cs, volScale: k.volScale, tiers: k.tiers, orderMax: k.orderMax || Infinity,
        lev, taker: k.taker, mmr, long, costK });
      let manualVol;
      if (manual) {
        const { qty: qf, pct } = fields(), kk = 10 ** (k.volScale || 0);
        if (pct >= 0) manualVol = Math.floor(maxVol * pct / 100 * kk + 1e-9) / kk; // slider "NN %" of the max openable
        else if (num(qf?.value) > 0) manualVol = S.fieldVol(qf.value, k, entry, long);
        else if (qf === document.activeElement) manualVol = 0; else manual = false;
      }
      const o = { balance: bal, riskPct: c.riskHold ? Infinity : c.risk, entry, sl, fOpen: taker ? fT : fM, fClose: fT, fTp: S.setStops ? fM : fT, // TP is a maker limit only where Bracket makes it one; a form TP is a market order
        rr: c.rr, lev, cs: k.cs, volScale: k.volScale, maxVol, manualVol };
      const tp = rrTp(o), r = k.ready === false ? null : rrSize(o);
      const pct = (x, kind) => `${+(x * 100).toFixed(4)} % ${kind}`; // the fees the sizing uses, as the exchange charges them
      const feePct = `Open ${pct(o.fOpen, taker ? 'taker' : 'maker')} · TP ${pct(o.fTp, S.setStops ? 'maker' : 'taker')} · SL ${pct(fT, 'taker')} (${S.name})`;
      if (ids.tp && tp && tp !== lastTp) moveTo(chart, ids.tp, lastTp = tp); // before any balance check
      zone(chart, 'sl', entry, sl, c.slColor, c);
      zone(chart, 'tp', entry, ids.tp && tp, c.tpColor, c);
      const vals = c.labelValues && r?.vol > 0, texts = {
        entry: vals ? `ENTRY · ${q(r.vol)}` : 'ENTRY', sl: vals ? `SL · −${f(r.risk, 2)} USDT` : 'SL',
        tp: vals && r.tp ? `TP ${c.rr}R · +${f(r.profit, 2)} USDT` : 'TP' };
      for (const key in texts) label(chart, key, texts[key]);
      pub = { site: S.name, symbol: k.symbol, res: chart.resolution(), dec, texts, lines: { entry, sl, tp: ids.tp && tp ? tick(tp) : null } };
      const openPosition = R.positions.find((x) => x.sym === k.symbol);
      pub.position = openPosition ? (R.beVisual?.id === openPosition.id ? R.beVisual : {
        id: openPosition.id, sym: openPosition.sym, side: openPosition.side, entry: openPosition.avg,
        sl: null, tp: null, beTrigger: null, beAt: c.beAt, beHit: false,
      }) : null;
      // What the app needs to size a simulated position with its own balance (same math, the exchange's fees / leverage / limits).
      pub.calc = { fOpen: o.fOpen, fClose: fT, fTp: o.fTp, lev, maxLev: k.maxLev ?? null, cs: k.cs, volScale: k.volScale, rr: c.rr, market, last: lastPrice(),
        orderMax: k.orderMax || null, tiers: k.tiers, taker: k.taker, mmr, costK: costK ?? null, unitName: k.unitName, qDec: k.qDec ?? null,
        // The most this account can open right now (top bar of the app): equity, leverage cap, biggest size and its value.
        cap: bal > 0 ? { bal, lev, levMax: k.levCap ?? k.maxLev ?? null, qty: q(maxVol), value: maxVol * k.cs * entry, unit: k.unitName === 'Cont' ? k.baseCoin : k.unitName } : null };
      pub.positions = R.positions.map((x) => ({ ...x, upnl: x.sym === k.symbol && x.avg > 0 && x.vol > 0
        ? (x.side === 'LONG' ? 1 : -1) * (lastPrice() - x.avg) * x.vol * (x.cs ?? k.cs) : null }));
      maxRisk = r ? r.maxRiskPct : Infinity;
      pub.riskPct = r ? r.riskPct : null; // what this size really risks
      const mr = maxRisk < Infinity ? (Math.floor(maxRisk * 100) / 100).toFixed(2) : '';
      if ((document.documentElement.dataset.rrMax ?? '') !== mr) document.documentElement.dataset.rrMax = mr; // popup caps risk at this (via bridge.js)
      riskBar(c);
      if (k.ready === false) return render([['Status', `Waiting for ${S.name}'s contract data… (reload the page if it stays)`]]);
      if (!(bal > 0)) return render([['Status', `Available 0 – log in / transfer funds to ${S.name} Futures`]]);
      if (!r) return render([['Status', 'Invalid lines – press ↺ to reset']]);

      const form = r.vol > 0 && k.fillable !== false ? fillForm({ limit: !market, entry, sl, tp: tp && tick(tp), dec,
        qty: manual ? null : S.qtyValue(r.vol, k, entry, market, long) }) : [];
      const coin = k.unitName === 'Cont' ? `${fmt(r.qty, 5)} ${k.baseCoin}` : `≈ ${f(r.notional, 2)} USDT`;
      pub.hud = { side: r.side, mode: market ? 'Market' : 'Limit', margin: `${cross ? 'Cross' : 'Isolated'} ${lev}x`, qty: r.vol != null ? q(r.vol) : fmt(r.qty, 5),
        coin, risk: f(r.risk, 2), riskPct: f(r.riskPct, 2), reward: r.tp ? f(r.profit, 2) : null, rr: c.rr, manual,
        entry: f(entry, dec), sl: `${f(sl, dec)} · ${f(r.distPct, 2)} %`, tp: r.tp ? f(tick(r.tp), dec) : null, value: f(r.notional, 2),
        marginUsd: f(r.margin, 2), fees: f(r.fees, 3), bal: f(bal, 2), trades: R.trades, form, maxRisk: r.maxRiskPct,
        feePct, ready: form.length > 0 && form.every(([, ok]) => ok) && form.some(([l]) => l === 'SL') }; // the bracket must be in the form
      const stat = (key, v, sub, color) => `<div><span>${key}</span><b${color ? ` style="color:${esc(color)}"` : ''}>${v}</b><small>${sub}</small></div>`;
      const [qn, qu] = r.vol != null ? q(r.vol).split(' ') : [fmt(r.qty, 5), ''];
      render([
        c.cardSide && ['Side', `<span class="${long ? 'L' : 'S'}">${r.side}</span> · ${market ? 'Market' : 'Limit'} · ${cross ? 'Cross' : 'Isolated'} ${lev}x`],
        `<div class="k">${stat(manual ? 'Your qty' : 'Qty', `${qn}<em> ${esc(qu)}</em>`, esc(coin))
          }${stat('Risk', `−${f(r.risk, 2)}`, `${f(r.riskPct, 2)} % · USDT`, c.slColor)
          }${stat('Reward', r.tp ? `+${f(r.profit, 2)}` : '–', r.tp ? `${c.rr}R · USDT` : 'no TP', c.tpColor)}</div>`,
        c.cardPrices && ['Entry', f(entry, dec)],
        c.cardPrices && ['SL', `${f(sl, dec)} · ${f(r.distPct, 2)} %`],
        c.cardPrices && r.tp && ['TP', f(tick(r.tp), dec)],
        c.cardValue && ['Value / Margin', `${f(r.notional, 2)} / ${f(r.margin, 2)} USDT`],
        c.cardValue && ['Fees (open + SL)', `${f(r.fees, 3)} USDT`],
        c.cardValue && ['Fees %', feePct],
        c.cardForm && ['Order form', form.map(([l, ok]) => `<i class="${CHIP[ok][0]}">${CHIP[ok][1]} ${l}</i>`).join('') || '–'],
        c.cardTrades && ['Trades today', R.trades],
      ], [
        r.capped && !c.riskHold && `Risk capped to ${f(r.riskPct, 2)} % – the most you can open (${q(maxVol)} at ${lev}x)`,
        manual && r.vol > maxVol && `Your qty is more than you can open (max ${q(maxVol)})`,
        manual && r.riskPct > c.risk + 0.005 && `Your qty risks ${f(r.riskPct, 2)} % (setting ${c.risk} %)`,
        r.vol === 0 && `Below the minimum size (${q(1)})`,
        r.margin > bal && `Not enough margin – needs ${Math.ceil(r.notional / bal)}x or more`,
        k.modeNote,
        k.liq ? (long ? sl <= k.liq : sl >= k.liq) && `SL is beyond ${S.name}'s liquidation price ${f(k.liq, dec)}!` // the exchange's own estimate
          : !cross && r.distPct / 100 >= 1 / lev - mmr && `SL is beyond liquidation (isolated ${lev}x)!`,
        k.feeSrc === 'default' && `Fees: ${S.name} standard ${f(fM * 100, 3)} % / ${f(fT * 100, 3)} % – your own rate isn't read yet`,
      ]);
    }

    // Risk field + "your qty" chip. The field shows the setting unless you're typing in it.
    function riskBar(c) {
      if (riskIn !== document.activeElement && +riskIn.value !== c.risk) riskIn.value = c.risk;
      riskIn.disabled = !!c.locked;
      riskIn.max = maxRisk < Infinity ? Math.floor(maxRisk * 100) / 100 : '';
      const tip = c.locked ? '🔒 locked' : ''; // no "max %" chip (empty = hidden by CSS)
      const mx = rk.querySelector('.mx');
      if (mx.textContent !== tip) mx.textContent = tip;
      mx.disabled = !!c.locked;
      autoBtn.hidden = !manual;
      rk.classList.toggle('noin', !c.cardRisk);
      rk.hidden = !c.cardRisk && !manual;
    }

    // Warnings first (the card can sit below the fold), then rows: [label, value] or a raw HTML string.
    function render(rows, warns = []) {
      const w = [document.documentElement.dataset.rrStale && '⟳ Bracket was updated – reload this tab (F5) to use the new version',
        R.block && `⛔ ${Date.now() < R.flashUntil ? 'BLOCKED – ' : ''}${R.block}`, ...warns].filter(Boolean).join('\n');
      const tr = tradeLine(), html = (w ? `<div class="w">${esc(w)}</div>` : '') + (tr ? `<div class="t">${esc(tr)}</div>` : '')
        + rows.filter(Boolean).map((x) => typeof x === 'string' ? x : `<div class="r"><span>${x[0]}</span><span>${x[1]}</span></div>`).join('');
      if (html !== lastHtml) body.innerHTML = lastHtml = html;
      app.publish(pub, w.split('\n').filter((x) => x && !x.startsWith('⛔')), rows.find((x) => x?.[0] === 'Status')?.[1], tradeLine());
    }
    // The open trade: locked, and where its SL goes at break-even.
    const tradeLine = () => R.hold && `🔒 ${R.hold}\nNo adding · no manual close · TP/SL locked${R.beText ? `\n${R.beText}` : ''}`;


    // ---- Terminal (app.html): rr-app.js drives it with what the card has worked out. ----
    let pub = {}; // what the app gets: lines, size, HUD, position (set in update)
    const app = RR.linkApp({
      get ids() { return ids; }, get pub() { return pub; },
      update, setMode, goMarket, ensureLines, isMarket, moveTo,
      holdEntry: () => { holdEntryUntil = Date.now() + 1500; }, // until the page's own state lands
    });

    setInterval(() => document.hidden && update(), 1000); // no animation frames in a background tab

    setInterval(ensureLines, 500);
    (function tick() { requestAnimationFrame(tick); update(); })(); // every frame too (market price, settings, store changes)
  }
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', init); else init();
})();
