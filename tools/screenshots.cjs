// The README's pictures (docs/*.png): the web app's pages on live Lighter prices with a made-up account. Nothing can be sent.
// Run: sh web/build.sh && FLOW=https://your-collector node tools/screenshots.cjs [name …]   (FLOW: order-flow history, optional)
const fs = require('node:fs'), http = require('node:http'), path = require('node:path');
const { chromium } = require('playwright-core');
const { CHROME, DOCS } = require('../tests/env.cjs');
const WWW = path.join(__dirname, '..', 'dist', 'web', 'www'), ACC = 999999999, DAY = 86400e3, MIN = 60e3;
const TYPE = { '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png' };

let seed = 11; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
// 64 closed trades over six weeks: about half win, the losers stop near 1R.
function history(px) {
  const fills = [], exits = {}, now = Date.now(), M = { BTC: [1, 0.02], ETH: [0, 0.6], SOL: [2, 16] };
  for (let i = 0; i < 64; i++) {
    const sym = ['BTC', 'BTC', 'ETH', 'SOL'][rnd() * 4 | 0], [id, size] = M[sym], long = rnd() < 0.55, win = rnd() < 0.47;
    const open = Math.round(now - (42 - i * 0.65) * DAY + rnd() * 9 * 3600e3), close = Math.round(open + (4 + rnd() * (win ? 150 : 60)) * MIN);
    const entry = px[sym] * (0.96 + rnd() * 0.08), q = +(size * (0.7 + rnd() * 0.6)).toFixed(3), move = win ? 0.006 + rnd() * 0.012 : -(0.005 + rnd() * 0.002), exit = entry * (1 + move * (long ? 1 : -1));
    const fill = (t, sell, price, before, oid) => fills.push({ trade_id: fills.length + 1, timestamp: t, market_id: id, market_symbol: sym, size: String(q), price: String(price), usd_amount: String(q * price), ask_id: sell ? oid : 1, bid_id: sell ? 2 : oid,
      ask_account_id: sell ? ACC : 5, bid_account_id: sell ? 5 : ACC, is_maker_ask: !sell, taker_position_size_before: String(before), taker_entry_quote_before: String(Math.abs(before) * entry), taker_fee: 200 });
    fill(open, !long, entry, 0, 1e4 + i * 2); fill(close, long, exit, long ? q : -q, 1e4 + i * 2 + 1);
    if (rnd() < 0.85) exits[`${id}:${1e4 + i * 2 + 1}`] = win ? 'TP' : 'SL';
  }
  return { fills: fills.sort((a, b) => b.timestamp - a.timestamp), exits };
}

// A workspace of these charts ([symbol, interval, indicators, type]), built the way "Reset the workspace" does it.
const desk = (charts, rest = '') => `for (const p of panes.splice(0)) p.destroy(); active = null; state = DEFAULT(state);
  state.panes = ${JSON.stringify(charts)}.map(([s, r, inds, type]) => ({ ...paneSt(s, r), type: type || 'candles', lgShut: true, inds: inds.map((i) => { const x = newInd(i); if (i === 'vp') x.p.hvn = false; if (i === 'fp') x.p.shape = 'split'; return x; }) }));
  ${rest} build(); refreshTop(); loadMarkets();`;
const SHOTS = {
  terminal: { wait: 11000, run: desk([['BTC', '1', ['vol', 'vp', 'liq', 'oi', 'cvd']]]) },
  footprint: { wait: 11000, run: desk([['BTC', '1', ['vol', 'vp', 'fp']]], 'state.panes[0].hideLines = true; state.bottom.open = false;'), then: `panes[0].setType('footprint')` },
  layout: { wait: 12000, run: desk([['BTC', '5', ['vol', 'vwap', 'liq']], ['ETH', '15', ['vol', 'bb']], ['SOL', '60', ['vol', 'ema', 'rsi']], ['TSLA', '15', ['vol', 'ema', 'macd']]],
    `state.layout = '4'; state.split = { x: 0.5, y: 0.5 }; state.bottom.open = false; state.side.open = ['watch']; for (const p of state.panes) p.hideLines = true;`) },
  history: { wait: 9000, run: `state.bottom.open = true; state.bottom.tab = 'history'; bMax = true; buildBottom();` },
  phone: { wait: 10000, phone: true, run: desk([['BTC', '1', ['vol', 'vp', 'liq']]]) },
};

