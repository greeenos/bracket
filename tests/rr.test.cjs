// The page part of Bracket (the MAIN-world scripts from the manifest's Lighter entry) against a stand-in exchange: the card,
// the network veto, the trade lock, the daily limit and the app's Open command, on a frozen clock.
// RR_DUMP=file writes the whole transcript, to compare two versions (BRACKET_EXT=other/extension) line by line.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { EXT, CHROME } = require('./env.cjs');

const HARNESS = path.join(__dirname, 'rr-harness');
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const scripts = manifest.content_scripts.find((c) => c.world === 'MAIN' && c.js.includes('site-lighter.js')).js
  .map((f) => (f === 'site-lighter.js' ? '/__mock-site.js' : `/${f}`));
const html = `<!doctype html><html><head><meta charset="utf-8">
<script>window.__msgs = []; addEventListener('message', (e) => { if (e.data?.rr && e.data.rr !== 'tick') __msgs.push(e.data); });
document.documentElement.dataset.rrChart = '1'; document.documentElement.dataset.rrCfg = '{"locked":false}';</script>
<script src="/__mock-tv.js"></script>
${scripts.map((s) => `<script src="${s}"></script>`).join('\n')}
</head><body><div id="nav"></div>
<div class="form"><input id="price"><input id="qty"><input type="checkbox" id="tpslcb"><input id="tp"><input id="sl">
<div class="btns"><button data-testid="open-long">Open Long</button><button data-testid="open-short">Open Short</button></div></div>
<iframe id="tradingview_test"></iframe><script>__mountTv()</script></body></html>`;

const T0 = 1763287220000;

