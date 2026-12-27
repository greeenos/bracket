// Bracket on the exchange page (MAIN world). The page scripts share one namespace, RR, so nothing else lands in the
// exchange's globals; they run in this order (manifest): rr-base -> rr-guard -> rr-card -> rr-app.
// Exchange-specific parts – where the data is, the order form, the buttons, the requests – live in site-lighter.js as RR_SITE.
(() => {
  // State shared between the page scripts (who writes it in brackets).
  const R = globalThis.RR = {
    block: '', // no new positions: daily limit, loss limit, losing streak, cooldown (rr-guard)
    hold: '', // the market on the page is in a trade: no adding to it (rr-guard)
    trades: '–', // "2/3 · history" for the card (rr-guard)
    flashUntil: 0, // the Open buttons flash red until then (flash)
    closedToday: null, dayRisk: null, // today's closed positions and 1 R in USDT (rr-guard -> the app)
    positions: [], // open positions as the adapter reads them (rr-guard)
    beVisual: null, beText: '', // the open trade's SL / break-even plan (rr-guard -> card, app)
    riskOverride: null, // risk typed into the card, applied at once until storage echoes it back (rr-card)
    tickAt: 0, // last live tick from the exchange chart (rr-card; rr-app polls the last bar without one)
  };
  // Settings from bridge.js.
  let cfgStr, cfgObj = RR_DEF;
  const cfg = () => {
    const s = document.documentElement.dataset.rrCfg;
    if (s !== cfgStr) {
      cfgStr = s;
      try { cfgObj = { ...RR_DEF, ...JSON.parse(s) }; } catch { cfgObj = RR_DEF; }
      if (cfgObj.risk === R.riskOverride) R.riskOverride = null;
    }
    return R.riskOverride == null ? cfgObj : { ...cfgObj, risk: R.riskOverride, riskHold: false };
  };
  const tv = () => document.querySelector('iframe[id^="tradingview_"]')?.contentWindow?.tradingViewApi;
  const num = (s) => parseFloat(String(s).replace(/[^\d.-]/g, ''));
  const fmt = (n, d) => (+n.toPrecision(d)).toString();
  const nf = {}, f = (x, d) => (nf[d] ??= new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })).format(x); // like the exchanges: 83,344.5
  const rgba = (hex, a) => `rgba(${hex.slice(1).match(/../g).map((h) => parseInt(h, 16))},${a})`;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const now = () => Date.now() / 1000 | 0;
  // Exchange UIs react to the full pointer sequence; a bare .click() is ignored on some of their controls.
  const press = (el) => { for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'])
    el.dispatchEvent(new (t[0] === 'p' ? PointerEvent : MouseEvent)(t, { bubbles: true, cancelable: true, button: 0, view: window })); };
  const LOGO = '<svg fill="none" viewBox="0 0 186 174"><path fill="currentColor" d="M178.281 34.67c3.377 3.053 5.805 7.096 6.546 11.588.038.997.057 1.984.057 2.982l.004.901q.006 1.493.007 2.986l.008 2.143q.011 3.517.016 7.036l.005 2.426q.011 5.701.016 11.404.006 6.57.03 13.14.016 5.085.018 10.17 0 3.035.015 6.068.013 2.858.006 5.715 0 1.044.008 2.088c.046 6.363-.999 11.896-5.427 16.768-5.405 5.104-11.1 5.511-18.147 5.529-4.486.019-7.936.378-11.356 3.537-2.207 2.31-2.606 5.209-2.588 8.294l-.019 1.76q-.01 1.364-.007 2.726c.007 6.229-1.463 11.326-5.796 15.995-5.054 4.767-11.062 5.397-17.669 5.37l-2.167.01q-2.922.012-5.844.004-2.448-.002-4.895.004-5.778.01-11.555-.001-5.944-.009-11.888.012-5.12.015-10.24.01-3.05-.004-6.1.007-2.87.01-5.74-.005-1.046-.003-2.094.004c-5.895.039-10.22-.908-14.799-4.906l-.98-.735c-3.158-2.689-5.077-7.236-5.613-11.289-.349-5.659.807-10.201 4.372-14.684 2.985-3.245 7.084-5.986 11.53-6.648a90 90 0 0 1 3.235-.049l.984-.001q1.631-.002 3.262.001l2.34-.002 5.039-.003a3535 3535 0 0 0 9.337-.014l2.754-.007c6.19-.013 12.378-.024 18.568-.023q6.263.002 12.526-.019 3.313-.012 6.625-.006 3.118.006 6.238-.012 1.14-.004 2.281.003c6.423.036 6.423.036 12.104-2.772 3.744-3.844 3.356-9.223 3.321-14.18q0-1.175.003-2.35.002-2.52-.007-5.041c-.01-2.661-.008-5.321-.003-7.982.009-6.608.002-13.216-.009-19.824-.007-5.138-.011-10.277-.001-15.415q.007-3.961-.011-7.924-.006-2.471.003-4.942 0-1.14-.008-2.28c-.049-6.324.911-11.157 5.282-16.064 7.8-7.468 17.713-7.426 26.423-1.503M55.916.05l.91-.003q1.509-.003 3.019-.001l2.163-.004q2.94-.005 5.88-.005 2.456 0 4.91-.003Q78.593.03 84.386.03q5.974 0 11.947-.01 5.13-.007 10.26-.007 3.063.001 6.126-.005 2.883-.006 5.765 0 1.056 0 2.113-.004 1.445-.003 2.891.002l.838-.006c4.655.032 8.473 1.874 12.019 4.756l.974.725c3.149 2.699 5.335 7.522 5.725 11.644.156 5.154-1.109 9.924-4.372 14.006l-.849 1.212c-2.672 3.083-7.193 5.13-11.175 5.77a90 90 0 0 1-3.243.05l-.986.003-3.27.002q-1.173 0-2.346.004-2.525.005-5.051.006-3.994.004-7.99.016l-2.736.007-1.384.004q-9.3.027-18.6.034-6.275.005-12.549.027-3.319.013-6.638.01-3.123-.001-6.246.015-1.144.005-2.289 0-1.566-.004-3.132.01l-.907-.01c-3.302.05-6.013 1.417-8.351 3.7-2.043 2.61-2.444 5.193-2.422 8.4l-.003.996q-.001 1.643.005 3.287l-.002 2.363q-.003 2.541 0 5.082.004 4.022-.006 8.045-.023 11.438-.018 22.875.004 6.319-.014 12.638-.01 3.995.002 7.988.002 2.491-.01 4.983-.003 1.15.004 2.301c.025 4.194-.079 7.656-2.19 11.415l-.506.911a26 26 0 0 1-1.434 2.191l-.489.697c-1.646 2.133-3.796 3.399-6.104 4.734l-1.212.703c-4.479 1.849-9.884 1.946-14.404.197-4.715-2.274-8.817-6.07-10.76-10.985-1.32-3.944-1.331-7.74-1.32-11.844L.04 116.82q-.01-2.898-.005-5.796.001-2.427-.003-4.852-.008-5.726 0-11.45.005-5.896-.012-11.788Q.006 77.86.01 72.785q.002-3.024-.006-6.049a811 811 0 0 1 .003-5.687q.002-1.04-.004-2.08c-.02-3.748.076-6.936 1.752-10.384l.551-1.156c2.784-4.626 7.012-8.198 12.34-9.534 1.322-.21 2.6-.234 3.938-.252l1.684-.033q1.312-.025 2.624-.04c4.24-.055 7.954-.19 11.443-2.948 2.55-2.768 3.15-5.48 3.171-9.13l.029-1.726q.02-1.344.03-2.688c.043-6.144 1.428-11.1 5.643-15.788C46.612 2.02 51.234.04 55.916.05"/></svg>'; // logo.svg, fill follows the page text color
  // Desktop notifications (bridge.js -> background.js).
  const notify = (title, message) => cfg().notify && postMessage({ rr: 'notify', title, message }, location.origin);
  // info = a neutral (blue) message instead of a refusal.
  const flash = (why, info = false) => {
    if (!info) { R.flashUntil = Date.now() + 2000; document.documentElement.classList.add('rr-flash'); }
    if (!why) return;
    let d = document.getElementById('rr-toast'); // the reason where you're looking: the click may be far from the card
    if (!d) { d = document.createElement('div'); d.id = 'rr-toast'; d.style.cssText = 'position:fixed;top:76px;left:50%;transform:translateX(-50%);z-index:2147483647;max-width:90vw;padding:10px 16px;border-radius:6px;color:#fff;font:600 13px/1.4 Inter,system-ui,"Segoe UI",sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.35);pointer-events:none'; }
    d.style.background = info ? '#3b82f6' : '#f6465d';
    d.textContent = `${info ? '⏱' : '⛔'} Bracket: ${why}`; document.body.append(d);
    clearTimeout(d.t); d.t = setTimeout(() => d.remove(), info ? 6000 : 4000);
  };
  Object.assign(R, { cfg, tv, num, fmt, f, rgba, esc, now, press, LOGO, notify, flash });
})();
