const DEF = RR_DEF, $ = (id) => document.getElementById(id);
const read = (t) => t.type === 'checkbox' ? t.checked : t.type === 'number' || t.type === 'range' ? parseFloat(t.value) : t.value;
const write = (k, v) => { const e = $(k); if (!e) return; if (e.type === 'checkbox') e.checked = v; else e.value = v; };
for (const i of document.querySelectorAll('[data-ic]')) i.outerHTML = ICON(i.dataset.ic, 26);
// The Mac app and the phone: no Lighter tab, so nothing there counts closed trades (the lock would never open) or shows its page.
// The extension: no fills and no stop to move, so the daily loss, losing streak and break-even rows (data-app) are only the apps'.
const inApp = !!globalThis.webkit?.messageHandlers?.store;
document.body.classList.toggle('app', inApp);
const mmss = (ms) => `${Math.floor(ms / 60e3)}:${String(Math.floor(ms / 1e3) % 60).padStart(2, '0')}`;

// Toolbar popup: status + shortcuts only. The settings themselves are a window (this page in a tab / popup window / the app).
const inPopup = location.search.includes('popup'); // manifest opens the popup as options.html?popup
document.body.classList.toggle('popup', inPopup);
$('openSettings').onclick = () => { chrome.windows.create({ url: chrome.runtime.getURL('options.html'), type: 'popup', width: 940, height: 720 }); close(); };

// Sections: one at a time, picked in the side nav; the last one is remembered. Locked = the trading ones show the lock.
let isLocked = false, lockKnown = false, sec = 'risk'; // lockKnown: nothing lockable shows before the lock state is read
try { sec = localStorage.settingsSec || 'risk'; } catch {}
if (!document.querySelector(`nav [data-sec="${CSS.escape(sec)}"]`) || inApp && sec === 'page') sec = 'risk';
const LOCKABLE = ['risk', 'limits', 'manage'];
function show(s, picked = false) { // picked = clicked in the nav: remembered for next time
  sec = s; if (picked) try { localStorage.settingsSec = s; } catch {}
  for (const b of $('nav').querySelectorAll('[data-sec]')) b.classList.toggle('on', b.dataset.sec === s);
  for (const el of document.querySelectorAll('main section[data-sec]')) el.hidden = el.dataset.sec !== s;
  $('locked').hidden = !(isLocked && LOCKABLE.includes(s));
  $('lockable').hidden = !lockKnown || isLocked || !LOCKABLE.includes(s);
}
$('nav').onclick = (e) => { const b = e.target.closest('[data-sec]'); if (b) show(b.dataset.sec, true); };
show(sec);

// Risk can't go above the biggest size you can actually open (margin, leverage, SL distance), as last reported by an
// open Lighter tab through bridge.js. Older than 30 s = no Lighter tab open, so no cap is known.
let maxRisk = null;
const capRisk = (m, at) => { maxRisk = m > 0 && Date.now() - at < 30e3 ? m : null; refresh(); };

// What shows depends on other settings: the colour pickers only for Custom.
let chartCustom = false;
// Chart window colour presets – black and white only: background, candle body, border and wick (no grid in any of them).
const CHART_COLOURS = ['chartBg', 'chartUp', 'chartDown', 'chartBorderUp', 'chartBorderDown', 'chartWickUp', 'chartWickDown'];
const bw = (bg, up, down, line) => ({ chartBg: bg, chartUp: up, chartDown: down, chartBorderUp: line, chartBorderDown: line, chartWickUp: line, chartWickDown: line });
const CHART_PRESETS = {
  black: bw('#000000', '#ffffff', '#000000', '#ffffff'), // white up, black down, white outline – on black
  white: bw('#ffffff', '#ffffff', '#000000', '#000000'), // the same inverted: on white, black outline
  hollow: bw('#000000', '#000000', '#ffffff', '#ffffff'), // up = empty outline, down = filled
  grey: { chartBg: '#000000', chartUp: '#d1d4dc', chartDown: '#787b86', chartBorderUp: '#8a8f9c', chartBorderDown: '#8a8f9c', chartWickUp: '#8a8f9c', chartWickDown: '#8a8f9c' },
};
function refresh() {
  $('risk').max = maxRisk ?? '';
  $('riskCap').hidden = !maxRisk;
  $('riskMax').textContent = maxRisk ? `Max ${maxRisk.toFixed(2)} % right now` : '';
  // Chart colours: the preset they match (the pickers only show for Custom).
  const cc = CHART_COLOURS.map((k) => $(k).value).join();
  $('chartPreset').value = chartCustom ? 'custom'
    : Object.keys(CHART_PRESETS).find((p) => CHART_COLOURS.map((k) => CHART_PRESETS[p][k]).join() === cc) || 'custom';
  $('chartColours').hidden = $('chartPreset').value !== 'custom';
}
// A colour preset writes all seven values at once; Custom just reveals the pickers.
$('chartPreset').onchange = () => {
  const p = CHART_PRESETS[$('chartPreset').value];
  chartCustom = !p;
  if (p) {
    for (const k of CHART_COLOURS) write(k, p[k]);
    chrome.storage.sync.set({ ...p, chartPreset: $('chartPreset').value }, () => { $('msg').textContent = 'Saved'; });
  }
  refresh();
};