(async () => {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    if (url === '/__harness.html') return void res.setHeader('Content-Type', 'text/html').end(html);
    const file = url.startsWith('/__mock-') ? path.join(HARNESS, url.slice(3)) : path.join(EXT, url);
    if (!file.startsWith(EXT + path.sep) && !file.startsWith(HARNESS + path.sep)) return void res.writeHead(403).end();
    fs.readFile(file, (err, data) => {
      if (err) return void res.writeHead(404).end();
      res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
      res.end(data);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.clock.install({ time: T0 - 1000 });
    await page.clock.pauseAt(T0); // time moves only with run(): the transcript is the same on every run
    await page.goto(`http://127.0.0.1:${server.address().port}/__harness.html`);
    const run = (ms) => page.clock.runFor(ms);
    const snap = () => page.evaluate(() => {
      const $ = (s) => document.querySelector(s), all = __msgs.splice(0), states = all.filter((m) => m.rr === 'state');
      return {
        card: $('#rr-card .b')?.innerText ?? null,
        risk: $('#rr-card .rk input')?.value ?? null,
        cls: [...document.documentElement.classList].sort(),
        reason: document.documentElement.style.getPropertyValue('--rr-block'),
        toast: document.getElementById('rr-toast')?.textContent ?? null,
        form: { price: $('#price').value, qty: $('#qty').value, tp: $('#tp').value, sl: $('#sl').value, tpsl: $('#tpslcb').checked },
        lines: [...__shapes.values()].filter((s) => s.kind === 'horizontal_line').map((s) => [s.props.text.replace(/​/g, ''), s.points[0].price]),
        msgs: all.filter((m) => m.rr !== 'state'),
        state: states.at(-1) ?? null,
        setStops: __state.setStops.splice(0),
        app: !!document.getElementById('rr-app')?.isConnected,
      };
    });
    const send = (url, body) => page.evaluate(async ([url, body]) => {
      try { const r = await fetch(url, { method: 'POST', body: JSON.stringify(body) }); return `sent ${r.status}`; } catch (e) { return e.message; }
    }, [url, body]);
    const sendXhr = (url) => page.evaluate((url) => { const x = new XMLHttpRequest(); x.open('POST', url); try { x.send('{}'); return 'sent'; } catch (e) { return e.message; } }, url);
    const set = (fn, arg) => page.evaluate(fn, arg);
    const t = {}; // the transcript

    // 1. Nothing blocks: the lines are up and an open goes through.
    await run(3000);
    t.start = await snap();
    t.openLong = await send('/api/open', { symbol: 'BTC_USDT', side: 'LONG' });
    // 2. (time passes)
    await run(30000);
    // 3. The app's Open LONG: the form holds the bracket, the real button is pressed.
    await set(() => postMessage({ rr: 'cmd', type: 'open', side: 'LONG' }, location.origin));
    await run(1000);
    t.appOpen = await snap();
    // 4. A LONG position with an SL / TP: locked, a manual close is refused.
    await set(() => {
      __state.positions = [{ id: '7', sym: 'BTC_USDT', side: 'LONG', vol: 50, avg: 100, liq: 80, lev: 20, createTime: Date.now(), cs: 0.001 }];
      __state.stop = { id: 'o7', sl: 99, tp: 102, raw: {}, limit: false };
    });
    await run(2000);
    t.inTrade = await snap();
    t.vetoClose = await send('/api/close', {});
    t.vetoTpsl = await send('/api/tpsl', {});
    // 5. Flat again, three positions opened and closed today: the daily limit blocks new ones.
    await set(() => {
      const now = Date.now(), p = (id, pnl) => ({ positionId: id, symbol: 'BTC_USDT', positionType: 1, state: 3, leverage: 20, closeVol: 50,
        holdAvgPrice: 100, closeAvgPrice: 99, closeProfitLoss: pnl, fee: -0.1, createTime: now - 3 * 3600e3, updateTime: now - 2 * 3600e3 });
      __state.positions = []; __state.stop = null;
      __state.hist = { list: [p('1', -5), p('2', 8), p('3', -5)], at: now };
    });
    await run(2000);
    t.dailyLimit = await snap();
    t.xhrLimit = await sendXhr('/api/open');
    t.vetoLimit = await send('/api/open', { symbol: 'BTC_USDT', side: 'LONG' });
    // 6. New settings from the extension (bridge.js): more trades, risk 1.5 %.
    await set(() => { document.documentElement.dataset.rrCfg = JSON.stringify({ maxTrades: 10, risk: 1.5, locked: false }); });
    await run(2000);
    t.settings = await snap();
    t.errors = errors;

    if (process.env.RR_DUMP) fs.writeFileSync(process.env.RR_DUMP, JSON.stringify(t, null, 1));

    assert.ok(!t.start.cls.includes('rr-block'));
    assert.deepEqual(t.start.lines.map(([x]) => x.split(' ')[0]), ['ENTRY', 'SL', 'TP']);
    assert.ok(t.start.app, 'Bracket app button mounted');
    assert.equal(t.openLong, 'sent 404');
    assert.ok(t.appOpen.msgs.some((m) => m.rr === 'event' && m.kind === 'open' && m.ok && /^LONG \d+ Cont sent to Lighter/.test(m.msg)), 'app Open');
    assert.ok(t.appOpen.form.tpsl && t.appOpen.form.sl && t.appOpen.form.qty, 'form filled');
    assert.match(t.inTrade.card, /In a trade – LONG BTCUSDT closes at its SL or TP/);
    assert.equal(t.inTrade.setStops.length, 0); // nothing moves before the break-even trigger
    assert.equal(t.vetoClose, 'Bracket: Trade locked – the trade closes at its SL or TP');
    assert.match(t.vetoTpsl, /^Bracket: Trade locked – TP\/SL stay as set/);
    assert.match(t.dailyLimit.card, /Daily limit 3\/3/);
    assert.equal(t.vetoLimit, 'Bracket: Daily limit 3/3');
    assert.equal(t.xhrLimit, 'Bracket: Daily limit 3/3');
    assert.ok(t.dailyLimit.msgs.some((m) => m.rr === 'closed' && m.list.length === 3), 'journal');
    assert.equal(t.settings.risk, '1.5');
    assert.match(t.settings.card, /Risk\n−15\.00\n1\.50 %/);
    assert.match(t.settings.card, /^⛔ (BLOCKED – )?Cooldown 14:5\d/); // the position from step 4 closed: 15 min cooldown
    assert.deepEqual(errors, []);
    console.log('ok: lines, veto (fetch + XHR), Open from the app, trade lock, daily limit, settings');
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
