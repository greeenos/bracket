// History tab of the bottom panel (app.js): the account's closed trades as figures, charts and tables. The numbers come
// from rrStats (calc.js); this file only draws them. PnL is after trading fees; funding isn't in Lighter's fills.
globalThis.STATS = (() => {
  const DAY = 864e5, RANGE = [['7', '7D'], ['30', '30D'], ['90', '90D'], ['', 'All']], WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const q = { view: 'stats', days: '', sym: '', side: '' }; // the filters apply to both views
  const usd = (x) => signed(x, 2), cls = (x) => x > 0 ? 'up' : x < 0 ? 'dn' : '', pct = (x) => `${f(x * 100, 0)} %`;
  const pf = (s) => s.pf === Infinity ? '∞' : s.pf == null ? '–' : f(s.pf, 2);
  const span = (ms) => ms == null ? '–' : held(ms);
  const day = (t) => new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' });
  const when = (t) => new Date(t).toLocaleString([], { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const many = (n) => `${n} trade${n === 1 ? '' : 's'}`;
  const nice = (x) => { const p = 10 ** Math.floor(Math.log10(x)), k = x / p; return (k <= 1 ? 1 : k <= 2 ? 2 : k <= 5 ? 5 : 10) * p; };
  const filter = (list) => {
    const from = q.days ? new Date().setHours(0, 0, 0, 0) - (q.days - 1) * DAY : 0; // whole days, today included
    return list.filter((t) => t.closedAt >= from && (!q.sym || t.sym === q.sym) && (!q.side || t.side === q.side));
  };

  // ---- drawing. A chart is an SVG of its box's own width; `.hit` areas carry the tooltip (value, then what it is).
  const L = 48, R = 10, T = 10;
  const hit = (x, y, w, h, value, label, cx, cy) => `<rect class="hit" x="${x}" y="${y}" width="${Math.max(1, w)}" height="${h}" data-v="${esc(value)}" data-l="${esc(label)}" data-cx="${cx}" data-cy="${cy}"/>`;
  const scale = (lo, hi, y0, y1) => { // 0 is always in, ticks on round numbers
    lo = Math.min(0, lo); hi = Math.max(0, hi); if (lo === hi) hi = 1;
    const st = nice((hi - lo) / 4), a = Math.floor(lo / st + 1e-9) * st, b = Math.ceil(hi / st - 1e-9) * st, d = st < 1 ? Math.min(4, Math.ceil(-Math.log10(st) - 1e-9)) : 0;
    const y = (v) => y1 - (v - a) / (b - a) * (y1 - y0), ticks = Array.from({ length: Math.round((b - a) / st) + 1 }, (_, i) => +(a + i * st).toFixed(6));
    return { y, ticks, text: (v) => (v < 0 ? '−' : '') + (Math.abs(v) >= 1e4 ? `${f(Math.abs(v) / 1e3, st < 1e3 ? 1 : 0)}K` : f(Math.abs(v), d)) };
  };
  const gridY = (s, w) => s.ticks.map((v) => `<line class="${v ? 'gl' : 'zl'}" x1="${L}" x2="${w - R}" y1="${s.y(v)}" y2="${s.y(v)}"/><text x="${L - 6}" y="${s.y(v) + 4}" text-anchor="end">${s.text(v)}</text>`).join('');
  const bar = (x, w, y0, y1, c) => { // square at the zero line, 4 px corners at the value's end
    const h = Math.abs(y1 - y0), r = Math.min(4, w / 2, h), s = y1 < y0 ? 1 : -1;
    return h < 0.5 ? '' : `<path class="${c}" d="M${x} ${y0}V${y1 + s * r}Q${x} ${y1} ${x + r} ${y1}H${x + w - r}Q${x + w} ${y1} ${x + w} ${y1 + s * r}V${y0}Z"/>`;
  };
  const svg = (w, h, name, body) => `<svg width="${w}" height="${h}" tabindex="0" role="img" aria-label="${esc(name)}">${body}<line class="cross" y1="${T}" y2="${h - 20}"/><circle class="dot" r="4"/></svg>`;
  // items: { v, at (axis label or ''), value, label (tooltip) }
  const columns = (w, h, name, items) => {
    const s = scale(Math.min(...items.map((x) => x.v)), Math.max(...items.map((x) => x.v)), T, h - 22), sl = (w - L - R) / items.length, bw = Math.max(1, Math.min(24, sl - 2));
    let end = -1e9; // an axis label that would touch the one before it is left out
    return svg(w, h, name, gridY(s, w) + items.map((it, i) => {
      const x = L + i * sl, half = it.at.length * 3.2, cx = x + sl / 2, show = it.at && cx - half > end + 6 && cx + half <= w;
      if (show) end = cx + half;
      return bar(cx - bw / 2, bw, s.y(0), s.y(it.v), it.v < 0 ? 'neg' : 'pos') + (show ? `<text x="${cx}" y="${h - 6}" text-anchor="middle">${esc(it.at)}</text>` : '')
        + hit(x, T, sl, h - T - 22, it.value, it.label, cx, '');
    }).join(''));
  };

  const DRAW = {
    equity(w, st) {
      const h = 250, dh = 56, y1 = h - dh - 34, c = st.curve, t0 = c[0].t, t1 = Math.max(c.at(-1).t, t0 + 1), x = (t) => L + (t - t0) / (t1 - t0) * (w - L - R);
      const s = scale(Math.min(...c.map((p) => p.eq)), Math.max(...c.map((p) => p.eq)), T, y1), d0 = y1 + 16, d1 = d0 + Math.min(h - 22 - d0, s.y(0) - s.y(st.dd)), dd = (v) => d0 + (st.dd ? v / st.dd : 0) * (d1 - d0); // never drawn deeper than the same USDC in the curve above
      // Steps: the balance only moves when a trade closes.
      const steps = (y) => c.map((p, i) => i ? `H${x(p.t).toFixed(1)}V${y(p).toFixed(1)}` : `M${x(p.t).toFixed(1)} ${y(p).toFixed(1)}`).join('');
      const eq = steps((p) => s.y(p.eq)), un = steps((p) => dd(p.dd)), n = Math.max(2, Math.min(7, Math.floor(w / 130))), near = t1 - t0 < 3 * DAY, said = new Set();
      const xt = Array.from({ length: n }, (_, i) => { const t = t0 + (t1 - t0) * i / (n - 1), at = near ? when(t) : day(t); if (said.has(at)) return ''; said.add(at); return `<text x="${x(t)}" y="${h - 6}" text-anchor="${i ? i === n - 1 ? 'end' : 'middle' : 'start'}">${esc(at)}</text>`; }).join('');
      const mid = (a, b) => (x(a.t) + x(b.t)) / 2;
      return svg(w, h, `Net PnL over time, ${usd(st.net)} USDC after ${many(st.n)}`, gridY(s, w) + `<path class="wash" d="${eq}V${s.y(0)}H${x(t0)}Z"/><path class="eq" d="${eq}"/><circle class="end" r="4" cx="${x(t1)}" cy="${s.y(c.at(-1).eq)}"/>`
        + `<line class="zl" x1="${L}" x2="${w - R}" y1="${d0}" y2="${d0}"/><text x="${L - 6}" y="${d0 + 4}" text-anchor="end">0</text>${d1 - d0 > 14 ? `<text x="${L - 6}" y="${d1 + 2}" text-anchor="end">−${f(st.dd, st.dd < 100 ? 2 : 0)}</text>` : ''}${st.dd ? `<path class="under" d="${un}V${d0}H${x(t0)}Z"/>` : ''}` + xt
        + c.slice(1).map((p, i) => { const a = i ? mid(c[i], p) : L, b = c[i + 2] ? mid(p, c[i + 2]) : w - R, t = p.trade;
          return hit(a, T, b - a, h - T - 22, `${usd(p.eq)} USDC`, `${when(p.t)} · ${t.sym} ${t.side} ${usd(t.pnl)}${p.dd > 0.005 ? ` · ${f(p.dd, 2)} below the peak` : ''}`, x(p.t), s.y(p.eq)); }).join(''));
    },
    periods(w, st, list) {
      const first = new Date(list.at(-1).closedAt), days = (list[0].closedAt - first) / DAY, unit = days <= 45 ? 'day' : days <= 300 ? 'week' : 'month';
      const start = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); if (unit === 'week') d.setDate(d.getDate() - (d.getDay() + 6) % 7); if (unit === 'month') d.setDate(1); return d; };
      const step = (d) => { const n = new Date(d); if (unit === 'month') n.setMonth(n.getMonth() + 1); else n.setDate(n.getDate() + (unit === 'week' ? 7 : 1)); return n; };
      const by = Map.groupBy(list, (t) => +start(t.closedAt)), items = [];
      for (let d = start(+first); +d <= list[0].closedAt; d = step(d)) { // days without a trade keep their place
        const g = by.get(+d) || [], v = g.reduce((a, t) => a + t.pnl, 0), at = unit === 'month' ? d.toLocaleDateString([], { month: 'short', year: '2-digit' }) : day(d);
        items.push({ v, at, value: g.length ? `${usd(v)} USDC` : 'No trades', label: `${unit === 'week' ? 'Week from ' : ''}${at}${g.length ? ` · ${many(g.length)}` : ''}` });
      }
      return columns(w, 190, `Net PnL per ${unit}`, items);
    },
    spread(w, st, list) {
      const v = list.map((t) => t.pnl), lo = Math.min(0, ...v), hi = Math.max(0, ...v), b = nice((hi - lo || 1) / 10), a = Math.floor(lo / b + 1e-9), n = Math.max(1, Math.floor(hi / b + 1e-9) - a + 1);
      const cnt = Array(n).fill(0), dec = b < 1 ? Math.min(4, Math.ceil(-Math.log10(b) - 1e-9)) : 0;
      for (const x of v) cnt[Math.floor(x / b + 1e-9) - a]++;
      const h = 190, s = scale(0, Math.max(4, ...cnt), T, h - 22), sl = (w - L - R) / n, bw = Math.max(1, Math.min(24, sl - 2)), every = Math.ceil(52 / sl); // at least 4 high: ticks stay whole trades
      return svg(w, h, 'How many trades ended at which PnL', gridY(s, w) + cnt.map((k, i) => { const x = L + i * sl, from = (a + i) * b;
        return bar(x + (sl - bw) / 2, bw, s.y(0), s.y(k), from < 0 ? 'neg' : 'pos') + ((a + i) % every === 0 ? `<text x="${x}" y="${h - 6}" text-anchor="middle">${from < 0 ? '−' : ''}${f(Math.abs(from), dec)}</text>` : '')
          + hit(x, T, sl, h - T - 22, many(k), `${signed(from, dec)} to ${signed(from + b, dec)} USDC`, x + sl / 2, ''); }).join(''));
    },
    slots(w, name, list, n, key, at) {
      const g = Array.from({ length: n }, () => []);
      for (const t of list) g[key(new Date(t.openedAt || t.closedAt))].push(t);
      return columns(w, 190, name, g.map((x, i) => { const s = rrStats(x); return { v: s.net, at: at(i), value: s.n ? `${usd(s.net)} USDC` : 'No trades', label: `${n === 24 ? `${i}:00–${i}:59` : WD[i]}${s.n ? ` · ${many(s.n)} · ${pct(s.win)} won` : ''}` }; }));
    },
    hours: (w, st, list) => DRAW.slots(w, 'Net PnL by the hour a trade was opened', list, 24, (d) => d.getHours(), (i) => i % 3 ? '' : String(i)),
    week: (w, st, list) => DRAW.slots(w, 'Net PnL by the weekday a trade was opened', list, 7, (d) => (d.getDay() + 6) % 7, (i) => WD[i]),
    hold(w, st, list) {
      const p = list.filter((t) => t.openedAt).map((t) => ({ t, m: Math.max(1, (t.closedAt - t.openedAt) / 60e3) })), h = 190;
      if (!p.length) return '<p class="note">The opening of these trades is older than the fills read.</p>';
      const s = scale(Math.min(...p.map((x) => x.t.pnl)), Math.max(...p.map((x) => x.t.pnl)), T, h - 22), top = Math.max(10, ...p.map((x) => x.m)) * 1.15, x = (m) => L + 8 + Math.log(m) / Math.log(top) * (w - L - R - 16);
      return svg(w, h, 'PnL against how long a trade was held', gridY(s, w) + [[1, '1m'], [5, '5m'], [15, '15m'], [60, '1h'], [240, '4h'], [1440, '1d'], [10080, '1w'], [43200, '30d']].filter(([m]) => m <= top).map(([m, l]) => `<text x="${x(m)}" y="${h - 6}" text-anchor="middle">${l}</text>`).join('')
        + p.map(({ t, m }) => `<circle class="pt ${t.pnl < 0 ? 'neg' : 'pos'}" r="4" cx="${x(m)}" cy="${s.y(t.pnl)}"/>`).join('')
        + p.map(({ t, m }) => hit(x(m) - 12, s.y(t.pnl) - 12, 24, 24, `${usd(t.pnl)} USDC`, `${t.sym} ${t.side} · held ${held(t.closedAt - t.openedAt)} · ${when(t.closedAt)}`, x(m), s.y(t.pnl))).join(''));
    },
  };

  // ---- figures and tables
  const kpi = (label, value, sub = '', c = '') => `<div><span>${label}</span><b class="${c}">${value}</b><small>${sub}</small></div>`;
  const figures = (s) => `<div class="kpis">`
    + kpi('Net PnL', `${usd(s.net)}<em>USDC</em>`, `after ${f(s.fees, 2)} in fees`, cls(s.net))
    + kpi('Win rate', pct(s.win), `<i class="wl2" aria-hidden="true">${s.wins ? `<u class="pos" style="flex:${s.wins}"></u>` : ''}${s.losses ? `<u class="neg" style="flex:${s.losses}"></u>` : ''}</i>${s.wins} won, ${s.losses} lost`)
    + kpi('Profit factor', pf(s), 'won ÷ lost')
    + kpi('Average trade', usd(s.avg), 'expectancy, USDC', cls(s.avg))
    + kpi('Average win ÷ loss', s.payoff == null ? '–' : f(s.payoff, 2), `${s.wins ? usd(s.avgWin) : '–'} / ${s.losses ? usd(s.avgLoss) : '–'}`)
    + kpi('Max drawdown', s.dd ? `−${f(s.dd, 2)}` : '0.00', 'from the peak, USDC') + '</div>';
  const table = (head, rows) => `<div class="tw"><table class="tbl"><thead><tr>${head.map((x) => `<th>${x}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
  const groupRow = (name, list, sym) => { const s = rrStats(list); return `<tr${sym ? ` data-sym="${esc(sym)}"` : ' class="still"'}><td><b>${esc(name)}</b></td><td>${s.n}</td><td class="${cls(s.net)}">${usd(s.net)}</td><td>${pct(s.win)}</td><td>${pf(s)}</td><td class="${cls(s.avg)}">${usd(s.avg)}</td><td>${f(s.fees, 2)}</td><td>${span(s.hold)}</td></tr>`; };
  const GH = ['Trades', 'Net PnL', 'Won', 'Profit factor', 'Average', 'Fees', 'Held'];
  const groups = (list) => { const g = [...Map.groupBy(list, (t) => t.sym)].sort((a, b) => rrStats(b[1]).net - rrStats(a[1]).net); return table(['Market', ...GH], g.map(([k, l]) => groupRow(k, l, k)).join('')); };
  const sides = (list) => table(['Side', ...GH], ['LONG', 'SHORT'].map((k) => [k, list.filter((t) => t.side === k)]).filter(([, l]) => l.length).map(([k, l]) => groupRow(k, l)).join(''));
  const details = (s) => {
    const row = (k, v) => `<span>${k}</span><b>${v}</b>`, one = (t) => t ? `${esc(t.sym)} <span class="${cls(t.pnl)}">${usd(t.pnl)}</span>` : '–';
    return `<div class="kv">${row('Best trade', one(s.best))}${row('Worst trade', one(s.worst))}${row('Won in total', usd(s.gain))}${row('Lost in total', s.loss ? usd(-s.loss) : '0.00')}${row('Longest winning streak', s.streakWin)}${row('Longest losing streak', s.streakLoss)}`
      + `${row('Winners held', span(s.holdWin))}${row('Losers held', span(s.holdLoss))}${row('Traded volume', `${f(s.volume, 0)} USDC`)}${row('Net PnL ÷ max drawdown', s.dd ? f(s.net / s.dd, 2) : '–')}${row('System quality (SQN)', s.sqn == null ? 'from 30 trades' : f(s.sqn, 2))}</div>`;
  };
  const trades = (list) => `<table class="tbl"><thead><tr><th>Symbol</th><th>Side</th><th>Size</th><th>Entry</th><th>Exit</th><th>PnL</th><th>Fees</th><th>Closed</th><th>Held</th><th>Reason</th></tr></thead><tbody>${list.map((t) => {
    const m = markets[t.sym], d = m?.dec ?? 2;
    return `<tr data-sym="${esc(t.sym)}"><td><b>${esc(t.sym)}</b></td><td class="${t.side === 'LONG' ? 'up' : 'dn'}">${t.side}</td><td>${f(t.size, m?.sizeDec ?? 4)}</td><td>${f(t.entry, d)}</td><td>${f(t.exit, d)}</td><td class="${t.pnl >= 0 ? 'up' : 'dn'}">${usd(t.pnl)}</td>`
      + `<td>${f(t.fee, 2)}</td><td>${when(t.closedAt)}</td><td>${t.openedAt ? held(t.closedAt - t.openedAt) : '–'}</td><td class="${cls(t.pnl)}">${t.reason || '–'}</td></tr>`; }).join('')}</tbody></table>`;

  // ---- the tab
  let box, tip, src = null, note = '', more = false, drawn = '';
  const fig = (k, title, sub = '', wide = '') => `<figure class="${wide}"><figcaption>${title}${sub ? `<small>${sub}</small>` : ''}</figcaption><div data-plot="${k}"></div></figure>`;
  function draw() {
    const all = src || [], list = filter(all), out = $('.hout', box), top = box.scrollTop, syms = [...new Set(all.map((t) => t.sym))].sort();
    for (const b of box.querySelectorAll('[data-view]')) { const on = b.dataset.view === q.view; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    for (const b of box.querySelectorAll('[data-days]')) { const on = b.dataset.days === q.days; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    const sel = $('.hsym', box), opts = `<option value="">All markets</option>${syms.map((s) => `<option>${esc(s)}</option>`).join('')}`;
    if (sel.dataset.o !== opts) { sel.innerHTML = sel.dataset.o = opts; if (q.sym && !syms.includes(q.sym)) q.sym = ''; sel.value = q.sym; }
    $('.hbar', box).hidden = !all.length; tip.hidden = true;
    $('.hn', box).textContent = `${many(list.length)}${more ? ' · from your last 1,000 fills' : ''}`;
    if (!list.length) { out.innerHTML = `<div class="empty">${esc(all.length ? 'No closed trades match these filters.' : note)}</div>`; return; }
    if (q.view === 'trades') { out.innerHTML = trades(list); box.scrollTop = top; return; }
    const s = rrStats(list);
    out.innerHTML = figures(s) + (s.n < 30 ? `<p class="note few">Only ${many(s.n)}: below about 30, these figures say more about luck than about your trading.</p>` : '')
      + `<div class="figs">${fig('equity', 'Net PnL over time', 'below it, how far under its peak · USDC', 'wide')}${fig('periods', 'Net PnL by date', 'USDC')}${fig('spread', 'Spread of results', 'trades by PnL, USDC')}${fig('hours', 'By hour opened', 'net PnL, USDC, your time')}${fig('week', 'By weekday opened', 'net PnL, USDC')}${fig('hold', 'PnL by time held', 'one dot per trade, USDC')}`
      + `<figure><figcaption>Details</figcaption>${details(s)}</figure><figure class="wide"><figcaption>By market</figcaption>${groups(list)}</figure><figure class="wide"><figcaption>Long and short</figcaption>${sides(list)}</figure></div>`;
    for (const e of out.querySelectorAll('[data-plot]')) e.innerHTML = DRAW[e.dataset.plot](Math.max(240, Math.floor(e.clientWidth)), s, list);
    box.scrollTop = top;
  }
  // The hovered (or, with the arrow keys, the picked) mark: tooltip, hairline, dot.
  function point(h) {
    const old = $('.hit.on', box); if (old === h) return;
    old?.classList.remove('on'); old?.ownerSVGElement.classList.remove('live', 'liney');
    tip.hidden = !h; if (!h) return;
    const g = h.ownerSVGElement, { cx, cy, v, l } = h.dataset, c = $('.cross', g), d = $('.dot', g), r = g.getBoundingClientRect(), y = cy ? +cy : 24;
    h.classList.add('on'); g.classList.add('live'); g.classList.toggle('liney', !!cy);
    c.setAttribute('x1', cx); c.setAttribute('x2', cx); if (cy) { d.setAttribute('cx', cx); d.setAttribute('cy', cy); }
    tip.firstChild.textContent = v; tip.lastChild.textContent = l;
    const left = r.left + +cx + 12, over = left + tip.offsetWidth > innerWidth - 8;
    tip.style.left = `${Math.max(8, over ? r.left + +cx - tip.offsetWidth - 12 : left)}px`;
    tip.style.top = `${Math.max(8, Math.min(innerHeight - tip.offsetHeight - 8, r.top + y - tip.offsetHeight - 8))}px`;
  }
  function mount(el) {
    box = el; drawn = '';
    const seg = (k, list) => `<div class="seg" role="group" aria-label="${k === 'view' ? 'View' : 'Closed in the last'}">${list.map(([v, t]) => `<button type="button" data-${k}="${v}">${t}</button>`).join('')}</div>`;
    el.innerHTML = `<div class="hist"><div class="hbar" hidden>${seg('view', [['stats', 'Statistics'], ['trades', 'Trades']])}${seg('days', RANGE)}<select class="in hsym" aria-label="Market"></select>`
      + `<select class="in hside" aria-label="Side"><option value="">Long and short</option><option value="LONG">Long only</option><option value="SHORT">Short only</option></select><span class="hn"></span></div><div class="hout"></div></div>`;
    if (!tip) { tip = document.createElement('div'); tip.className = 'stip'; tip.append(document.createElement('b'), document.createElement('span')); document.body.append(tip); }
    tip.hidden = true;
    const root = el.firstChild;
    $('.hside', root).value = q.side;
    root.onclick = (e) => { const d = e.target.closest('.hbar button')?.dataset; if (!d) return; if (d.view) { q.view = d.view; box.scrollTop = 0; } else q.days = d.days; draw(); };
    root.onchange = () => { q.sym = $('.hsym', root).value; q.side = $('.hside', root).value; draw(); };
    root.onpointermove = root.onpointerdown = (e) => point(e.target.closest('.hit')); root.onpointerleave = (e) => { if (e.pointerType === 'mouse') point(null); }; // a tapped mark keeps its tooltip
    root.addEventListener('focusout', () => point(null));
    root.onkeydown = (e) => {
      const g = e.target.closest('svg[tabindex]'), by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!g || !by) return;
      e.preventDefault(); e.stopPropagation();
      const hs = [...g.querySelectorAll('.hit')].sort((a, b) => a.dataset.cx - b.dataset.cx), i = hs.findIndex((x) => x.classList.contains('on'));
      point(hs[i < 0 ? by > 0 ? 0 : hs.length - 1 : Math.max(0, Math.min(hs.length - 1, i + by))]);
    };
    box.addEventListener('scroll', () => point(null), { passive: true });
  }
  // Called on every account read: draws only when the trades, the message or the width changed.
  function paint(list, msg, cut) {
    const key = `${list?.map((t) => t.reason).join()}|${list?.length}|${list?.[0]?.closedAt}|${list?.at(-1)?.closedAt}|${msg}|${cut}|${box.clientWidth}|${new Date().getDate()}|${Object.keys(markets).length}`;
    if (key === drawn) return;
    drawn = key; src = list; note = msg; more = cut; draw();
  }
  return { mount, paint, hide: () => { if (tip) tip.hidden = true; } };
})();
