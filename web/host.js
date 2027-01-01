// The web app's stand-in for the Mac app's native side (webkit.messageHandlers of mac/shim.js and mac/engine.js), served
// by web/serve.py: the workspace is kept in this browser, orders go to the server, which signs them with your Lighter
// API key. The key is typed once, sent to the server and never kept here. In the Windows app (win/bracket.py sets
// bracketPC) that server is the app itself.
(() => {
  const PC = globalThis.bracketPC;
  if (PC) Element.prototype.requestFullscreen = () => pywebview.api.fullscreen(); // the window goes full screen and back
  const LS = localStorage, area = (n) => JSON.parse(LS.getItem(`bx:${n}`) || '{}');
  // This browser's secret, made here once. The server encrypts the key with it and takes orders only together with it.
  if (!LS.bxDevice) LS.bxDevice = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const trade = (m) => fetch('/api/trade', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bracket-Device': LS.bxDevice }, body: JSON.stringify(m) })
    .then((r) => r.json()).catch(() => ({ ready: false, ok: false, msg: PC ? 'Bracket stopped answering: close it and open it again' : 'No answer from the Bracket server: is this device on Tailscale?' }));
  // get: a whole area. set: values in, keys out; the page hears what changed (chrome.storage.onChanged).
  const store = async (m) => {
    const now = area(m.area), ch = {};
    if (m.op !== 'set') return now;
    for (const [k, v] of Object.entries(m.items || {})) if (now[k] !== v) { ch[k] = [now[k] ?? null, v]; now[k] = v; }
    for (const k of m.remove || []) if (k in now) { ch[k] = [now[k], null]; delete now[k]; }
    if (!Object.keys(ch).length) return;
    LS.setItem(`bx:${m.area}`, JSON.stringify(now));
    queueMicrotask(() => globalThis.__storageChanged(m.area, ch));
  };
  globalThis.webkit = { messageHandlers: { store: { postMessage: store }, trade: { postMessage: trade }, app: { postMessage: async (page) => { location.href = page; } } } };

  // The Trade panel's note while there is no usable key ("Tap here…") and the terminal's menu open this:
  // save the API key on the server, or remove it from there.
  addEventListener('click', (e) => { if (/Tap here/.test(e.target.closest?.('[data-k=tabMsg]')?.textContent) && !document.querySelector('.keyf')) globalThis.bracketKey(); });
  globalThis.bracketKey = () => {
    const d = document.body.appendChild(document.createElement('dialog'));
    d.innerHTML = '<header><h2>Lighter API key</h2><button type="button" data-x aria-label="Close">✕</button></header>'
      + '<form class="keyf"><p>Make a key on Lighter (Tools → API keys) and paste it here. It is checked with Lighter, then kept ' + (PC ? 'on this computer, encrypted so that only your Windows account can use it.' : 'on your server, encrypted so that only this device can use it.') + '</p>'
      + '<label>Account index<input name="account" inputmode="numeric" autocomplete="off" required></label>'
      + '<label>API key index<input name="keyIndex" inputmode="numeric" autocomplete="off" required></label>'
      + '<label>Private key<input name="key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>'
      + '<p class="keym" role="status"></p><div class="keyb"><button type="button" data-rm>Remove the key</button><button type="submit">Save</button></div></form>';
    const f = d.querySelector('form'), msg = d.querySelector('.keym');
    const done = (r, good) => { msg.textContent = r.ok ? good : r.msg; msg.className = `keym ${r.ok ? 'ok' : 'bad'}`; if (r.ok) f.reset(); };
    d.querySelector('[data-x]').onclick = () => d.close();
    d.onclose = () => d.remove();
    f.onsubmit = async (e) => {
      e.preventDefault(); msg.className = 'keym'; msg.textContent = 'Checking the key with Lighter…';
      done(await trade({ op: 'key', account: +f.account.value, keyIndex: +f.keyIndex.value, key: f.key.value.trim() }), 'Saved. This device can now send orders.');
    };
    d.querySelector('[data-rm]').onclick = async () => done(await trade({ op: 'forget' }), `The key is removed from ${PC ? 'this computer' : 'the server'}.`);
    d.showModal();
  };
})();
