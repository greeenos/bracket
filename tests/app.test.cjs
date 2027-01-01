// Bracket terminal for Lighter (app.html) against a mocked Lighter API, flow collector and Lighter tab: layout, toolbar,
// chart types, indicators, drawings, order flow, watchlist, book, tape, positions, account and orders through the tab.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { EXT, CHROME } = require('./env.cjs');

(async () => {
  const server = http.createServer((req, res) => {
    const file = path.join(EXT, decodeURIComponent(req.url.split('?')[0]));
    if (!file.startsWith(EXT + path.sep)) { res.writeHead(403).end(); return; }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404).end(); return; }
      res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.html') ? 'text/html' : 'application/octet-stream');
      res.end(data);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(() => {
      const store = { sync: { flowUrl: 'https://flow.test:10459' }, local: {} };
      window.netMode = sessionStorage.netMode || '';
      window.saved = store; window.subs = []; window.fetched = [];
      const area = (n) => ({
        get(defaults, cb) { setTimeout(() => cb({ ...defaults, ...store[n] }), 0); },
        set(v, cb) { Object.assign(store[n], v); cb?.(); },
      });
      // ---- the Lighter tab (Bracket loaded there): a port that publishes the card state and records commands ----
      window.tabSent = [];
      window.tabLines = { BTC: { entry: 46950, sl: 46800, tp: 47250 }, ETH: { entry: 1545, sl: 1540, tp: 1555 }, SOL: { entry: 60, sl: 59, tp: 62 } };
      window.tabState = { rr: 'state', site: 'Lighter', symbol: 'BTC', res: '1', dec: 1, lines: { entry: 46950, sl: 46800, tp: 47250 },
        texts: { entry: 'ENTRY · 0.00460 BTC', sl: 'SL · −1.38 USDT', tp: 'TP 2R · +2.76 USDT' }, warns: [],
        hud: { side: 'LONG', mode: 'Limit', margin: 'Cross 50x', qty: '0.00460', coin: 'BTC', risk: '1.38', riskPct: '2.00', reward: '2.76', rr: 2,
          entry: '46,950.0', sl: '46,800.0 · 0.32 %', tp: '47,250.0', ready: true, maxRisk: 3.047 } };
      window.chrome = { storage: { sync: area('sync'), local: area('local'), onChanged: { addListener() {} } }, runtime: { openOptionsPage() {}, lastError: null },
        tabs: {
          query: async () => [{ id: 9, url: 'https://app.lighter.xyz/trade/BTC', lastAccessed: 1 }],
          connect: () => {
            const port = { onMessage: { addListener(fn) { port.fn = fn; } }, onDisconnect: { addListener() {} },
              postMessage(m) {
                tabSent.push(m);
                // Asked for another market, the tab opens it and reports its lines there.
                if (m.type === 'symbol') Object.assign(tabState, { symbol: m.base, lines: tabLines[m.base] });
                if (m.type === 'hello' || m.type === 'symbol') setTimeout(() => port.fn({ ...tabState }), 5);
              } };
            window.tabPort = port; return port;
          },
        } };
      // ---- Lighter REST ----
      const M = { BTC: [1, 47000, 1, 5, 200], ETH: [0, 1550, 2, 4, 200], SOL: [2, 60, 3, 3, 400] };
      const now = () => Date.now();
      window.fetch = async (url) => {
        url = String(url); fetched.push(url);
        if (netMode === 'down') throw new TypeError('Failed to fetch');
        if (netMode === 'nolist' && url.includes('/orderBookDetails')) return new Promise(() => {});
        const j = (x) => ({ ok: true, status: 200, json: async () => x });
        if (url.includes('/orderBookDetails')) return j({ order_book_details: Object.entries(M).map(([s, [id, px, dec, sd, imf]]) => ({
          symbol: s, market_id: id, market_type: 'perp', status: 'active', price_decimals: dec, size_decimals: sd, min_initial_margin_fraction: imf,
          maker_fee: '0.0000', taker_fee: '0.0000', min_base_amount: '0.001', min_quote_amount: '10', last_trade_price: px, mark_price: String(px), index_price: String(px), daily_price_change: s === 'ETH' ? -1.25 : 2.5, daily_price_high: px * 1.02, daily_price_low: px * 0.98,
          daily_quote_token_volume: 1e6 * (4 - id), open_interest_usd: '5000000' })) });
        if (url.includes('/candles')) {
          const q = new URL(url).searchParams, id = +q.get('market_id'), px = Object.values(M).find((x) => x[0] === id)[1];
          const sec = { '1m': 60, '5m': 300, '15m': 900 }[q.get('resolution')] || 60, n = Math.min(+q.get('count_back'), 120);
          const end = Math.floor(Math.min(now(), +q.get('end_timestamp') || now()) / 1000 / sec) * sec; // like Lighter: the bars up to end_timestamp
          return j({ c: Array.from({ length: n }, (_, i) => { const t = end - (n - 1 - i) * sec, o = px * (1 + Math.sin(i / 9) * 0.004);
            return { t: t * 1000, o, h: o * 1.001, l: o * 0.999, c: o * (1 + (i % 2 ? 0.0006 : -0.0006)), v: 5 + (i % 7) }; }) });
        }
        if (url.includes('/trades?account_index=7')) { // the account's own fills: an ETH long of 0.05, opened 12:00, closed 12:25 at +1.00 with a fee
          const t0 = new Date(2026, 11, 20, 12).getTime(), fill = (timestamp, sell, price, before, quote, fee) => ({ trade_id: timestamp, timestamp, market_id: 0, market_symbol: 'ETH', size: '0.05', price: String(price), usd_amount: String(0.05 * price),
            ask_id: sell ? 9001 : 1, bid_id: sell ? 2 : 9000, ask_account_id: sell ? 7 : 5, bid_account_id: sell ? 5 : 7, is_maker_ask: !sell, taker_position_size_before: String(before), taker_entry_quote_before: String(quote), taker_fee: fee });
          return j({ code: 200, trades: [fill(t0 + 25 * 60e3, true, 1560, 0.05, 77, 1000), fill(t0, false, 1540, 0, 0, 0)] });
        }
        if (url.includes('/account')) return j({ accounts: [{ index: 7, total_asset_value: '69.06', available_balance: '40.10', cross_initial_margin_requirement: '28.96',
          positions: [{ symbol: 'ETH', market_id: 0, sign: 1, position: '0.0712', avg_entry_price: '1540.00', position_value: '110.40', unrealized_pnl: '0.76', liquidation_price: '437.08', initial_margin_fraction: '2.00' },
            { symbol: 'SOL', market_id: 2, sign: -1, position: '3.000', avg_entry_price: '61.000', position_value: '180.00', unrealized_pnl: '-3.00', liquidation_price: '80.0', initial_margin_fraction: '5.00' },
            { symbol: 'BTC', market_id: 1, sign: 1, position: '0', avg_entry_price: '0', position_value: '0', unrealized_pnl: '0', liquidation_price: '0', initial_margin_fraction: '2.00' }] }] });
        // ---- the order-flow collector on the server: history for BTC only ----
        if (url.includes(':10459/api/')) {
          const q = new URL(url).searchParams, t0 = Math.floor(now() / 60000) * 60 - 600;
          if (q.get('m') !== 'BTC') return { ok: false, status: 400, json: async () => ({}) };
          if (url.includes('/api/fp') && !window.heatFailed) { window.heatFailed = 1; return { ok: false, status: 503, json: async () => ({}) }; } // a busy server: the first answer fails, the retry must load it
          const rows = Array.from({ length: 400 }, (_, i) => [t0 + (i % 10) * 60, 46900 + (i % 40) * 5]);
          if (url.includes('/api/heat')) return j({ t: rows.map((r) => r[0]), p: rows.map((r) => r[1]), b: rows.map((_, i) => (i % 40 === 7 ? 90 : 2 + (i % 3))), a: rows.map(() => 0) });
          if (url.includes('/api/fp')) return j({ t: rows.map((r) => r[0]), p: rows.map((r) => r[1]), buy: rows.map(() => 1.5), sell: rows.map(() => 0.5) });
          const mins = Array.from({ length: 10 }, (_, i) => t0 + i * 60), ev = { ts: [(t0 + 120) * 1000], p: [46950], usd: [140850], buy: [true] };
          if (url.includes('/api/oi')) return j({ t: mins, oi: mins.map((_, i) => 180e6 + i * 1e6) });
          return j({ ...ev, size: [3] });
        }
        return { ok: false, status: 404, json: async () => ({}) };
      };
      // ---- Lighter WebSocket ----
      window.WebSocket = class {
        constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 5); window.sock = this; }
        emit(m) { this.onmessage?.({ data: JSON.stringify(m) }); }
        send(s) {
          const m = JSON.parse(s);
          if (m.type !== 'subscribe') return;
          subs.push(m.channel);
          if (m.channel === 'market_stats/1') { setTimeout(() => this.emit({ type: 'update/market_stats', channel: 'market_stats:1',
            market_stats: { symbol: 'BTC', market_id: 1, last_trade_price: '47011.5', daily_price_change: 3.21, current_funding_rate: '0.0012' } }), 300); return; }
          if (m.channel.startsWith('market_stats/')) return;
          if (/^(account_all|user_stats)\//.test(m.channel)) return; // the test pushes these itself
          const [kind, id] = m.channel.split('/'), px = Object.values(M).find((x) => x[0] === +id)[1];
          if (kind === 'order_book') setTimeout(() => {
            const lv = (side) => Array.from({ length: 60 }, (_, i) => ({ price: (px * (1 + (side * (i + 1)) * 0.0002)).toFixed(2), size: String(i === 20 ? 40 : 1 + (i % 5)) }));
            this.emit({ type: 'subscribed/order_book', channel: `order_book:${id}`, order_book: { asks: lv(1), bids: lv(-1) } });
          }, 10);
          if (kind === 'trade') setTimeout(() => {
            const tr = (i, buy, liq) => ({ trade_id: +id * 1e6 + i, type: liq ? 'liquidation' : 'trade', price: String(px * (1 + (i % 5) * 0.0001)), size: liq ? '2' : '0.05',
              usd_amount: String(liq ? 2 * px : 0.05 * px), is_maker_ask: buy, timestamp: now() - 1000 + i });
            this.emit({ type: 'subscribed/trade', channel: `trade:${id}`, trades: Array.from({ length: 30 }, (_, i) => tr(i, i % 3 > 0)), liquidation_trades: [tr(99, false, true)] });
            let i = 100, n = 0; // a liquidation every 10th message
            setInterval(() => this.emit({ type: 'update/trade', channel: `trade:${id}`, trades: [tr(i++, i % 2 > 0), tr(i++, false)], liquidation_trades: ++n % 10 === 0 ? [tr(i++, true, true)] : [] }), 120);
          }, 15);
        }
        close() {}
      };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/app.html`);
    try { await page.waitForFunction(() => document.querySelectorAll('.pane').length === 1 && document.querySelector('.pane .pmsg').hidden, null, { timeout: 8000 }); }
    catch (e) { console.error('boot:', errors, await page.evaluate(() => document.querySelector('.pane .pmsg')?.textContent)); throw e; }
    const P = (i = 0) => page.locator('.pane').nth(i);
    const sent = (fn) => page.evaluate(`tabSent.filter((m) => m.type !== 'tick').filter(${fn})`);

    // ---- layout: toolbar on top, tools left, chart, range bar, account at the bottom, panels and their rail on the right ----
    const box = async (sel) => (await page.locator(sel).boundingBox());
    const [top, rail, grid, range, bottom, side, rrail] = await Promise.all(['#top', '#rail', '#grid', '#range', '#bottom', '#side', '#rrail'].map(box));
    assert(top.y < rail.y && rail.x < grid.x && grid.x + grid.width <= side.x && side.x + side.width <= rrail.x && rrail.x + rrail.width <= 1440, 'columns in order');
    assert(grid.y + grid.height <= range.y && range.y + range.height <= bottom.y && bottom.y + bottom.height <= 900, 'centre stacks without overlap');
    assert(grid.width > 900 && grid.height > 450, `chart is the biggest area ${JSON.stringify(grid)}`);
    for (const sel of ['#top', '#range', '.bh']) assert(await page.$eval(sel, (e) => e.scrollWidth <= e.clientWidth + 1), `${sel} overflows`);
    assert(await page.evaluate(() => ['trade/1', 'market_stats/1'].every((c) => subs.includes(c)) && !subs.includes('market_stats/all')));
    // Candles missed while the live feed was down come back from REST when it resubscribes.
    const n0 = await page.evaluate(() => panes[0].bars().length);
    await page.evaluate(() => { const b = panes[0].bars(); b.splice(b.length - 4, 3);
      sock.emit({ type: 'subscribed/trade', channel: 'trade:1', trades: [{ trade_id: 990001, timestamp: Date.now(), price: '47000', size: '0.001', usd_amount: '47', is_maker_ask: true }] }); });
    await page.waitForFunction((n) => panes[0].bars().length === n && panes[0].bars().every((b, i, a) => !i || b[0] - a[i - 1][0] === 60), n0);
    await page.waitForFunction(() => /markets/.test(document.querySelector('#conn span').textContent)); // live data flowing (repainted every 2 s)
    assert.equal((await page.locator('#symBtn').innerText()).trim(), 'BTC');
    assert.equal(await page.locator('#tfs .on').innerText(), '1m');

    // ---- legend: symbol, OHLC and one row per indicator (volume and the order-flow layers by default) ----
    assert.equal(await P().locator('.lsym').innerText(), 'BTC');
    assert.match(await P().locator('.lo').innerText(), /O\s*[\d,.]+\s*H\s*[\d,.]+\s*L\s*[\d,.]+\s*C\s*[\d,.]+/);
    assert.deepEqual(await P().locator('.lr[data-ind] .ln').allInnerTexts(), ['Vol', 'Profile', 'Imbalance', 'DOM', 'Liquidations', 'Absorption', 'Divergence', 'OI', 'CVD']);
    // The strips fed by the order flow: CVD from the footprint, open interest from the collector's history (M USD).
    await page.waitForFunction(() => /\d/.test([...document.querySelectorAll('.lr[data-ind]')].find((r) => r.querySelector('.ln').textContent === 'CVD').querySelector('.lv').textContent));
    await page.waitForFunction(() => [...panes[0].flow.oi.values()].filter((v) => v >= 180 && v < 190).length === 10 && panes[0].flow.fp.size >= 10);
    // OI and CVD each have a pane of their own under the price, their legend at its top.
    assert.deepEqual(await P().locator('.lg.psub .ln').allInnerTexts(), ['OI', 'CVD']);
    assert.equal(await page.evaluate(() => panes[0].chart.panes().length), 3);
    // The chevron under the price legend folds its rows away (their count stays) and brings them back; the chart keeps that.
    await P().locator('.lt').click();
    assert.equal(await P().locator('.lg:not(.psub) .lr[data-ind]:visible').count(), 0);
    assert.equal(await P().locator('.lt').innerText(), '7');
    assert.equal(await P().locator('.lt').getAttribute('aria-expanded'), 'false');
    assert.equal(await P().locator('.lsym').isVisible(), true);
    await page.waitForFunction(() => saved.local.bxTerminal?.panes[0].lgShut === true);
    const lgShot = async (name) => { if (process.env.BRACKET_SHOTS) { const b = await P().boundingBox(); await page.screenshot({ path: path.join(process.env.BRACKET_SHOTS, name), clip: { x: b.x, y: b.y, width: 520, height: 230 } }); } };
    await lgShot('legend-shut.png');
    await P().locator('.lt').click();
    await P().locator('.lt').hover(); await lgShot('legend-open.png');
    assert.equal(await P().locator('.lr[data-ind]:visible').count(), 9);

    // ---- watchlist: every Lighter market by volume, live numbers, a click changes the chart ----
    await page.waitForFunction(() => document.querySelectorAll('.wl tbody tr').length === 3);
    assert.deepEqual(await page.$$eval('.wl tbody tr', (r) => r.map((x) => x.dataset.s)), ['ETH', 'BTC', 'SOL']);
    await page.waitForFunction(() => document.querySelector('.wl tr[data-s=BTC]').children[2].textContent === '+3.21%'); // from the live stats stream
    assert.match(await page.locator('.det').innerText(), /Funding \/ h\s*\+0\.0012%[\s\S]*Max leverage\s*50x/);
    await page.locator('.wl tr[data-s=ETH] td').first().click();
    await page.waitForFunction(() => fetched.some((u) => u.includes('market_id=0&resolution=1m')) && document.querySelector('.pane .pmsg').hidden);
    assert.equal(await P().locator('.lsym').innerText(), 'ETH');
    // Symbol search: type, Enter.
    await page.locator('#symBtn').click();
    assert.equal(await page.locator('#symList .srow[data-s]').count(), 3);
    // Every market is listed; a column header sorts by it, the same one again the other way round.
    const order = () => page.$$eval('#symList .srow[data-s]', (r) => r.map((x) => x.dataset.s));
    assert.deepEqual(await page.locator('#symList .shead button').allInnerTexts(), ['Symbol', 'Last', '24h', 'Volume', 'Open interest', 'Funding / h']);
    assert.deepEqual(await order(), ['ETH', 'BTC', 'SOL']); // by volume, biggest first
    await page.locator('#symList [data-sort=vol24]').click();
    assert.deepEqual(await order(), ['SOL', 'BTC', 'ETH']);
    await page.locator('#symList [data-sort=symbol]').click();
    assert.deepEqual(await order(), ['BTC', 'ETH', 'SOL']);
    await page.locator('#symList [data-sort=last]').click();
    assert.deepEqual(await order(), ['BTC', 'ETH', 'SOL']); // 47,000 · 1,550 · 60
    if (process.env.BRACKET_SHOTS) await page.screenshot({ path: path.join(process.env.BRACKET_SHOTS, 'symbols.png') });
    await page.locator('#symList [data-sort=vol24]').click();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'symQ'); // typing goes on
    await page.locator('#symQ').fill('bt');
    assert.deepEqual(await page.$$eval('#symList .srow[data-s]', (r) => r.map((x) => x.dataset.s)), ['BTC']);
    await page.locator('#symQ').press('Enter');
    await page.waitForFunction(() => panes[0].st.sym === 'BTC' && document.querySelector('.pane .pmsg').hidden && !document.querySelector('#symDlg').open);
    await page.locator('#symBtn').click(); await page.locator('#symQ').fill('zzz');
    assert.match(await page.locator('#symList').innerText(), /No Lighter market matches/);
    await page.locator('#symDlg [data-close]').click();

    // ---- timeframe and chart type ----
    await page.locator('#tfs [data-res="5"]').click();
    await page.waitForFunction(() => fetched.some((u) => u.includes('market_id=1&resolution=5m')) && document.querySelector('.pane .pmsg').hidden);
    await page.locator('#tfs [data-res="1"]').click();
    await page.waitForFunction(() => panes[0].st.res === '1' && panes[0].bars().length > 100);
    await page.locator('#moreBtn').click();
    await page.locator('[data-countdown]').check();
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.evaluate(() => [59, 60].map((now) => {
      active.countdown(now); return active.main().options().title;
    })), ['00:01', '01:00']);
    await page.waitForFunction(() => active.main().options().title !== '01:00');
    if (process.env.BRACKET_SHOTS) await P().screenshot({ path: path.join(process.env.BRACKET_SHOTS, 'countdown.png') });
    await page.locator('#moreBtn').click();
    await page.locator('[data-countdown]').uncheck();
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => active.main().options().title), '');
    const zoom0 = await page.evaluate(() => panes[0].chart.timeScale().options().barSpacing);
    for (const [type, kind] of [['line', 'Line'], ['heikin', 'Candlestick'], ['bars', 'Bar'], ['footprint', 'Candlestick'], ['candles', 'Candlestick']]) {
      await page.locator('#typeBtn').click(); await page.locator(`.menu [data-v=${type}]`).click();
      assert.equal(await page.evaluate(() => panes[0].main().seriesType()), kind);
      assert(await page.evaluate(() => panes[0].main().data().length > 100), `${type} has data`);
      if (type === 'footprint') await page.waitForFunction(() => panes[0].chart.timeScale().options().barSpacing === 76); // outlined candles, wide enough for the numbers drawn in them
    }
    await page.evaluate((v) => panes[0].chart.timeScale().applyOptions({ barSpacing: v }), zoom0);
    await page.waitForFunction((v) => panes[0].chart.timeScale().options().barSpacing === v, zoom0);

    // ---- indicators: add from the dialog, values in the legend, settings, hide, remove ----
    await page.locator('#indBtn').click();
    assert(await page.locator('#indList .irow').count() >= 14);
    for (const t of ['ema', 'rsi', 'macd', 'bb']) await page.locator(`#indList [data-type=${t}]`).click();
    assert.equal(await page.locator('#indList [data-type=rsi] .ck').count(), 1);
    await page.locator('#indDlg [data-close]').click();
    assert.deepEqual((await P().locator('.lg:not(.psub) .lr[data-ind] .ln').allInnerTexts()).slice(7), ['EMA 20', 'BB 20 2']);
    // open interest, delta, RSI and MACD each get a pane of their own under the price, their legend in it
    assert.deepEqual(await P().locator('.lg.psub .ln').allInnerTexts(), ['OI', 'CVD', 'RSI 14', 'MACD 12 26 9']);
    assert.equal(await page.evaluate(() => panes[0].chart.panes().length), 5);
    await page.waitForFunction(() => ['EMA 20', 'RSI 14', 'MACD 12 26 9', 'BB 20 2'].every((n) => /\d/.test([...document.querySelectorAll('.lr[data-ind]')].find((r) => r.querySelector('.ln').textContent === n).querySelector('.lv').textContent)));
    const tops = await page.$$eval('.pane .lg.psub', (l) => l.map((x) => parseInt(x.style.top)));
    assert(tops.every((t, i) => t > 100 && (!i || t > tops[i - 1])), `the pane legends sit in their panes, top to bottom: ${tops}`);
    const rowOf = (name) => P().locator('.lr[data-ind]', { hasText: name });
    await rowOf('EMA 20').hover(); await rowOf('EMA 20').locator('[data-a=set]').click();
    // Settings dialog: Inputs and Style, applied at once, kept by Ok.
    const ema = () => page.evaluate(() => panes[0].st.inds.find((x) => x.type === 'ema'));
    await page.locator('.iset [data-k=len]').fill('50');
    await page.waitForFunction(() => panes[0].st.inds.find((x) => x.type === 'ema').p.len === 50);
    await page.locator('.iset [data-tab=Style]').click();
    await page.locator('.iset [data-pl=line] [data-f=color]').click(); await page.locator('.cpick input[type=color]').fill('#00ff00'); await page.locator('.iset h2').click(); // the swatch opens the palette, a click away closes it
    await page.locator('.iset [data-pl=line] [data-f=width]').selectOption('3');
    await page.locator('.iset [data-pl=line] [data-f=style]').selectOption('2');
    assert.deepEqual((await ema()).s, { line: { color: '#00ff00', width: 3, style: 2 } });
    if (process.env.BRACKET_SHOTS) await page.screenshot({ path: path.join(process.env.BRACKET_SHOTS, 'ind-settings.png') });
    await page.locator('.iset [data-x=ok]').click();
    await page.waitForFunction(() => !document.querySelector('.iset'));
    assert.equal(await rowOf('EMA 50').locator('.lv b').evaluate((e) => e.style.color), 'rgb(0, 255, 0)');
    // Cancel (Esc) puts back what was there; Defaults returns the indicator to how it is added.
    await rowOf('EMA 50').hover(); await rowOf('EMA 50').locator('[data-a=set]').click();
    await page.locator('.iset [data-k=len]').fill('99');
    await page.waitForFunction(() => panes[0].st.inds.find((x) => x.type === 'ema').p.len === 99);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.iset') && panes[0].st.inds.find((x) => x.type === 'ema').p.len === 50);
    assert.equal((await ema()).s.line.width, 3);
    // Volume has no inputs, only its two colours.
    await rowOf('Vol').hover(); await rowOf('Vol').locator('[data-a=set]').click();
    assert.deepEqual(await page.locator('.iset [data-tab]').allInnerTexts(), ['Style', 'Visibility']);
    await page.locator('.iset [data-pl=up] [data-f=color]').click(); await page.locator('.cpick input[type=color]').fill('#00aa00'); await page.locator('.iset h2').click();
    assert.equal(await page.evaluate(() => panes[0].st.inds.find((x) => x.type === 'vol').s.up.color), '#00aa00');
    await page.locator('.iset [data-x=defaults]').click();
    assert.equal(await page.evaluate(() => panes[0].st.inds.find((x) => x.type === 'vol').s), undefined);
    assert.equal(await page.locator('.iset [data-pl=up] [data-f=color]').getAttribute('data-v'), '#14532d');
    await page.locator('.iset [data-x=ok]').click();
    await page.waitForFunction(() => !document.querySelector('.iset'));
    assert.equal(await rowOf('EMA 50').count(), 1);
    await rowOf('MACD').hover(); await rowOf('MACD').locator('[data-a=hide]').click();
    assert.equal(await rowOf('MACD').getAttribute('class'), 'lr off'); // a hidden one keeps its pane and legend, as TradingView: the eye brings it back
    assert.equal(await page.evaluate(() => panes[0].chart.panes().length), 5);
    for (const n of ['RSI 14', 'MACD', 'BB 20 2', 'EMA 50']) { await rowOf(n).hover(); await rowOf(n).locator('[data-a=rm]').click(); }
    assert.equal(await P().locator('.lr[data-ind]').count(), 9);
    assert.equal(await page.evaluate(() => panes[0].chart.panes().length), 3); // the removed ones took their panes along
    await page.waitForFunction(() => saved.local.bxTerminal?.panes[0].inds.length === 9);

    // ---- TradingView's favourites: timeframes, indicators, drawing tools ----
    await page.locator('#tfMore').click();
    await page.locator('.menu [data-star="30"]').click(); // 30m out of the bar
    assert.deepEqual(await page.locator('#tfs [data-res]').allInnerTexts(), ['1m', '5m', '15m', '1h', '4h', '12h', 'D']);
    await page.locator('.menu [data-star="30"]').click(); await page.keyboard.press('Escape');
    assert.equal(await page.locator('#tfs [data-res]').count(), 8);
    await page.locator('#indBtn').click(); await page.locator('#indList [data-fav=rsi]').click();
    assert.equal(await page.locator('#indList .igroup').first().innerText(), 'Favorites');
    await page.locator('#indDlg [data-close]').click();
    await page.locator('#indFav').click(); await page.locator('.menu [data-type=rsi]').click();
    await page.waitForFunction(() => panes[0].st.inds.some((x) => x.type === 'rsi'));
    await P().locator('.lr[data-ind]', { hasText: 'RSI' }).hover(); await P().locator('.lr[data-ind]', { hasText: 'RSI' }).locator('[data-a=rm]').click();
    await page.locator('#rail .tg', { has: page.locator('[data-tool=trend]') }).hover();
    await page.locator('#rail [data-fly=lines]').click();
    await page.locator('.menu [data-star=hray]').click(); // starring shows the favourites bar
    await page.locator('.favtools [data-tool=hray]').click();
    assert.equal(await page.evaluate(() => DR.S.tool), 'hray');
    assert.equal(await page.locator('#rail [data-fly=lines]').getAttribute('title'), 'More horizontal ray tools'); // the group shows the tool used last
    await page.locator('#rail [data-fly=lines]').click(); await page.locator('.menu [data-k=trend]').click(); // back to the trend line for the drawing tests below
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    // ---- TradingView's keys: a number opens the interval box, a letter the symbol search, ? the list ----
    const lwb = await P().locator('.lw').boundingBox(); await page.mouse.click(lwb.x + 200, lwb.y + 100);
    await page.keyboard.press('4'); await page.keyboard.type('h'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => panes[0].st.res === '240');
    await page.keyboard.press('1'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => panes[0].st.res === '1' && panes[0].bars().length > 100);
    await page.keyboard.press('x'); // not one of the trading keys
    assert.equal(await page.locator('#symQ').inputValue(), 'X'); await page.keyboard.press('Escape');
    await page.keyboard.press('Shift+?'); assert.equal(await page.locator('dialog.keys h3').count(), 3); await page.keyboard.press('Escape');

    // ---- account at the bottom: wallet → equity, order size; positions listed and drawn on their chart ----
    await page.locator('.tab[data-t=account]').click();
    // No address typed: the wallet logged in on the Lighter tab is used.
    assert.equal(await page.locator('[data-k=equity]').innerText(), 'no wallet');
    await page.evaluate(() => tabPort.fn({ ...tabState, wallet: '0x' + 'b'.repeat(40) }));
    await page.waitForFunction(() => document.querySelector('[data-k=equity]').textContent.includes('69.06'));
    assert.equal(await page.locator('#bbody .addr').inputValue(), '0x' + 'b'.repeat(40));
    await page.locator('#bbody .addr').fill('0x' + 'a'.repeat(40)); await page.locator('#bbody .addr').press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-k=equity]').textContent.includes('69.06'));
    assert.equal(await page.locator('[data-k=maxLev]').innerText(), '50x');
    assert.match(await page.locator('[data-k=size]').innerText(), /^\d+\.\d{5} BTC$/);
    assert.match(await page.locator('#bsum').innerText(), /Equity 69\.06 · uPnL −2\.24 USDT/);
    await page.locator('.tab[data-t=positions]').click();
    assert.deepEqual(await page.$$eval('#bbody tbody tr', (r) => r.map((x) => x.dataset.sym)), ['ETH', 'SOL']);
    assert.equal(await page.locator('#posN').innerText(), '2');
    // The account live: a mark price moves PnL and equity at once, a push closes a position, and a toast says why.
    const live = await page.evaluate(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms)), eq = () => document.querySelector('#bsum').textContent, out = {};
      const rows = () => [...document.querySelectorAll('#bbody tbody tr')].map((r) => r.dataset.sym);
      out.subs = ['account_all/7', 'user_stats/7'].every((c) => subs.includes(c));
      // the 3 s read must not run in between: it holds the mock's fixed account
      while (accBusy) await wait(5);
      clearTimeout(accT); accBusy = true;
      sock.emit({ type: 'update/market_stats', channel: 'market_stats:0', market_stats: { symbol: 'ETH', market_id: 0, mark_price: '1640' } });
      await wait(40); out.marked = eq(); out.upnl = account.positions.find((p) => p.sym === 'ETH').upnl;
      sock.emit({ type: 'update/user_stats', channel: 'user_stats:7', stats: { portfolio_value: '80.5', available_balance: '50' } });
      sock.emit({ type: 'update/account_all', channel: 'account_all:7', positions: {}, trades: {} });
      await wait(40); out.money = eq(); out.kept = rows();
      const was = [window.webkit, tab.state.acct]; account.at = new Date(2026, 11, 20, 12, 20).getTime(); tab.state.acct = 7;
      window.webkit = { messageHandlers: { trade: { postMessage: async () => ({ ok: true, exits: { '0:9001': 'SL' } }) } } };
      sock.emit({ type: 'update/account_all', channel: 'account_all:7', positions: { 0: { symbol: 'ETH', market_id: 0, sign: 1, position: '0', avg_entry_price: '0', position_value: '0', unrealized_pnl: '0' } } });
      await wait(150); out.after = rows();
      const t = [...document.querySelectorAll('#toasts div')].at(-1), b = t.getBoundingClientRect();
      out.toast = [t.textContent, t.className, innerWidth - b.right, innerHeight - b.bottom];
      [window.webkit, tab.state.acct] = was;
      return out;
    });
    if (process.env.BRACKET_SHOTS) await page.screenshot({ path: path.join(process.env.BRACKET_SHOTS, 'toast.png') });
    await page.evaluate(() => { accBusy = false; return pollAccount(); });
    assert.deepEqual([live.subs, live.kept, live.after], [true, ['SOL', 'ETH'].sort(), ['SOL']]);
    assert(Math.abs(live.upnl - 7.12) < 1e-9, live.upnl); assert.match(live.marked, /Equity 75\.42 · uPnL \+4\.12/); assert.match(live.money, /Equity 80\.50/);
    assert.deepEqual(live.toast, ['ETH LONG: stop loss hit at 1,560.00 · +0.92 USDT', 'up', 16, 16]);
    // closed trades: worked out of the account's fills, with what each one made after fees
    await page.locator('.tab[data-t=history]').click();
    // Statistics first: figures, one chart per question, tables; the panel can lie over the charts.
    await page.waitForFunction(() => document.querySelectorAll('#bbody [data-plot] svg').length === 6);
    assert.match(await page.locator('.kpis').innerText(), /\+0\.92[\s\S]*100 %[\s\S]*∞/);
    await page.locator('#bMax').click();
    assert((await box('#bottom')).height > 500);
    await page.locator('[data-plot=equity] .hit').first().hover();
    assert.match(await page.locator('.stip').innerText(), /\+0\.92 USDC[\s\S]*ETH LONG/);
    await page.locator('.hside').selectOption('SHORT');
    assert.match(await page.locator('.hout').innerText(), /No closed trades match/);
    await page.locator('.hside').selectOption('');
    await page.locator('#bMax').click();
    await page.locator('[data-view=trades]').click();
    assert.deepEqual(await page.$$eval('#bbody thead th', (h) => h.map((x) => x.textContent)), ['Symbol', 'Side', 'Size', 'Entry', 'Exit', 'PnL', 'Fees', 'Closed', 'Held', 'Reason']);
    const row = await page.$$eval('#bbody tbody td', (c) => c.map((x) => x.textContent));
    assert.deepEqual([...row.slice(0, 7), row[8]], ['ETH', 'LONG', '0.0500', '1,540.00', '1,560.00', '+0.92', '0.08', '25m']); // 1.00 less 0.1 % of 78 USD in fees
    assert.equal(row[9], '–'); // no key here: the reason isn't known
    // With the app's key the closing order says why; a failed read is shown instead of an endless Loading…
    const poll = (reply) => page.evaluate(async (r) => {
      const was = [window.webkit, tab.state.acct]; window.webkit = { messageHandlers: { trade: { postMessage: async () => r } } }; tab.state.acct = 7;
      while (doneBusy) await new Promise((x) => setTimeout(x, 20));
      doneAt = 0; await pollDone();
      const out = [document.querySelector('#bbody tbody tr').lastChild.textContent, document.querySelector('#bsum').textContent];
      [window.webkit, tab.state.acct] = was; return out;
    }, reply);
    // a close by the app's own fast stop is an SL too
    assert.equal(await page.evaluate(() => { const l = fills.list, at = l[0].timestamp, r = () => closedOf(l, 7)[0].reason; fast = [{ sym: 'ETH', at: at - 20e3 }]; const no = r(); fast = [{ sym: 'ETH', at: at - 500 }]; const yes = r(); fast = []; return `${no} ${yes}`; }), 'undefined SL');
    assert.equal((await poll({ ok: true, exits: { '0:9001': 'SL' } }))[0], 'SL');
    const failed = await poll({ ok: false, msg: 'x' });
    assert.equal(failed[0], 'SL'); assert.match(failed[1], /Exit reasons unavailable/);
    await page.locator('.tab[data-t=positions]').click();
    await page.locator('.tab[data-t=positions]').click(); // the open tab again folds the panel away
    assert((await box('#bottom')).height < 50);
    await page.locator('#bToggle').click();
    assert((await box('#bottom')).height > 150);

    // ---- orders through the Lighter tab: lines on the BTC chart, the Trade panel shows the tab's sizing ----
    await page.waitForFunction(() => panes[0].trading);
    // Break-even line: 5R from the planned ENTRY 46,950 / SL 46,800 while setting up; the open trade's trigger once there is one.
    assert.equal(await page.evaluate(() => panes[0].be), 46950 + 5 * 150);
    await page.evaluate(() => tabPort.fn({ ...tabState, position: { id: 'x', sym: 'BTC', side: 'LONG', entry: 46950, sl: 46700, beTrigger: 47500, beAt: 5, beHit: false } }));
    await page.waitForFunction(() => panes[0].be === 47500);
    assert.equal(await page.evaluate(() => panes[0].stop), 46700); // the stop Lighter holds, not the planned one
    await page.evaluate(() => tabPort.fn({ ...tabState }));
    await page.waitForFunction(() => panes[0].be === 47700);
    // A rule that says no (a cooldown) leaves the plan on the chart and in the panel: only the Open buttons go off.
    await page.evaluate(() => tabPort.fn({ ...tabState, block: 'Cooldown 9:59' }));
    await page.waitForFunction(() => /Cooldown 9:59/.test(document.querySelector('[data-k=tabMsg]').innerText));
    assert.deepEqual(await page.evaluate(() => [panes[0].be, document.querySelector('[data-k=ordBody]').hidden, document.querySelector('#side .long').classList.contains('off')]), [47700, false, true]);
    await page.evaluate(() => tabPort.fn({ ...tabState }));
    await page.waitForFunction(() => !document.querySelector('#side .long').classList.contains('off'));
    // The left rail's switch takes the order lines off the chart and puts them back; the choice is kept.
    await page.locator('#rail [data-lines]').click();
    await page.waitForFunction(() => panes[0].be === null && saved.local.bxTerminal.panes[0].hideLines === true && !document.querySelector('#rail [data-lines]').classList.contains('on'));
    await page.locator('#rail [data-lines]').click();
    await page.waitForFunction(() => panes[0].be === 47700 && !saved.local.bxTerminal.panes[0].hideLines && document.querySelector('#rail [data-lines]').classList.contains('on'));
    assert.equal((await page.locator('[data-k=oQty]').innerText()).replace(/\s+/g, ' '), '0.00460 BTC');
    assert.match(await page.locator('[data-k=oRisk]').innerText(), /−1\.38 USDT · 2\.00 %/);
    assert.equal(await page.locator('.open .long').isVisible(), true);
    assert.equal(await page.locator('.open .short').isVisible(), false); // lines are set for a long
    await page.locator('.open .long').click();
    assert((await sent('(m) => m.type === "open" && m.side === "LONG"')).length === 1);
    await page.evaluate(() => tabPort.fn({ rr: 'event', kind: 'open', ok: true, msg: 'Long sent to Lighter' }));
    assert.equal(await page.locator('[data-k=oMsg]').innerText(), 'Long sent to Lighter');
    await page.locator('.seg [data-m=market]').click();
    assert((await sent('(m) => m.type === "mode" && m.mode === "market"')).length === 1);
    await page.locator('.ord .risk').fill('0.5');
    await page.waitForFunction(() => saved.sync.risk === 0.5);
    // Risk in 0.01 % steps; above what the tab can open it is capped there (3.047 % → 3.04); Max fills it in.
    await page.locator('.ord .risk').fill('1.37');
    await page.waitForFunction(() => saved.sync.risk === 1.37);
    await page.locator('.ord .risk').fill('13.2');
    await page.waitForFunction(() => saved.sync.risk === 3.04);
    assert.equal(await page.locator('.ord .risk').inputValue(), '3.04');
    await page.locator('.ord .risk').fill('0.5');
    await page.waitForFunction(() => saved.sync.risk === 0.5);
    await page.locator('.ord .rmax').click();
    await page.waitForFunction(() => saved.sync.risk === 3.04 && saved.sync.riskHold === true);
    // Held: a moved line's new maximum shows at once; a second press keeps that number, a typed risk releases it too.
    await page.evaluate(() => tabPort.fn({ ...tabState, hud: { ...tabState.hud, maxRisk: 4.519 } }));
    await page.waitForFunction(() => document.querySelector('.ord .risk').value === '4.51' && document.querySelector('.ord .rmax').getAttribute('aria-pressed') === 'true');
    await page.locator('.ord .rmax').click();
    await page.waitForFunction(() => saved.sync.risk === 4.51 && saved.sync.riskHold === false);
    await page.evaluate(() => tabPort.fn({ ...tabState }));
    await page.locator('.ord .rmax').click();
    await page.waitForFunction(() => saved.sync.riskHold === true);
    if (process.env.BRACKET_SHOTS) await page.locator('#side .ord').screenshot({ path: path.join(process.env.BRACKET_SHOTS, 'risk-max.png') });
    await page.locator('.ord .risk').fill('0.5');
    await page.waitForFunction(() => saved.sync.risk === 0.5 && saved.sync.riskHold === false);
    // Simulated capital (app only): shown where the engine reports the account, typing turns it on, Sim off again.
    assert.equal(await page.locator('.ord .cap').isVisible(), false);
    const appState = `{ ...tabState, lever: { cur: 20, max: 50, mode: 'cross', busy: false }, avail: 40.1 }`;
    await page.evaluate(`tabPort.fn(${appState})`);
    assert.equal(await page.locator('.ord .cap').inputValue(), '40.1');
    await page.locator('.ord .cap').fill('5000');
    await page.waitForFunction(() => saved.sync.simOn === true && saved.sync.simCap === 5000 && document.querySelector('.ord .rsim').getAttribute('aria-pressed') === 'true');
    await page.locator('.ord .rsim').click();
    await page.waitForFunction(() => saved.sync.simOn === false && document.querySelector('.ord .cap').value === '40.1');
    await page.evaluate(() => tabPort.fn({ ...tabState, lever: null }));
    assert.match(await page.locator('#conn').innerText(), /orders on BTC/);
    // Drag the SL line on the chart: the tab gets the new price; the chart doesn't pan meanwhile.
    const lw = await P().locator('.lw').boundingBox();
    const ySl = await page.evaluate(() => panes[0].main().priceToCoordinate(46800));
    const range0 = () => page.evaluate(() => JSON.stringify(panes[0].chart.timeScale().getVisibleLogicalRange()));
    // Same view = same width and at most one candle further (a minute can turn over between the two readings).
    const sameView = (x, y, why) => { const a = JSON.parse(x), b = JSON.parse(y); assert(Math.abs((a.to - a.from) - (b.to - b.from)) < 0.01 && Math.abs(a.from - b.from) < 1.01, `${why}: ${x} vs ${y}`); };
    const panBefore = await range0();
    await page.mouse.move(lw.x + 400, lw.y + ySl); await page.mouse.down(); await page.mouse.move(lw.x + 500, lw.y + ySl - 40, { steps: 6 }); await page.mouse.up();
    const mv = await sent('(m) => m.type === "move"');
    assert(mv.length && mv.every((m) => m.k === 'sl') && mv.at(-1).price > 46800, JSON.stringify(mv.slice(-2)));
    sameView(await range0(), panBefore, 'no pan while a line is dragged');
    // Keys at the cursor: S = SL there, L = Limit + ENTRY there, M = Market; not while typing in a field.
    await page.mouse.move(lw.x + 400, lw.y + 220);
    const pAt = await page.evaluate(() => panes[0].main().coordinateToPrice(220));
    await page.evaluate(() => { tabSent.length = 0; document.activeElement?.blur(); });
    for (const k of ['s', 'l', 'm']) await page.keyboard.press(k);
    const hk = await sent('() => true');
    assert.equal(hk[0].type + ':' + hk[0].k, 'move:sl'); assert(Math.abs(hk[0].price - pAt) < 2, JSON.stringify(hk));
    assert.deepEqual(hk.slice(1).map((m) => m.type + ':' + (m.mode || m.k)), ['mode:limit', 'move:entry', 'mode:market']);
    await page.locator('.ord .risk').focus(); await page.keyboard.press('s');
    assert.equal((await sent('(m) => m.type === "move"')).length, 2, 'no key while typing');
    await page.locator('.ord .risk').blur();

    // ---- pan: dragging the chart moves the time scale and loads older candles at the left edge ----
    const t0 = () => page.evaluate(() => panes[0].chart.timeScale().getVisibleRange().from); // in time: candles loaded in front shift the logical range
    const r0 = await t0();
    await page.mouse.move(lw.x + 300, lw.y + 150); await page.mouse.down(); await page.mouse.move(lw.x + 650, lw.y + 150, { steps: 8 }); await page.mouse.up();
    assert(await t0() < r0 - 20 * 60, 'chart pans');
    await page.waitForFunction(() => panes[0].bars().length > 120);
    await page.locator('#autoBtn').click();
    // The chart scrolls back to the last candle in an animation: wait until it stands still.
    await page.evaluate(() => new Promise((done) => { const ts = panes[0].chart.timeScale(); let last = '', n = 0; const id = setInterval(() => { const k = JSON.stringify(ts.getVisibleLogicalRange()); n = k === last ? n + 1 : 0; last = k; if (n > 8) { clearInterval(id); done(); } }, 30); }));

    // ---- drawings: trend line by two clicks, select, recolour, delete, undo; horizontal line; saved per symbol ----
    const nDraw = () => page.evaluate(() => DR.list('BTC').length);
    await page.locator('#rail [data-tool=trend]').click();
    await P().locator('.dr.active').waitFor(); // the layer takes the mouse from the next frame on
    await page.mouse.click(lw.x + 300, lw.y + 250); await page.mouse.move(lw.x + 420, lw.y + 200, { steps: 3 }); await page.mouse.click(lw.x + 500, lw.y + 180);
    assert.equal(await nDraw(), 1);
    assert.equal(await page.evaluate(() => DR.S.tool), 'cursor'); // back to the cross after one drawing
    await page.waitForFunction(() => saved.local.bxDrawings?.BTC?.length === 1 && saved.local.bxDrawings.BTC[0].a.price > 0);
    await P().locator('.dbar').waitFor(); // the new drawing is selected: its bar is up with the next frame
    await P().locator('.dbar [data-c="#f23645"]').click();
    assert.equal(await page.evaluate(() => DR.list('BTC')[0].color), '#f23645');
    await page.keyboard.press('Delete');
    assert.equal(await nDraw(), 0);
    await page.locator('#undoBtn').click();
    assert.equal(await nDraw(), 1);
    await page.locator('#redoBtn').click(); assert.equal(await nDraw(), 0);
    await page.locator('#undoBtn').click();
    // Move the line by its body: it stays selected and its points shift; the chart doesn't pan.
    await P().locator('.dr [data-i]').first().waitFor({ state: 'attached' }); // redrawn with the next frame
    const a0 = await page.evaluate(() => DR.list('BTC')[0].a.price), before = await range0();
    await page.mouse.move(lw.x + 400, lw.y + 215); await page.mouse.down(); await page.mouse.move(lw.x + 400, lw.y + 265, { steps: 4 }); await page.mouse.up();
    assert(await page.evaluate((p) => DR.list('BTC')[0].a.price < p, a0), 'drawing moved down');
    sameView(await range0(), before, 'no pan while a drawing is moved');
    await page.keyboard.press('Alt+h'); // horizontal line: one click
    await page.mouse.click(lw.x + 200, lw.y + 120);
    assert.deepEqual(await page.evaluate(() => DR.list('BTC').map((d) => d.type)), ['trend', 'hline']);
    // A long position drawn on the chart hands ENTRY / SL / TP to the order.
    await page.locator('#rail [data-tool=long]').click();
    await page.mouse.click(lw.x + 600, lw.y + 240);
    const pos = await page.evaluate(() => DR.list('BTC')[2]);
    assert(pos.type === 'long' && pos.b.price < pos.a.price && pos.rr === 2, JSON.stringify(pos));
    await page.evaluate(() => { tabSent.length = 0; });
    await P().locator('.dbar [data-a=order]').click();
    assert.deepEqual((await sent('() => true')).map((m) => m.type + ':' + (m.mode || m.k)), ['mode:limit', 'move:entry', 'move:sl']);
    // Measure: two clicks, then any click clears it. Hide all drawings empties the layer.
    await page.locator('#rail [data-tool=measure]').click();
    await page.mouse.click(lw.x + 250, lw.y + 300); await page.mouse.move(lw.x + 350, lw.y + 220, { steps: 3 }); await page.mouse.click(lw.x + 380, lw.y + 200);
    await page.waitForFunction(() => /bars/.test(document.querySelector('.pane .dr').textContent));
    await page.locator('#rail [data-tg=hidden]').click();
    await page.waitForFunction(() => document.querySelectorAll('.pane .dr [data-i]').length === 0);
    await page.locator('#rail [data-tg=hidden]').click();
    await page.waitForFunction(() => document.querySelectorAll('.pane .dr [data-i]').length === 3);

    // ---- order flow: history from the collector + live layers on the canvases ----
    assert(await page.evaluate(() => ['fp', 'liq'].every((k) => fetched.some((u) => u.includes(`:10459/api/${k}?m=BTC`)))));
    // A busy collector (503, a timeout) is asked again: the history still comes. 4xx is final, a dropped chart stops asking.
    const retry = await page.evaluate(async () => {
      const u = 'https://flow.test:10459/api/fp?m=BTC&from=1&tf=60', n = () => fetched.filter((x) => x === u).length;
      window.heatFailed = 0; const got = await LX.json(u, () => true, 50), a = n();
      const bad = await LX.json(u.replace('m=BTC', 'm=NOPE'), () => true, 50);
      window.heatFailed = 0; const gone = await LX.json(u, () => false, 50);
      return { rows: got?.t?.length, a, bad, gone, b: n() };
    });
    assert(retry.rows > 0 && retry.a === 2 && retry.bad === null && retry.gone === null && retry.b === 3, JSON.stringify(retry));
    await page.waitForTimeout(2500);
    const ink = await P().locator('.cv > canvas').evaluateAll((cs) => cs.map((c) => {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; }));
    assert(ink[0] > 1000 && ink[1] > 100, `layers drawn ${ink}`);
    if (process.env.BRACKET_SHOTS) await page.screenshot({ path: path.join(process.env.BRACKET_SHOTS, 'terminal.png') });
    const shot = await page.evaluate(async () => { const c = await panes[0].shot(); return [c.width, c.height]; });
    assert(shot[0] > 800 && shot[1] > 400);

    // ---- right rail: order book and time & sales follow the active chart ----
    await page.locator('#rrail [data-p=watch]').click(); await page.locator('#rrail [data-p=book]').click(); await page.locator('#rrail [data-p=tape]').click();
    assert.deepEqual(await page.$$eval('#side .panel', (p) => p.map((x) => x.dataset.p)), ['trade', 'book', 'tape']);
    await page.waitForFunction(() => document.querySelectorAll('.book .r.a').length === 14 && document.querySelectorAll('.book .r.b').length === 14);
    await page.waitForFunction(() => document.querySelectorAll('.tape tbody tr').length > 10);
    assert(await page.locator('.tape tr.liq').count() >= 1);
    await page.locator('#side .min').fill('50000');
    await page.waitForFunction(() => [...document.querySelectorAll('.tape tbody tr')].every((r) => r.classList.contains('liq')));
    await page.locator('#side .min').fill('');
    await page.locator('#rrail [data-p=book]').click(); await page.locator('#rrail [data-p=tape]').click(); await page.locator('#rrail [data-p=watch]').click();
    await page.waitForFunction(() => saved.local.bxTerminal.side.open.join() === 'trade,watch');
    // Every panel closed: the panel bar stays at the right edge and the charts take the room up to it.
    await page.locator('#rrail [data-p=trade]').click(); await page.locator('#rrail [data-p=watch]').click();
    await page.waitForFunction(() => document.querySelector('#side').hidden);
    const [rr0, ce0] = [await box('#rrail'), await box('#center')];
    assert.equal(rr0.x + rr0.width, 1440 - 4);
    assert.equal(ce0.x + ce0.width, rr0.x - 4);
    await page.waitForFunction((w) => Math.abs(document.querySelector('.pane .lw table').getBoundingClientRect().right - w) < 4, ce0.x + ce0.width); // the chart grew with it
    if (process.env.BRACKET_SHOTS) await page.screenshot({ path: path.join(process.env.BRACKET_SHOTS, 'terminal-wide.png') });
    await page.locator('#rrail [data-p=trade]').click(); await page.locator('#rrail [data-p=watch]').click();
    await page.waitForFunction(() => saved.local.bxTerminal.side.open.join() === 'trade,watch');

    // ---- layouts: four charts (same symbol, rising timeframes), a splitter resizes them, each has its own symbol ----
    await page.locator('#layBtn').click(); await page.locator('.menu [data-l="4"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.pane').length === 4 && [...document.querySelectorAll('.pane .pmsg')].every((m) => m.hidden));
    assert.deepEqual(await page.evaluate(() => panes.map((p) => p.st.res)), ['1', '5', '15', '30']);
    const bs = await page.$$eval('.pane', (ps) => ps.map((p) => p.getBoundingClientRect().toJSON()));
    const g2 = await box('#grid');
    for (const b of bs) assert(b.left >= g2.x - 0.5 && b.right <= g2.x + g2.width + 0.5 && b.top >= g2.y - 0.5 && b.bottom <= g2.y + g2.height + 0.5, 'pane inside the grid');
    assert(bs[0].right <= bs[1].left && bs[0].bottom <= bs[2].top, 'panes do not overlap');
    const sv = await box('.split.v');
    await page.mouse.move(sv.x + 2, sv.y + 100); await page.mouse.down(); await page.mouse.move(sv.x - 150, sv.y + 100, { steps: 4 }); await page.mouse.up();
    assert((await P(0).boundingBox()).width < bs[0].width - 100);
    // The second chart becomes ETH: the Lighter tab is sent there by itself, and the order lines move to that chart.
    await page.evaluate(() => { tabSent.length = 0; });
    await P(1).locator('.lw').click({ position: { x: 60, y: 200 } });
    assert.equal(await page.locator('.pane.act').evaluate((e) => e.dataset.id), await page.evaluate(() => panes[1].st.id));
    await page.evaluate(() => panes[1].main().priceScale().applyOptions({ autoScale: false })); // a price scale set by hand…
    await P(1).locator('.lsym').click(); await page.locator('#symQ').fill('eth'); await page.locator('#symQ').press('Enter');
    assert.equal(await page.evaluate(() => panes[1].main().priceScale().options().autoScale), true); // …fits the new market's prices by itself
    await page.waitForFunction(() => panes[1].st.sym === 'ETH' && document.querySelectorAll('.pane')[1].querySelector('.pmsg').hidden);
    await page.waitForFunction(() => panes[1].trading && !panes[0].trading);
    assert.deepEqual(await sent('(m) => m.type === "symbol"'), [{ type: 'symbol', base: 'ETH' }]); // asked once, no click needed
    assert.equal(await page.evaluate(() => { const y = panes[1].main().priceToCoordinate(1540); return y > 0 && y < panes[1].el.clientHeight; }), true); // the stop loss is on that chart
    assert.equal(await page.locator('[data-k=tabMsg]').isHidden(), true);
    assert.equal(await page.evaluate(() => DR.list('ETH').length), 0); // drawings belong to their symbol
    // The Mac / phone app has a plan per market on screen (others): every chart shows its own lines, and moves only its own.
    await page.evaluate(() => { tabSent.length = 0; tabPort.fn({ ...tabState, others: [{ symbol: 'BTC', lines: tabLines.BTC, calc: {}, position: null, texts: { sl: 'SL BTC' } }] }); });
    await page.waitForFunction(() => panes.every((p) => p.trading));
    assert.deepEqual(await page.evaluate(() => panes.slice(0, 2).map((p) => p.be)), [46950 + 5 * 150, 1545 + 5 * 5]);
    {
      const b = await P(0).locator('.lw').boundingBox(), y = await page.evaluate(() => panes[0].main().priceToCoordinate(46800));
      await page.mouse.move(b.x + 150, b.y + y); await page.mouse.down(); await page.mouse.move(b.x + 150, b.y + y + 12, { steps: 3 }); await page.mouse.up();
      const mv = await sent('(m) => m.type === "move"');
      assert(mv.length > 0 && mv.every((m) => m.sym === 'BTC' && m.k === 'sl' && m.price < 46800), JSON.stringify(mv));
      await page.waitForFunction(() => active === panes[0] && tab.state.symbol === 'BTC'); // orders follow the chart that was touched
    }
    // The switch hides the lines of the active chart only.
    await page.evaluate(() => tabPort.fn({ ...tabState, others: [{ symbol: 'ETH', lines: tabLines.ETH, calc: {}, position: null }] }));
    await page.locator('#rail [data-lines]').click();
    await page.waitForFunction(() => panes[0].be === null && panes[1].be === 1570);
    if (process.env.BRACKET_SHOTS) await page.screenshot({ path: path.join(process.env.BRACKET_SHOTS, 'lines-each.png') });
    await page.locator('#rail [data-lines]').click();
    await page.waitForFunction(() => panes[0].be === 47700);
    await page.evaluate(() => setActive(panes[1]));
    await page.waitForFunction(() => tab.state.symbol === 'ETH');
    // A market picked in the Lighter tab itself is left alone: the Trade panel offers the way back.
    await page.evaluate(() => { tabSent.length = 0; tabPort.fn({ ...tabState, symbol: 'SOL', lines: tabLines.SOL }); });
    await page.waitForFunction(() => /Your Lighter tab is on SOL/.test(document.querySelector('[data-k=tabMsg]').innerText));
    await page.waitForTimeout(600);
    assert.deepEqual(await sent('(m) => m.type === "symbol"'), []);
    await page.locator('[data-k=tabMsg] [data-switch=ETH]').click();
    await page.waitForFunction(() => panes[1].trading);
    // Date range: 1D loads 5-minute candles for the active chart only.
    await page.locator('#ranges [data-r="1D"]').click();
    await page.waitForFunction(() => panes[1].st.res === '5' && fetched.some((u) => u.includes('market_id=0&resolution=5m')));
    assert.equal(await page.evaluate(() => panes[0].st.res), '1');
    await page.locator('#layBtn').click(); await page.locator('.menu [data-l="2h"]').click();
    assert.equal(await page.locator('.pane').count(), 2);
    await page.waitForFunction(() => saved.local.bxTerminal.layout === '2h' && saved.local.bxTerminal.panes.length === 2);
    if (process.env.BRACKET_SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: path.join(process.env.BRACKET_SHOTS, 'terminal-2.png') }); } // the charts take their new size with the next frames

    // ---- reset keeps the wallet; a narrow window keeps every bar inside ----
    await page.locator('#moreBtn').click(); await page.locator('.menu [data-a=reset]').click();
    await page.waitForFunction(() => document.querySelectorAll('.pane').length === 1 && saved.local.bxTerminal.layout === '1' && saved.local.bxTerminal.addr.length === 42);
    await page.waitForFunction(() => document.querySelectorAll('.wl tbody tr').length > 0); // the watchlist is filled again at once
    await page.setViewportSize({ width: 900, height: 700 });
    await page.waitForTimeout(300);
    for (const sel of ['#top', '#range', '.bh']) assert(await page.$eval(sel, (e) => e.scrollWidth <= e.clientWidth + 1), `${sel} overflows when narrow`);
    assert((await box('#grid')).width > 350);
    if (process.env.BRACKET_SHOTS) await page.screenshot({ path: path.join(process.env.BRACKET_SHOTS, 'terminal-narrow.png') });

    // ---- a saved layout with layers that were removed opens without them ----
    const old = await page.evaluate(() => JSON.parse(JSON.stringify(saved.local.bxTerminal)));
    const ind = (type, p) => ({ id: type, type, color: '#fff', ...(p && { p }) });
    Object.assign(old, { v: 2, layout: '2h', panes: [{ ...old.panes[0], inds: [ind('heat'), ind('dom'), ind('walls', { wall: 9 }), ind('big', { min: 15 }), ind('zones')] }, { ...old.panes[0], id: 'p2', inds: [ind('vol'), ind('zones')] }] });
    await page.addInitScript((st) => { saved.local.bxTerminal = st; }, old);
    await page.reload();
    await page.waitForFunction(() => typeof panes !== 'undefined' && panes.length === 2 && panes[0].bars().length > 0);
    const kept = () => page.evaluate(() => panes.map((p) => p.st.inds.map((x) => `${x.type}${x.p ? ':' + Object.values(x.p) : ''}`).join(' ')));
    // the order-flow tools of v5 come once, on the chart in use; removed after that they stay removed
    assert.deepEqual(await kept(), ['vp:visible,ba,70,25,true,true,50 imbl:300,3,0 absorb:1.5 book:12', 'vol']);
    assert.equal(await page.evaluate(() => state.v), 5);

    // ---- opened without a connection: it says so and loads by itself once there is one ----
    await page.evaluate(() => { sessionStorage.netMode = 'down'; });
    await page.reload();
    await page.waitForFunction(() => /trying again/.test(document.querySelector('.pane .pmsg')?.textContent));
    await page.evaluate(() => { netMode = ''; });
    await page.waitForFunction(() => panes[0].bars().length > 0 && document.querySelector('.pane .pmsg').hidden, null, { timeout: 12000 });
    // Older candles that can't be had aren't asked for in a loop.
    const asked = await page.evaluate(async () => {
      netMode = 'down'; const n = fetched.length; panes[0].chart.timeScale().setVisibleLogicalRange({ from: -5, to: 60 });
      await new Promise((r) => setTimeout(r, 1500)); netMode = ''; return fetched.slice(n).filter((u) => u.includes('/candles') && u.includes('count_back=500')).length;
    });
    assert.equal(asked, 1);
    // The market list of the last start (never its prices) draws the chart before the new one is in.
    const list = await page.evaluate(() => saved.local.bxMarkets);
    assert.deepEqual([list.BTC.id, list.BTC.maxLev, 'last' in list.BTC], [1, 50, false]);
    await page.addInitScript((l) => { saved.local.bxMarkets = l; }, list);
    await page.evaluate(() => { sessionStorage.netMode = 'nolist'; });
    await page.reload();
    await page.waitForFunction(() => panes[0]?.bars().length > 0 && !marketsOk);

    assert.deepEqual(errors.filter((e) => !/Failed to fetch/.test(e)), []);
    console.log('ok: terminal layout, watchlist + symbol search, timeframes, chart types, indicators, account + positions, orders via the Lighter tab (lines, drag, keys), pan + history, drawings (draw, move, undo, position → order, measure), order flow + collector history, book, tape, layouts + splitter, date range, reset, narrow');
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
