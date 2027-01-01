"""Bracket for Windows 11: the terminal in a window of its own (WebView2, part of Windows), without a browser.

The pages and the order checks are the web app's (web/serve.py), served to this computer only (127.0.0.1).
- Opens after Windows Hello (face, fingerprint or PIN). Without Hello set up it opens with your Windows account alone.
- The Lighter API key is encrypted with DPAPI on top of web/serve.py's own encryption: the file opens only under the
  Windows account that saved it. Everything is in %LOCALAPPDATA%\\Bracket.
Build: sh win/build.sh. Check without Hello or any order: Bracket.exe --selftest result.json
"""
import asyncio
import ctypes
import json
import os
import socket
import sys
import tempfile
import threading
import time
from ctypes import wintypes
from pathlib import Path

import certifi

TEST = '--selftest' in sys.argv
if TEST:
    os.environ['DRY'] = '1'  # orders are checked and signed, never sent
os.environ['SSL_CERT_FILE'] = certifi.where()  # a fresh Windows may not hold Lighter's root certificate yet
# The fast stop and the break-even run in the page: a minimized or covered window must not slow its timers down.
os.environ['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = '--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows'

import serve  # noqa: E402  (reads the environment above)
import webview  # noqa: E402
from aiohttp import web  # noqa: E402
from winrt.windows.security.credentials.ui import UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability as Hello  # noqa: E402

HERE = Path(getattr(sys, '_MEIPASS', Path(__file__).parent))
DATA = Path(tempfile.mkdtemp()) if TEST else Path(os.environ['LOCALAPPDATA']) / 'Bracket'
PORT = 47825  # always the same: the workspace belongs to the page's address


class Blob(ctypes.Structure):
    _fields_ = [('size', wintypes.DWORD), ('data', ctypes.c_void_p)]


crypt, kernel, user = ctypes.WinDLL('crypt32', use_last_error=True), ctypes.WinDLL('kernel32'), ctypes.WinDLL('user32')
kernel.LocalFree.argtypes, kernel.LocalFree.restype = [ctypes.c_void_p], ctypes.c_void_p
for _f in (crypt.CryptProtectData, crypt.CryptUnprotectData):
    _f.argtypes = [ctypes.POINTER(Blob)] + [ctypes.c_void_p] * 4 + [wintypes.DWORD, ctypes.POINTER(Blob)]


def dpapi(fn, data):
    buf, out = ctypes.create_string_buffer(data, len(data)), Blob()
    if not fn(ctypes.byref(Blob(len(data), ctypes.addressof(buf))), None, None, None, None, 1, ctypes.byref(out)):  # 1 = never ask the user
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(out.data, out.size)
    finally:
        kernel.LocalFree(out.data)


_seal, _unseal = serve.seal, serve.unseal


def seal(secret, cred):
    return {'dpapi': dpapi(crypt.CryptProtectData, json.dumps(_seal(secret, cred)).encode()).hex()}


def unseal(secret, f):
    try:
        return _unseal(secret, json.loads(dpapi(crypt.CryptUnprotectData, bytes.fromhex(f['dpapi']))))
    except Exception:  # another Windows account, or a damaged file
        return None


serve.seal, serve.unseal = seal, unseal


def box(text, flags):
    return user.MessageBoxW(None, text, 'Bracket', flags | 0x10000)  # in front of the other windows


async def unlocked():
    state = await UserConsentVerifier.check_availability_async()
    if state in (Hello.DEVICE_NOT_PRESENT, Hello.NOT_CONFIGURED_FOR_USER, Hello.DISABLED_BY_POLICY):
        return True  # no Hello on this computer
    return await UserConsentVerifier.request_verification_async('Unlock Bracket') == UserConsentVerificationResult.VERIFIED


def run_server(app, sock, up):
    async def go():
        runner = web.AppRunner(app, access_log=None)
        await runner.setup()
        await web.SockSite(runner, sock).start()
        up.set()
        await asyncio.Event().wait()
    asyncio.run(go())


class Api:  # all a page can ask of the window
    def fullscreen(self):
        window.toggle_fullscreen()


def selftest(so):
    """Hello can be asked, the key file opens again and isn't readable, a sample order signs, the page runs, and its
    timers keep their pace while the window is minimized (BRACKET_TEST_HIDDEN = seconds). Nothing is sent."""
    out = {}
    try:
        async def state():
            return await UserConsentVerifier.check_availability_async()
        out['hello'] = asyncio.run(state()).name
        file, secret = DATA / 'test-key.json', 'a' * 64
        made, t = so.GenerateAPIKey(), serve.Trader(so, file)
        key = t.take(made.privateKey)

        async def keys():
            saved = await t.call(secret, {'op': 'key', 'account': 1, 'keyIndex': 4, 'key': key}, None)
            again = serve.Trader(so, file)
            order = {'op': 'open', 'market': 1, 'isAsk': False, 'base': 460, 'price': 469500, 'ioc': False, 'sl': {'trigger': 465000, 'price': 460350}, 'tp': None}
            return [saved['ok'], key not in file.read_text() and 'salt' not in file.read_text(), (await again.call(secret, order, None))['msg'],
                    (await serve.Trader(so, file).call('b' * 64, order, None))['ok']]
        out['key'] = asyncio.run(keys())
        probe = ("JSON.stringify({ title: document.title, panes: document.querySelectorAll('.pane').length, markets: Object.keys(markets).length, desk: !!globalThis.bracketPC,"
                 " trade: document.querySelector('[data-k=tabMsg]')?.textContent, api: !!globalThis.pywebview?.api?.fullscreen })")
        for _ in range(40):
            time.sleep(1)
            out['page'] = json.loads(window.run_js(probe) or '{}')
            if out['page'].get('markets') and out['page'].get('trade') and out['page'].get('api'):
                break
        time.sleep(8)  # a picture can be taken here
        secs = int(os.environ.get('BRACKET_TEST_HIDDEN', 10))
        window.minimize()
        window.run_js('globalThis.__n = 0; setInterval(() => __n++, 500); 0')
        time.sleep(max(0, secs - 20))
        n, at = int(window.run_js('String(__n)')), time.time()
        time.sleep(min(secs, 20))
        out['hiddenTicksPerSecond'] = round((int(window.run_js('String(__n)')) - n) / (time.time() - at), 2)
        out['ok'] = (out['key'] == [True, True, 'self-check: would sign, nothing is sent', False] and out['page'].get('panes') == 1 and out['page']['desk']
                     and out['page']['api'] and 'Tap here' in (out['page'].get('trade') or '') and out['hiddenTicksPerSecond'] > 1.8)
    except Exception as e:
        out.update(ok=False, error=repr(e))
    Path(sys.argv[sys.argv.index('--selftest') + 1]).write_text(json.dumps(out, indent=1))
    window.destroy()


if __name__ == '__main__':
    sock = socket.socket()
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
    try:
        sock.bind(('127.0.0.1', PORT))
    except OSError:
        box('Bracket is already open.', 0x40)
        sys.exit(1)
    while not TEST and not asyncio.run(unlocked()):
        if box('Bracket is locked. Unlock it with Windows Hello.', 0x35) != 4:  # Retry / Cancel
            sys.exit(0)
    DATA.mkdir(parents=True, exist_ok=True)
    so, serve.WWW, up = serve.load(str(HERE / 'lighter-signer-windows-amd64.dll')), HERE / 'www', threading.Event()
    threading.Thread(target=run_server, args=(serve.make_app(serve.Trader(so, DATA / 'key.json')), sock, up), daemon=True).start()
    up.wait(10)
    webview.settings['ALLOW_DOWNLOADS'] = True  # a saved chart
    window = webview.create_window('Bracket', f'http://127.0.0.1:{PORT}/app.html', js_api=Api(), width=1440, height=900, min_size=(900, 600), background_color='#0f0f0f')
    webview.start(selftest if TEST else None, (so,) if TEST else None, gui='edgechromium', private_mode=False, storage_path=str(DATA / 'webview'))
