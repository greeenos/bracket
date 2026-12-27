// Isolated world: hands extension settings to the page script (MAIN world can't read chrome.storage)
// and reports back: closed trades for the settings lock, today's count + cooldown and the max openable risk for the popup.
// Only the stored values go over; rr-*.js merges them onto RR_DEF (defaults.js can't load in both worlds, Chrome injects a file once).
const html = document.documentElement;
let cfgJson = '{}';

// After the extension is reloaded or updated this copy is orphaned and every chrome.* call throws "Extension context
// invalidated". Stop using chrome.* then and flag the page: the card asks for a tab reload, which loads the new version.
let stale = false, timer;
const alive = () => {
  if (!stale && !chrome.runtime?.id) { stale = true; clearInterval(timer); html.dataset.rrStale = '1'; }
  return !stale;
};

const put = () => alive() && chrome.storage.sync.get(null, (c) => chrome.storage.local.get({ closed: 0, lockUntil: 0 }, ({ closed, lockUntil }) => {
  html.dataset.rrCfg = cfgJson = JSON.stringify({ ...c, locked: closed < lockUntil });
}));
// React can reset <html> attributes when hydration fails (error #418), so put ours back right away
// (otherwise rr-*.js would silently size with the default risk).
new MutationObserver(() => {
  if (html.dataset.rrCfg !== cfgJson) html.dataset.rrCfg = cfgJson;
  if (stale && !html.dataset.rrStale) html.dataset.rrStale = '1';
  if (chartPorts.size && !html.dataset.rrChart) html.dataset.rrChart = '1';
}).observe(html, { attributes: true, attributeFilter: ['data-rr-cfg', 'data-rr-stale', 'data-rr-chart'] });
put();
chrome.storage.onChanged.addListener((ch, area) => (area === 'sync' || 'closed' in ch || 'lockUntil' in ch) && put());

// Terminal windows (app.html) connect to this tab: page data (bars / ticks / state from rr-*.js) goes out to every one,
// their commands (move a line, timeframe, more history) come in. data-rr-chart tells rr-*.js someone is listening.
// Several windows are fine – kicking the previous one made two windows knock each other off every 2 s.
const chartPorts = new Set();
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'chart') return;
  chartPorts.add(port); html.dataset.rrChart = '1';
  port.onMessage.addListener((m) => postMessage({ ...m, rr: 'cmd' }, location.origin));
  port.onDisconnect.addListener(() => { chartPorts.delete(port); if (!chartPorts.size) delete html.dataset.rrChart; });
  postMessage({ rr: 'cmd', type: 'hello' }, location.origin);
});

// Messages from rr-*.js. Risk typed into the card: debounced (sync storage allows ~2 writes/s) and refused while
// risk & discipline are locked.
let riskTimer;
addEventListener('message', ({ source, data }) => {
  if (source !== window) return;
  if (data?.rr === 'bars' || data?.rr === 'tick' || data?.rr === 'state' || data?.rr === 'event') {
    for (const p of chartPorts) try { p.postMessage(data); } catch { chartPorts.delete(p); }
    return;
  }
  if (data?.rr === 'app') return void (alive() && chrome.runtime.sendMessage('openApp')); // the Bracket app button on the page
  if (data?.rr === 'notify') return void (alive() && chrome.runtime.sendMessage({ notify: { title: data.title, message: data.message } }));
  // Closed positions from the exchange's Position History -> the journal (stats + CSV in the app), newest 5000 kept.
  if (data?.rr === 'closed' && Array.isArray(data.list)) return void (alive() && chrome.storage.local.get({ journal: {} }, ({ journal }) => {
    for (const x of data.list) journal[`${data.site}:${x.id}`] = { ...x, site: data.site };
    const keep = Object.entries(journal).sort((a, b) => (b[1].closedAt || 0) - (a[1].closedAt || 0)).slice(0, 5000);
    chrome.storage.local.set({ journal: Object.fromEntries(keep) });
  }));
  if (data?.rr !== 'risk' || !(data.value > 0)) return;
  clearTimeout(riskTimer);
  riskTimer = setTimeout(() => alive() && chrome.storage.local.get({ closed: 0, lockUntil: 0 }, ({ closed, lockUntil }) =>
    closed >= lockUntil && chrome.storage.sync.set({ risk: data.value, riskHold: false })), 400);
});

// rrGuard.closed (page localStorage, written by rr-*.js) -> chrome.storage.local.closed.
// pageClosed remembers what was already synced, so several Lighter tabs don't count the same close twice.
// data-rr-max (rr-*.js) -> maxRisk for the popup's risk cap; re-sent every 10 s so the popup can tell it's current.
// shortcut: with several Lighter tabs the last one to report wins.
let lastGuard, lastMax, lastMaxAt = 0;
const guardNow = () => { try { return JSON.parse(localStorage.rrGuard || '{}'); } catch { return {}; } };
timer = setInterval(() => {
  if (!alive()) return;
  let v; try { v = JSON.parse(localStorage.rrGuardView || 'null'); } catch {} // what the guard really uses (history + live)
  const g = guardNow(), guard = v ? { day: v.day, trades: v.trades, until: v.until, src: v.src, lossHit: !!v.lossHit } : { day: g.day, trades: g.trades || 0, until: g.until || 0 },
    key = JSON.stringify(guard);
  if (key !== lastGuard) chrome.storage.local.set({ guard }, () => { lastGuard = key; });
  const maxRisk = parseFloat(html.dataset.rrMax) || null, now = Date.now();
  if (maxRisk !== lastMax || now - lastMaxAt > 10e3) { chrome.storage.local.set({ maxRisk, maxRiskAt: now }); lastMax = maxRisk; lastMaxAt = now; }
  chrome.storage.local.get({ closed: 0, pageClosed: 0 }, ({ closed, pageClosed }) => {
    const n = guardNow().closed || 0; // read after the get: a stale n from another tab's tick would undo pageClosed and count twice
    if (n > pageClosed) chrome.storage.local.set({ closed: closed + n - pageClosed, pageClosed: n });
    else if (n < pageClosed) chrome.storage.local.set({ pageClosed: n }); // site data was cleared
  });
}, 2000);