(async () => {
  const get = async (p) => (await fetch(`https://mainnet.zklighter.elliot.ai/api/v1${p}`)).json();
  const px = Object.fromEntries((await get('/orderBookDetails')).order_book_details.map((m) => [m.symbol, +m.last_trade_price]));
  const { fills, exits } = history(px), eth = px.ETH;
  const account = { code: 200, accounts: [{ index: ACC, l1_address: `0x${'0'.repeat(40)}`, total_asset_value: '10240.50', available_balance: '9120.00', cross_initial_margin_requirement: '395.00', positions: [
    { symbol: 'ETH', market_id: 0, sign: 1, position: '2.5000', avg_entry_price: String(eth * 0.991), position_value: String(eth * 2.5), unrealized_pnl: String(eth * 2.5 * 0.009), liquidation_price: String(eth * 0.7), initial_margin_fraction: '10.00' }] }] };
  const server = http.createServer((q, r) => { const f = path.join(WWW, path.normalize(new URL(q.url, 'http://x').pathname)); fs.readFile(f, (e, b) => { r.writeHead(e ? 404 : 200, { 'Content-Type': TYPE[path.extname(f)] || 'application/octet-stream' }); r.end(b); }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  for (const name of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(SHOTS)) {
    const s = SHOTS[name], browser = await chromium.launch({ executablePath: CHROME, headless: true });
    try {
      const page = await (await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', deviceScaleFactor: 2, ...(s.phone ? { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } }) })).newPage();
      page.on('pageerror', (e) => console.log(name, e.message));
      await page.route('**/api/trade', (r) => { const op = r.request().postDataJSON().op; return r.fulfill({ json: op === 'status' ? { ready: true, account: ACC, msg: '' } : op === 'exits' ? { ok: true, exits } : { ok: false, msg: 'nothing is sent' } }); });
      await page.route(/\/api\/v1\/account\?/, (r) => r.fulfill({ json: account }));
      await page.route(/\/api\/v1\/trades\?account_index/, (r) => { const u = new URL(r.request().url()).searchParams, at = +u.get('cursor') || 0; return r.fulfill({ json: { code: 200, trades: fills.slice(at, at + 100), next_cursor: String(at + 100) } }); });
      await page.routeWebSocket(/zklighter/, (ws) => { const up = ws.connectToServer(); ws.onMessage((m) => { if (!/account_all|user_stats/.test(m)) up.send(m); }); });
      await page.addInitScript((flow) => { localStorage['bx:sync'] = JSON.stringify({ flowUrl: JSON.stringify(flow), risk: '1', maxTrades: '10', cooldownMin: '0', lossStreak: '0', maxLossPct: '0' }); }, process.env.FLOW || '');
      await page.goto(`http://127.0.0.1:${server.address().port}/app.html`);
      await page.waitForFunction(() => { try { return panes[0].bars().length > 50 && tab.state.lines?.sl > 0; } catch { return false; } }, null, { timeout: 15000 });
      if (s.run) await page.evaluate(s.run);
      await page.evaluate(() => { state.addr = `0x${'0'.repeat(40)}`; pollAccount(); });
      if (s.then) { await page.waitForTimeout(3000); await page.evaluate(s.then); }
      await page.waitForTimeout(s.wait);
      await page.screenshot({ path: path.join(DOCS, `${name}.png`) });
      console.log(name, 'ok');
    } finally { await browser.close(); }
  }
  server.close();
})().catch((e) => { console.error(e); process.exit(1); });
