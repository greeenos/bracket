// The web app on a phone-sized screen, against live Lighter data (so not part of `npm test`): sh web/build.sh && node tests/web-live.cjs [shot.png]
// The server is stood in for: a key is "ready" for a public account, so sizes are real and nothing can be sent.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { CHROME } = require('./env.cjs');

(async () => {
  const srv = spawn('python3', ['-m', 'http.server', '4790', '--bind', '127.0.0.1'], { cwd: path.join(__dirname, '..', 'dist', 'web', 'www'), stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 700));
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
    const page = await ctx.newPage(), errors = [], sent = [];
    let ready = true;
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/api/trade', async (r) => {
      const m = r.request().postDataJSON();
      sent.push(m);
      assert.match(r.request().headers()['x-bracket-device'], /^[0-9a-f]{64}$/);
      await r.fulfill({ json: m.op === 'status' ? { ready, account: ready ? 1 : null, msg: ready ? '' : 'Tap here to add your Lighter API key' } : { ok: false, msg: 'self-check: nothing is sent' } });
    });
    await page.goto('http://127.0.0.1:4790/app.html');
    await page.waitForFunction(() => { try { return panes[0].bars().length > 50 && tab.state.lines?.sl > 0; } catch { return false; } }, null, { timeout: 15000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, 'nothing wider than the screen');
    assert.deepEqual(await page.evaluate(() => [state.side.open, state.bottom.open, panes[0].st.lgShut, getComputedStyle(document.querySelector('#rail')).display]), [['trade'], false, true, 'none']);

    // every mix of panels keeps the page in one piece: bars edge to edge, in order, the chart never squeezed out, nothing to scroll
    const shape = async (name, sideOpen) => {
      await page.waitForTimeout(250); // the chart takes its new size with the next frames
      const r = await page.evaluate(() => Object.fromEntries(['#top', '#center', '#side', '#rrail', '.pane .lw'].map((q) => { const e = document.querySelector(q), b = e.getBoundingClientRect(); return [q, e.hidden ? null : { x: b.x, y: b.y, w: b.width, b: b.bottom }]; })
        .concat([['page', { w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight, ih: innerHeight }]])));
      const why = `${name}: ${JSON.stringify(r)}`, c = r['#center'], sd = r['#side'], rr = r['#rrail'];
      assert(r.page.w === 393 && r.page.h <= r.page.ih, why);
      for (const k of ['#top', '#center', '#rrail', ...(sideOpen ? ['#side'] : [])]) assert(r[k] && r[k].x === 0 && Math.abs(r[k].w - 393) < 1, why);
      assert.equal(!!sd, sideOpen, why);
      assert(r['#top'].y === 0 && r['#top'].b <= c.y && c.b <= (sd ? sd.y : rr.y) + 1 && (!sd || sd.b <= rr.y + 1) && Math.abs(rr.b - r.page.ih) < 1, why);
      assert(c.b - c.y >= 250 && r['.pane .lw'].b - r['.pane .lw'].y >= 150, why);
      if (process.env.BRACKET_SHOTS) await page.screenshot({ path: path.join(process.env.BRACKET_SHOTS, `phone-${name}.png`) });
    };
    const rail = (id) => page.locator(`#rrail [data-p=${id}]`).tap();
    await shape('trade', true);
    await rail('trade'); await shape('nothing', false);                    // everything off: the chart has the screen
    await page.locator('#bToggle').tap(); await shape('bottom', false);
    for (const id of ['watch', 'trade', 'book', 'tape']) await rail(id);
    await shape('all', true);                                              // every panel and the positions at once
    for (const id of ['watch', 'book', 'tape']) await rail(id);
    await page.locator('#bToggle').tap(); await shape('trade-again', true);

    // a finger takes the stop line (landing a little off it) and the chart stays where it is; elsewhere it pans the chart
    const cdp = await ctx.newCDPSession(page);
    const at = () => page.evaluate(() => { const r = document.querySelector('.pane .lw').getBoundingClientRect(), p = panes[0]; return { x: r.left + 120, y: r.top + p.main().priceToCoordinate(tab.state.lines.sl), sl: tab.state.lines.sl, entry: tab.state.lines.entry, range: Math.round(p.chart.timeScale().getVisibleLogicalRange().to - p.bars().length) }; }); // where the view ends, counted from the latest candle
    const swipe = async (x, y, dx, dy) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let i = 1; i <= 8; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + i * dx, y: y + i * dy }] }); await page.waitForTimeout(30); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(500);
    };
    await page.waitForTimeout(3000); // the chart settles on the latest candle after its first live update
    // ENTRY and SL where a finger can reach them, whatever the market does now, and room to pan between them
    await page.evaluate(() => { const p = panes[0], H = p.chart.panes()[0].getHeight(); for (const [k, q] of [['entry', 0.3], ['sl', 0.65]]) p.move(k, +p.main().coordinateToPrice(H * q).toFixed(p.dec())); });
    await page.waitForTimeout(1200);
    const a = await at();
    await swipe(a.x, a.y + 9, 0, 5);
    const b = await at();
    assert(b.sl < a.sl && b.entry === a.entry && b.range === a.range, `the stop moved, nothing else: ${JSON.stringify([a, b])}`);
    await swipe(a.x, await page.evaluate(() => { const p = panes[0], l = tab.state.lines, y = (v) => p.main().priceToCoordinate(v); return document.querySelector('.pane .lw').getBoundingClientRect().top + (y(l.entry) + y(l.sl)) / 2; }), 12, 0);
    const c = await at();
    assert(c.range !== b.range && c.sl === b.sl, 'the chart pans, the stop stays');

    // Open Long goes to the server with the device's secret, as whole Lighter units
    await page.locator('.ord [data-side=LONG], .ord .long, .ord button:has-text("Open Long")').first().tap();
    await page.waitForFunction(() => /nothing is sent/.test(document.body.innerText));
    const o = sent.find((m) => m.op === 'open');
    assert(o && o.isAsk === false && Number.isInteger(o.base) && o.sl.trigger < o.price && o.tp.trigger > o.price, JSON.stringify(o));

    // the key form: opened from the menu, the key field hides what is typed
    await page.evaluate(() => document.querySelector('#moreBtn').click());
    await page.locator('.menu [data-a=key]').tap();
    assert.equal(await page.locator('dialog[open] input[name=key]').getAttribute('type'), 'password');
    // without a key the Trade panel's note opens the same form
    await page.locator('dialog[open] [data-x]').tap();
    ready = false;
    await page.locator('[data-k=tabMsg]:has-text("Tap here")').tap();
    await page.locator('dialog[open] input[name=account]').waitFor();
    if (process.argv[2]) await page.screenshot({ path: process.argv[2] });
    assert.deepEqual(errors, []);
    console.log('ok: web app on a phone (layout with every mix of panels, touch on the stop line, order to the server, key form)');
  } finally { await browser.close(); srv.kill(); }
})().catch((e) => { console.error(e); process.exit(1); });