chrome.storage.sync.get(DEF, (c) => {
  for (const k in DEF) write(k, c[k]);
  refresh();
  // Today's trades + cooldown, as last reported by a Lighter tab (bridge.js).
  chrome.storage.local.get({ guard: null }, ({ guard: g }) => {
    if (!g?.day) return;
    const tick = () => {
      const n = g.day === new Date().toDateString() ? g.trades : 0, left = g.until - Date.now();
      const [text, cls] = n >= c.maxTrades ? ['Daily limit reached', 'bad']
        : left > 0 ? [`Cooldown ${mmss(left)}`, 'bad'] : ['Ready', 'ok'];
      $('stTrades').textContent = `Trades today ${n}/${c.maxTrades}`;
      $('stState').textContent = text; $('stState').className = cls;
    };
    tick(); setInterval(tick, 1000);
  });
  // Locked = risk & discipline can't be seen or changed until `lockUntil` closed trades (counted by bridge.js) are reached.
  // The look (chart, order panel, settings) stays editable. Unlocked, a saved risk above today's max is brought down to it.
  chrome.storage.local.get({ closed: 0, lockFrom: 0, lockUntil: 0, maxRisk: null, maxRiskAt: 0 }, (l) => {
    capRisk(l.maxRisk, l.maxRiskAt);
    lockKnown = true;
    if (l.closed < l.lockUntil) {
      isLocked = true;
      $('left').textContent = l.lockUntil - l.closed;
      $('progress').textContent = `${l.closed - l.lockFrom}/${l.lockUntil - l.lockFrom}`;
      for (const x of document.querySelectorAll('[data-lk]')) x.hidden = false;
      return show(sec);
    }
    show(sec);
    if (maxRisk && c.risk > maxRisk) chrome.storage.sync.set({ risk: maxRisk }, () => {
      write('risk', maxRisk);
      $('msg').textContent = `Risk lowered to the max ${maxRisk.toFixed(2)} %`;
    });
  });
});

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && 'maxRisk' in ch) capRisk(ch.maxRisk.newValue, ch.maxRiskAt?.newValue ?? Date.now());
  if (area === 'sync') {
    for (const k in ch) if (k in DEF && $(k) !== document.activeElement) write(k, ch[k].newValue ?? DEF[k]); // changed in the app / card
    refresh();
  }
});

// Numbers save while typing; pickers, sliders, toggles and selects on commit (sync storage allows ~2 writes/s).
// Numbers above their max (risk: the openable max) are clamped to it; below min (half-typed) aren't saved.
const save = ({ target: t }) => {
  let v = read(t);
  if (!(t.id in DEF)) return;
  if (t.id === 'flowUrl') {
    v = t.value = v.trim().replace(/\/+$/, '');
    if (v && !/^https?:\/\/[^\s/]+$/.test(v)) return void ($('msg').textContent = 'The collector address looks like https://my-server.example:10459');
  }
  if (typeof v === 'number') {
    if (t.max !== '' && v > +t.max) t.value = v = +t.max;
    if (!(v >= +t.min)) return;
  }
  const chart = CHART_COLOURS.includes(t.id); // a hand-picked colour = Custom
  if (chart) chartCustom = true;
  chrome.storage.sync.set(chart ? { [t.id]: v, chartPreset: 'custom' } : t.id === 'risk' ? { risk: v, riskHold: false } : { [t.id]: v }, // a typed risk releases the Trade panel's Max
    () => { $('msg').textContent = 'Saved'; });
};
addEventListener('input', (e) => { if (e.target.type === 'number') { save(e); refresh(); } });
addEventListener('change', (e) => { if (e.target.type !== 'number') save(e); refresh(); });

$('reset').onclick = () => {
  const look = Object.keys(DEF).filter((k) => !['riskHold', 'simOn', 'simCap', 'flowUrl'].includes(k) && !$('lockable').contains($(k)));
  chrome.storage.sync.set(Object.fromEntries(look.map((k) => [k, DEF[k]])), () => {
    for (const k of look) write(k, DEF[k]);
    chartCustom = false;
    refresh();
    $('msg').textContent = 'Look reset';
  });
};

// Two clicks to lock, there is no way back until the trades are done.
$('lock').onclick = () => {
  const n = parseInt($('lockTrades').value, 10), b = $('lock');
  if (!(n >= 1)) return;
  if (!b.classList.contains('arm')) { b.classList.add('arm'); b.textContent = `Click again: lock for ${n} closed trade(s)`; return; }
  chrome.storage.local.get({ closed: 0 }, ({ closed }) =>
    chrome.storage.local.set({ lockFrom: closed, lockUntil: closed + n }, () => location.reload()));
};

// Bracket app tab (background.js), the same as the Bracket app button on Lighter's page.
$('openApp').onclick = () => chrome.runtime.sendMessage('openApp');
$('useMax').onclick = () => maxRisk && chrome.storage.sync.set({ risk: maxRisk, riskHold: false }, () => { write('risk', maxRisk); $('msg').textContent = 'Saved'; });
