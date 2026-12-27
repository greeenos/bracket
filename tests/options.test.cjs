// Settings window (options.html) with a stand-in chrome.storage: sections, free risk, a section that is
// gone, the lock, and what the Mac / phone app leaves out.
// BRACKET_SHOTS=dir saves a screenshot of each section there.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { EXT, CHROME } = require('./env.cjs');

(async () => {
  const server = http.createServer((req, res) => {
    const file = path.join(EXT, decodeURIComponent(req.url.split('?')[0]));
    if (!file.startsWith(EXT + path.sep)) return void res.writeHead(403).end();
    fs.readFile(file, (err, data) => {
      if (err) return void res.writeHead(404).end();
      res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.html') ? 'text/html' : 'application/octet-stream');
      res.end(data);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/options.html`;
  const shots = process.env.BRACKET_SHOTS;
  let browser;
  try {
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
    const open = async (local = {}, sync = {}, settingsSec, app = false) => {
      const page = await browser.newPage({ viewport: { width: 940, height: 760 }, colorScheme: 'dark' });
      page.errors = [];
      page.on('pageerror', (err) => page.errors.push(err.message));
      await page.addInitScript(([local, sync, settingsSec, app]) => {
        if (app) window.webkit = { messageHandlers: { store: {} } };
        if (settingsSec) localStorage.settingsSec = settingsSec;
        const area = (data, name) => ({
          get(defaults, cb) { const d = defaults && typeof defaults === 'object' ? defaults : {}; setTimeout(() => cb({ ...d, ...data }), 0); },
          set(v, cb) { Object.assign(data, v); (window.writes ||= []).push([name, v]); setTimeout(() => cb?.(), 0); },
        });
        window.chrome = { storage: { sync: area(sync, 'sync'), local: area(local, 'local'), onChanged: { addListener() {} } },
          runtime: { sendMessage() {}, getURL: (p) => p }, windows: { create() {} } };
      }, [local, sync, settingsSec, app]);
      await page.goto(url);
      await page.waitForFunction(() => [...document.querySelectorAll('main section')].some((s) => s.offsetParent));
      return page;
    };
    const visible = (page, sel) => page.locator(sel).isVisible();
    const wrote = (page, area, key) => page.evaluate(([a, k]) => (window.writes || []).filter(([x, v]) => x === a && k in v).map(([, v]) => v[k]), [area, key]);
    const shot = async (page, sec, name) => {
      if (!shots) return;
      await page.locator(`nav [data-sec="${sec}"]`).click();
      await page.screenshot({ path: path.join(shots, `${name}.png`) });
    };

    // Defaults: risk is a free number in 0.01 % steps (no range).
    let page = await open();
    assert.deepEqual(await page.locator('nav [data-sec]').evaluateAll((b) => b.map((x) => x.dataset.sec)),
      ['risk', 'limits', 'manage', 'lines', 'app', 'page']);
    await page.locator('nav [data-sec="risk"]').click();
    assert.equal(await visible(page, '#riskFreeRow'), true);
    assert.equal(await page.locator('#risk').getAttribute('step'), '0.01');
    await page.locator('#risk').fill('0.3');
    assert.deepEqual(await wrote(page, 'sync', 'risk'), [0.3]);
    await page.locator('#risk').fill('5.37'); // kept as typed, no upper range
    assert.equal((await wrote(page, 'sync', 'risk')).at(-1), 5.37);
    await shot(page, 'risk', 'risk');
    await shot(page, 'limits', 'limits');
    // Rules only the Mac / phone engine can keep aren't offered in the browser extension.
    for (const id of ['maxLossPct', 'lossStreak', 'beAt', 'beLock']) assert.equal(await page.evaluate((i) => getComputedStyle(document.getElementById(i).closest('.row')).display, id), 'none', id);
    // The collector's address: saved without its last slash, nonsense isn't.
    await page.locator('nav [data-sec="app"]').click();
    await page.locator('#flowUrl').fill('https://flow.example:10459/'); await page.locator('#flowUrl').blur();
    await page.locator('#flowUrl').fill('my server'); await page.locator('#flowUrl').blur();
    assert.deepEqual(await wrote(page, 'sync', 'flowUrl'), ['https://flow.example:10459']);

    // Every input is a real setting: nothing left over from another exchange.
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('main [id]')].filter((e) => e.matches('input,select') && !(e.id in RR_DEF) && e.id !== 'lockTrades').map((e) => e.id)), []);
    assert.doesNotMatch(await page.content(), /mexc|binance/i);
    await shot(page, 'lines', 'lines');
    await shot(page, 'page', 'page');
    await shot(page, 'manage', 'manage');

    // Chart colours: a preset writes background, candle body and border at once; the pickers only show for Custom.
    await page.locator('nav [data-sec="app"]').click();
    assert.equal(await page.locator('#chartPreset').inputValue(), 'black');
    assert.equal(await visible(page, '#chartColours'), false);
    await page.locator('#chartPreset').selectOption('white');
    assert.deepEqual(await wrote(page, 'sync', 'chartUp'), ['#ffffff']);
    assert.deepEqual(await wrote(page, 'sync', 'chartWickDown'), ['#000000']);
    assert.equal(await visible(page, '#chartColours'), false);
    await page.locator('#chartPreset').selectOption('custom');
    assert.equal(await visible(page, '#chartColours'), true);
    await page.locator('#chartBorderUp').evaluate((el) => { el.value = '#123456'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    assert.deepEqual((await wrote(page, 'sync', 'chartPreset')).at(-1), 'custom'); // a picked colour stays Custom
    assert.equal(await page.locator('#chartPreset').inputValue(), 'custom');
    await shot(page, 'app', 'app');
    assert.deepEqual(page.errors, []);
    await page.close();

    // The section saved last time opens again; one that is gone opens Risk.
    for (const [old, now] of [['lines', 'lines'], ['nonsense', 'risk']]) {
      page = await open({}, {}, old);
      assert.equal(await visible(page, `section[data-sec="${now}"]`), true, old);
      assert.deepEqual(page.errors, []);
      await page.close();
    }

    // In the Mac / phone app: no Lighter page, no lock (nothing there counts the trades that would open it).
    page = await open({}, {}, 'general', true);
    assert.equal(await visible(page, 'section[data-sec="risk"]'), true);
    assert.equal(await visible(page, 'nav [data-sec="page"]'), false);
    await page.locator('nav [data-sec="limits"]').click();
    assert.equal(await visible(page, '#maxTrades'), true);
    assert.equal(await visible(page, '#lock'), false);
    if (shots) for (const sec of ['risk', 'lines', 'app']) await shot(page, sec, `app-${sec}`);
    if (shots) { await page.setViewportSize({ width: 393, height: 852 }); await shot(page, 'limits', 'app-phone'); }
    assert.deepEqual(page.errors, []);
    await page.close();

    // Locked: every trading section shows the lock, the look stays editable.
    page = await open({ closed: 2, lockFrom: 0, lockUntil: 5 });
    for (const sec of ['risk', 'limits', 'manage']) {
      await page.locator(`nav [data-sec="${sec}"]`).click();
      assert.equal(await visible(page, '#locked'), true, sec);
      assert.equal(await visible(page, '#maxTrades'), false, sec);
    }
    assert.equal(await page.locator('#left').innerText(), '3');
    await page.locator('nav [data-sec="app"]').click();
    assert.equal(await visible(page, '#locked'), false);
    assert.equal(await visible(page, '#chartPreset'), true);
    await shot(page, 'risk', 'locked');
    assert.deepEqual(page.errors, []);
    console.log('ok: sections, free risk, saved section, lock, app without the extension parts');
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
