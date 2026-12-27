// Shared by the browser tests: where the extension is, where screenshots go, which Chromium to drive.
const fs = require('node:fs');
const path = require('node:path');

const EXT = path.resolve(process.env.BRACKET_EXT || path.join(__dirname, '..', 'extension')); // BRACKET_EXT: test another copy
const DOCS = path.join(__dirname, '..', 'docs');
// BRACKET_CHROME, else Brave / Vivaldi on a Mac, else the Playwright Chromium on Windows.
const CHROME = process.env.BRACKET_CHROME
  || ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/Applications/Vivaldi.app/Contents/MacOS/Vivaldi'].find((f) => fs.existsSync(f))
  || path.join(process.env.LOCALAPPDATA || '', 'ms-playwright/chromium-1234/chrome-win64/chrome.exe');

module.exports = { EXT, DOCS, CHROME };
