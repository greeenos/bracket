// Stands in for the chrome.* calls the extension's pages make, inside the Mac app (mac/Bracket.swift runs it before the
// page's own scripts). chrome.storage goes to the app, which keeps both areas in one encrypted file and tells every
// window what changed; values cross as JSON text. chrome.tabs (orders) is mac/engine.js.
(() => {
  const listeners = [], ask = (name, m) => webkit.messageHandlers[name].postMessage(m);
  const text = (o) => Object.fromEntries(Object.entries(JSON.parse(JSON.stringify(o))).map(([k, v]) => [k, JSON.stringify(v)]));
  const parsed = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, JSON.parse(v)]));
  // get(null | 'key' | ['keys'] | { key: default }) as chrome.storage has it; the answer goes to a callback or comes as a promise.
  const pick = (keys, all) => keys == null ? all : typeof keys === 'string' ? pick([keys], all)
    : Array.isArray(keys) ? Object.fromEntries(keys.filter((k) => k in all).map((k) => [k, all[k]])) : { ...keys, ...pick(Object.keys(keys), all) };
  const later = (p, cb) => cb ? void p.then(cb) : p;
  const area = (name) => ({
    get: (keys, cb) => typeof keys === 'function' ? area(name).get(null, keys) : later(ask('store', { op: 'get', area: name }).then((all) => pick(keys, parsed(all))), cb),
    set: (items, cb) => later(ask('store', { op: 'set', area: name, items: text(items) }).then(() => {}), cb),
    remove: (keys, cb) => later(ask('store', { op: 'set', area: name, items: {}, remove: [].concat(keys) }).then(() => {}), cb),
  });
  // From the app after a change in any window: { key: [old JSON or null, new JSON or null] }.
  globalThis.__storageChanged = (name, ch) => {
    const out = {};
    for (const k in ch) { out[k] = {}; if (ch[k][0] != null) out[k].oldValue = JSON.parse(ch[k][0]); if (ch[k][1] != null) out[k].newValue = JSON.parse(ch[k][1]); }
    for (const l of listeners) l(out, name);
  };
  const show = (page) => ask('app', page); // the app opens (or brings forward) that window
  globalThis.chrome = {
    storage: { sync: area('sync'), local: area('local'), onChanged: { addListener: (l) => listeners.push(l) } },
    runtime: { getURL: (p) => new URL(p, location.href).href, openOptionsPage: () => show('options.html'), sendMessage: (m) => m === 'openApp' && show('app.html') },
    windows: { create: ({ url }) => show(new URL(url).pathname.slice(1)) },
  };
})();
