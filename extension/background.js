// Opens the Bracket app tab, or brings it forward if it's already open: from the popup and from the Bracket app button
// on the exchange page (bridge.js). The exchange tab can stay in the background – the app drives it with a heartbeat.
const url = chrome.runtime.getURL('app.html'); // the Lighter workspace
let made; // the tab opened last: getContexts lists it only once its page has loaded, a second click must not open another
chrome.runtime.onMessage.addListener((m) => {
  // Desktop notification from rr-*.js (via bridge.js). The text is the id: several exchange tabs reporting the same event show it once.
  if (m?.notify) return void chrome.notifications.create(m.notify.title + m.notify.message,
    { type: 'basic', iconUrl: 'icons/128.png', title: m.notify.title, message: m.notify.message });
  if (m !== 'openApp') return;
  chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [url] }).then(async ([x]) => {
    const t = x ? { id: x.tabId, windowId: x.windowId } : made && await chrome.tabs.get(made).catch(() => null);
    if (!t) return void (made = (await chrome.tabs.create({ url })).id);
    chrome.tabs.update(t.id, { active: true });
    chrome.windows.update(t.windowId, { focused: true });
  });
});
