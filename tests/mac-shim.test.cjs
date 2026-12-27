// mac/shim.js: chrome.storage of the Mac app keeps the calls the pages rely on. The app's side of it (Bracket.swift:
// one encrypted file, changes told to every window) is played here by a few lines with the same messages.
const assert = require('node:assert'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

(async () => {
  const areas = { sync: {}, local: {} }, shown = [], ctx = vm.createContext({ location: { href: 'bracket://app/app.html' }, URL });
  const store = async ({ op, area, items = {}, remove = [] }) => {
    if (op !== 'set') return { ...areas[area] };
    const ch = {};
    for (const [k, v] of Object.entries(items)) if (areas[area][k] !== v) { ch[k] = [areas[area][k] ?? null, v]; areas[area][k] = v; }
    for (const k of remove) if (k in areas[area]) { ch[k] = [areas[area][k], null]; delete areas[area][k]; }
    if (Object.keys(ch).length) ctx.__storageChanged(area, ch);
  };
  ctx.webkit = { messageHandlers: { store: { postMessage: store }, app: { postMessage: async (m) => { shown.push(m); } } } };
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../mac/shim.js'), 'utf8'), ctx);
  const { chrome } = ctx, seen = [], plain = (v) => JSON.parse(JSON.stringify(v));
  chrome.storage.onChanged.addListener((ch, area) => seen.push([area, plain(ch)]));

  assert.deepEqual(plain(await chrome.storage.sync.get({ risk: 1, rr: 2 })), { risk: 1, rr: 2 }); // defaults while empty
  await chrome.storage.sync.set({ risk: 0.5, nested: { a: 1 } });
  assert.deepEqual(areas.sync, { risk: '0.5', nested: '{"a":1}' }); // values cross as JSON text
  assert.deepEqual(plain(await chrome.storage.sync.get({ risk: 1, rr: 2 })), { risk: 0.5, rr: 2 });
  assert.deepEqual(plain(await chrome.storage.sync.get('risk')), { risk: 0.5 });
  assert.deepEqual(plain(await chrome.storage.sync.get(['nested', 'none'])), { nested: { a: 1 } });
  assert.deepEqual(plain(await chrome.storage.local.get(null)), {}); // the two areas are apart
  assert.deepEqual(seen, [['sync', { risk: { newValue: 0.5 }, nested: { newValue: { a: 1 } } }]]);

  await chrome.storage.sync.set({ risk: 0.5 }); // nothing changed: no event
  assert.equal(seen.length, 1);
  await new Promise((done) => chrome.storage.sync.remove('nested', done)); // callback form
  assert.deepEqual(plain(await new Promise((done) => chrome.storage.sync.get(done))), { risk: 0.5 });
  assert.deepEqual(seen[1], ['sync', { nested: { oldValue: { a: 1 } } }]);

  chrome.runtime.openOptionsPage(); chrome.runtime.sendMessage('openApp'); chrome.windows.create({ url: chrome.runtime.getURL('options.html') });
  assert.deepEqual(shown, ['options.html', 'app.html', 'options.html']);
  console.log('ok: mac shim storage');
})().catch((e) => { console.error(e); process.exit(1); });
