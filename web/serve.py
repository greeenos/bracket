"""Bracket as a web app (for the phone): serves the terminal and signs its orders with your Lighter API key.

Reached only through the tailnet (tailscale serve → 127.0.0.1:8250); nothing here listens on the internet.
The key is typed in the page once, checked with Lighter and written to DATA/key.json encrypted (AES-256-GCM) with a
secret that only the browser it was typed in holds. That browser sends the secret with every request (a header no other
website can make it send), so neither the server's disk nor another device on the tailnet can trade with the key.
While the service runs, an opened key stays in its memory (inside Lighter's signer library).

An order is one entry with its stop loss (and take profit), as mac/engine.js builds it. It is checked again here, signed
with Lighter's own library (lighter-python 1.3.2, the same build the Mac app uses) and sent. The one other thing it can
do to an account is move a trade's stop loss towards profit (break-even): it reads the stop from Lighter itself and
changes that order's prices, nothing else; set a market's leverage; and go flat in a market (close its position
reduce-only, then cancel its resting orders). The library's withdraw and transfer functions are never called.
DRY=1: orders are checked and signed but not sent (the self-check).
"""
import asyncio
import ctypes
import hashlib
import hmac
import json
import os
import re
import time
from pathlib import Path

from aiohttp import ClientSession, ClientTimeout, web
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

API, CHAIN = 'https://mainnet.zklighter.elliot.ai', 304
WWW, DATA, DRY = Path(os.environ.get('WWW', 'www')), Path(os.environ.get('DATA', 'data')), os.environ.get('DRY') == '1'
NO_KEY = 'Tap here to add your Lighter API key'


class Order(ctypes.Structure):  # CreateOrderTxReq of the signer library
    _fields_ = [('MarketIndex', ctypes.c_int64), ('ClientOrderIndex', ctypes.c_int64), ('BaseAmount', ctypes.c_int64), ('Price', ctypes.c_uint32),
                ('IsAsk', ctypes.c_uint8), ('Type', ctypes.c_uint8), ('TimeInForce', ctypes.c_uint8), ('ReduceOnly', ctypes.c_uint8),
                ('TriggerPrice', ctypes.c_uint32), ('OrderExpiry', ctypes.c_int64)]


class Signed(ctypes.Structure):
    _fields_ = [('txType', ctypes.c_uint8), ('txInfo', ctypes.c_void_p), ('txHash', ctypes.c_void_p), ('messageToSign', ctypes.c_void_p), ('err', ctypes.c_void_p)]


class Text(ctypes.Structure):  # StrOrErr
    _fields_ = [('str', ctypes.c_void_p), ('err', ctypes.c_void_p)]


class NewKey(ctypes.Structure):
    _fields_ = [('privateKey', ctypes.c_void_p), ('publicKey', ctypes.c_void_p), ('err', ctypes.c_void_p)]


def load(path):
    so = ctypes.CDLL(path)
    so.CreateClient.restype = so.CheckClient.restype = ctypes.c_void_p
    so.CreateClient.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int, ctypes.c_int, ctypes.c_longlong]
    so.CheckClient.argtypes = [ctypes.c_int, ctypes.c_longlong]
    so.SignCreateGroupedOrders.restype = Signed
    so.SignCreateGroupedOrders.argtypes = [ctypes.c_uint8, ctypes.POINTER(Order), ctypes.c_int, ctypes.c_longlong, ctypes.c_int, ctypes.c_int,
                                           ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_longlong, ctypes.c_int, ctypes.c_longlong]
    so.SignModifyOrder.restype = Signed  # market, order, size, price, trigger, integrator ×3, self-trade ×2, skip nonce, nonce, order version, key, account
    so.SignModifyOrder.argtypes = [ctypes.c_longlong] * 6 + [ctypes.c_int] * 2 + [ctypes.c_uint8] * 3 + [ctypes.c_longlong] * 2 + [ctypes.c_int, ctypes.c_longlong]
    so.SignUpdateLeverage.restype = Signed  # market, margin fraction (10000 / leverage), margin mode, skip nonce, nonce, key, account
    so.SignUpdateLeverage.argtypes = [ctypes.c_longlong, ctypes.c_int, ctypes.c_int, ctypes.c_uint8, ctypes.c_longlong, ctypes.c_int, ctypes.c_longlong]
    so.SignCreateOrder.restype = so.SignCancelOrder.restype = Signed  # one order (a reduce-only close); the cancel of one resting order
    so.SignCreateOrder.argtypes = [ctypes.c_longlong] * 3 + [ctypes.c_int] * 6 + [ctypes.c_longlong] * 2 + [ctypes.c_int] * 2 + [ctypes.c_uint8] * 3 + [ctypes.c_longlong, ctypes.c_int, ctypes.c_longlong]
    so.SignCancelOrder.argtypes = [ctypes.c_longlong, ctypes.c_longlong, ctypes.c_uint8, ctypes.c_longlong, ctypes.c_int, ctypes.c_longlong]
    so.CreateAuthToken.restype = Text
    so.CreateAuthToken.argtypes = [ctypes.c_longlong, ctypes.c_int, ctypes.c_longlong]
    so.GenerateAPIKey.restype = NewKey
    so.Free.argtypes = [ctypes.c_void_p]
    return so


def bracket(b):
    """The order as the page sent it, or None when it doesn't add up: whole numbers in range, a long's stop below its
    entry and its target above the stop, a short's the other way round."""
    def whole(v, top):
        return v if type(v) is int and 1 <= v <= top else None

    def leg(v):
        return v if isinstance(v, dict) and whole(v.get('trigger'), 4e9) and whole(v.get('price'), 4e9) else None
    if not isinstance(b, dict) or type(b.get('market')) is not int or not 0 <= b['market'] <= 32767 or type(b.get('isAsk')) is not bool or type(b.get('ioc')) is not bool:
        return None
    sl, tp = leg(b.get('sl')), leg(b.get('tp'))
    if not (whole(b.get('base'), 1e15) and whole(b.get('price'), 4e9) and sl) or (b.get('tp') is not None and not tp):
        return None
    s = -1 if b['isAsk'] else 1
    if s * (b['price'] - sl['trigger']) <= 0 or (tp and s * (tp['trigger'] - sl['trigger']) <= 0):
        return None
    return {'market': b['market'], 'isAsk': b['isAsk'], 'ioc': b['ioc'], 'base': b['base'], 'price': b['price'], 'sl': sl, 'tp': tp}


def leverage(m):
    """A leverage request as the page sent it: (market, whole x 1–1000, margin mode 0 cross / 1 isolated), or None."""
    ok = isinstance(m, dict) and type(m.get('market')) is int and 0 <= m['market'] <= 32767 and type(m.get('lev')) is int \
        and 1 <= m['lev'] <= 1000 and m.get('mode') in (0, 1) and type(m.get('mode')) is int
    return (m['market'], m['lev'], m['mode']) if ok else None


def flat(m):
    """A flat request: (market, close or None), close = {base: size steps, isAsk, price: worst price in ticks}; None when it doesn't add up."""
    if not isinstance(m, dict) or type(m.get('market')) is not int or not 0 <= m['market'] <= 32767:
        return None
    c = m.get('close')
    if c is None:
        return m['market'], None
    ok = isinstance(c, dict) and type(c.get('base')) is int and 1 <= c['base'] <= 1e15 and type(c.get('isAsk')) is bool and type(c.get('price')) is int and 1 <= c['price'] <= 2e9
    return (m['market'], {'base': c['base'], 'isAsk': c['isAsk'], 'price': c['price']}) if ok else None


def the_stop(orders, market):
    """The market's one resting reduce-only stop-loss order (with its trigger in price ticks), or why there is none to
    read or move. orders: Lighter's accountActiveOrders."""
    xs = [o for o in orders if o.get('market_index') == market and o.get('reduce_only') is True and str(o.get('type')).startswith('stop-loss')]
    if len(xs) != 1:
        return None, f'{len(xs)} stop loss orders on this market: move it on Lighter' if xs else ''
    try:
        o = xs[0]
        return {**o, 'ticks': round(float(o['trigger_price']) * o['base_price'] / float(o['price']))}, ''  # base_price = price in ticks
    except Exception:
        return None, 'the stop order could not be read'


def seal(secret, cred):
    """The key, readable only with the browser's secret (256 random bits, so one hash is enough to make the AES key)."""
    salt, nonce = os.urandom(16), os.urandom(12)
    box = AESGCM(hmac.digest(salt, secret.encode(), 'sha256')).encrypt(nonce, json.dumps(cred).encode(), b'bracket')
    return {'salt': salt.hex(), 'nonce': nonce.hex(), 'box': box.hex()}


def unseal(secret, f):
    try:
        return json.loads(AESGCM(hmac.digest(bytes.fromhex(f['salt']), secret.encode(), 'sha256')).decrypt(bytes.fromhex(f['nonce']), bytes.fromhex(f['box']), b'bracket'))
    except Exception:  # another browser's secret, or a damaged file
        return None


class Trader:
    def __init__(self, so, file):
        self.so, self.file = so, file
        self.cred = self.owner = self.nonce = None  # the opened key's account and key index, the hash of the secret that opened it
        self.token, self.token_until = '', 0  # Lighter's login token for reading the account's own orders, made by the signer
        self.lock = asyncio.Lock()   # one request at a time: the signer keeps one client, an order needs the next nonce

    def take(self, p):
        if not p:
            return None
        try:
            return ctypes.string_at(p).decode()
        finally:
            self.so.Free(p)

    def connect(self, c, check=True):
        """None when the key is loaded (and, with check, is the one registered for that account on Lighter); otherwise why not."""
        return (self.take(self.so.CreateClient(API.encode(), c['key'].encode(), CHAIN, c['keyIndex'], c['account']))
                or (check and self.take(self.so.CheckClient(c['keyIndex'], c['account']))) or None)

    def sign(self, o, nonce, c):
        """Entry + stop (+ target) as one transaction: the exits are reduce-only, take the size the entry filled, and one cancels the other."""
        def exit_(kind, l):
            return Order(o['market'], 0, 0, l['price'], 0 if o['isAsk'] else 1, kind, 1, 1, l['trigger'], -1)
        orders = [Order(o['market'], 0, o['base'], o['price'], 1 if o['isAsk'] else 0, 0, 0 if o['ioc'] else 1, 0, 0, 0 if o['ioc'] else -1)]
        if o['tp']:
            orders.append(exit_(5, o['tp']))  # 5 = take profit limit, 3 = stop loss limit
        orders.append(exit_(3, o['sl']))
        r = self.so.SignCreateGroupedOrders(3 if o['tp'] else 1, (Order * len(orders))(*orders), len(orders), 0, 0, 0, 0, 0, 0, nonce, c['keyIndex'], c['account'])
        err, info = self.take(r.err), self.take(r.txInfo)
        self.take(r.txHash), self.take(r.messageToSign)
        return r.txType, info, err

    def move(self, o, trigger, price, nonce, c):
        """The stop order `o` with a new trigger and limit: same order, same size."""
        r = self.so.SignModifyOrder(o['market_index'], o['order_index'], o['base_size'], price, trigger, 0, 0, 0, 0, 0, 0, nonce, 0, c['keyIndex'], c['account'])  # order version 0 = none given, as lighter-python's modify_order
        err, info = self.take(r.err), self.take(r.txInfo)
        self.take(r.txHash), self.take(r.messageToSign)
        return r.txType, info, err

    def leverage(self, market, lev, mode, nonce, c):
        """A market's leverage, as lighter-python's update_leverage (margin fraction = 10000 / leverage), margin mode kept."""
        r = self.so.SignUpdateLeverage(market, 10000 // lev, mode, 0, nonce, c['keyIndex'], c['account'])
        err, info = self.take(r.err), self.take(r.txInfo)
        self.take(r.txHash), self.take(r.messageToSign)
        return r.txType, info, err

    def signed(self, r):
        err, info = self.take(r.err), self.take(r.txInfo)
        self.take(r.txHash), self.take(r.messageToSign)
        return r.txType, info, err

    async def flat(self, market, close, http, keep=False):
        """The position closed (reduce-only IOC: it can never open or flip one), then the market's resting orders cancelled.
        If the close fails nothing is cancelled, so the stop loss stays on the position. keep: only the close, an IOC may
        fill in part and what is left must keep its stop loss."""
        c, done = self.cred, []
        if close:
            r = await self.send(lambda n: self.signed(self.so.SignCreateOrder(market, 0, close['base'], close['price'], int(close['isAsk']), 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, n, c['keyIndex'], c['account'])), http)
            if not r['ok']:
                return {'ok': False, 'msg': f"position not closed: {r['msg']}"}
            done.append('position closed')
        if keep:
            return {'ok': bool(close), 'msg': done[0] if done else 'nothing to close'}
        try:
            orders = [o for o in await self.orders(market, http) if o.get('market_index') == market]
        except Exception as e:
            return {'ok': bool(close), 'msg': ' · '.join(done + [f'orders not read: {e}'])}
        failed = []
        for o in orders:
            r = await self.send(lambda n, i=o['order_index']: self.signed(self.so.SignCancelOrder(market, i, 0, n, c['keyIndex'], c['account'])), http)
            if not r['ok']:
                failed.append(r['msg'])
        done.append(f"{len(orders) - len(failed)} of {len(orders)} orders cancelled{f' ({failed[0]})' if failed else ''}" if orders else 'no resting orders')
        return {'ok': bool(close) or not failed, 'msg': ' · '.join(done)}

    async def orders(self, market, http):
        """The account's resting orders in one market: private, so read with a 10-minute token the signer makes from the key."""
        c = self.cred
        if time.time() > self.token_until:
            r = self.so.CreateAuthToken(int(time.time()) + 600, c['keyIndex'], c['account'])
            token, err = self.take(r.str), self.take(r.err)
            if err or not token:
                raise ValueError(f'no login token ({err})')
            self.token, self.token_until = token, time.time() + 480
        path = (f"accountActiveOrders?account_index={c['account']}&market_id={market}" if market is not None
                else f"accountInactiveOrders?account_index={c['account']}&limit=100")
        async with http.get(f"{API}/api/v1/{path}", headers={'Authorization': self.token}) as r:
            j = await r.json(content_type=None)
        if j.get('code') != 200:
            raise ValueError(str(j.get('message') or f'HTTP {r.status}'))
        return j.get('orders') or []

    def unlock(self, secret):
        """Why this browser can't use the stored key, or None once it is open."""
        if not self.file.exists():
            self.cred = None
            return NO_KEY
        mine = hashlib.sha256(secret.encode()).digest()
        if self.cred and hmac.compare_digest(mine, self.owner):
            return None
        c = unseal(secret, json.loads(self.file.read_text()))
        if not c:
            return 'The key on the server was saved from another device. Tap here to save it again from this one.'
        why = self.connect(c, check=not DRY)
        if why:
            return f'Lighter refuses the stored key: {why}'
        self.cred, self.owner, self.nonce, self.token_until = {'account': c['account'], 'keyIndex': c['keyIndex']}, mine, None, 0
        return None

    async def call(self, secret, m, http):
        async with self.lock:
            op = m.get('op')
            if op == 'status':
                why = await asyncio.to_thread(self.unlock, secret)
                return {'ready': not why, 'account': None if why else self.cred['account'], 'msg': why or ''}
            if op == 'forget':
                self.file.unlink(missing_ok=True)
                self.cred = self.owner = None
                return {'ok': True, 'msg': ''}
            if op == 'key':
                c = {'account': m.get('account'), 'keyIndex': m.get('keyIndex'), 'key': m.get('key')}
                if type(c['account']) is not int or type(c['keyIndex']) is not int or not 0 <= c['keyIndex'] <= 254 or c['account'] < 0 \
                        or not isinstance(c['key'], str) or not re.fullmatch(r'(0x)?[0-9a-fA-F]{64,160}', c['key']):
                    return {'ok': False, 'msg': 'Account index and key index are numbers, the private key is the long hex text Lighter showed you'}
                self.cred = None  # the signer now holds whatever was typed: usable only after it is checked and saved
                why = await asyncio.to_thread(self.connect, c, not DRY)
                if why:
                    return {'ok': False, 'msg': f'Lighter refuses this key: {why}'}
                self.file.parent.mkdir(parents=True, exist_ok=True)
                tmp = self.file.with_suffix('.tmp')
                tmp.touch(0o600)
                tmp.write_text(json.dumps(seal(secret, c)))
                tmp.replace(self.file)
                self.cred, self.owner, self.nonce, self.token_until = {'account': c['account'], 'keyIndex': c['keyIndex']}, hashlib.sha256(secret.encode()).digest(), None, 0
                return {'ok': True, 'msg': ''}
            if op not in ('open', 'stop', 'be', 'lev', 'flat', 'exits'):
                return {'ok': False, 'msg': 'unknown request'}
            why = await asyncio.to_thread(self.unlock, secret)
            if why:
                return {'ok': False, 'msg': why}
            if op == 'exits':
                try:
                    orders = await self.orders(None, http)
                    exits = {f"{o['market_index']}:{o['order_index']}": 'SL' if o['type'].startswith('stop-loss') else 'TP'
                             for o in orders if o.get('status') == 'filled' and o['type'].startswith(('stop-loss', 'take-profit'))}
                    return {'ok': True, 'exits': exits}
                except Exception as e:
                    return {'ok': False, 'msg': str(e) or type(e).__name__}
            if op == 'open':
                o = bracket(m)
                if not o:
                    return {'ok': False, 'msg': "the order doesn't add up (prices or size), nothing was sent"}
                return await self.send(lambda nonce: self.sign(o, nonce, self.cred), http)
            if op == 'flat':
                f = flat(m)
                if not f:
                    return {'ok': False, 'msg': "the close doesn't add up, nothing was sent"}
                return await self.flat(*f, http, m.get('keep') is True)
            if op == 'lev':  # Lighter itself refuses more than the market allows or what the open position's margin can't carry
                lv = leverage(m)
                if not lv:
                    return {'ok': False, 'msg': 'leverage is a whole number from 1x, nothing was sent'}
                return await self.send(lambda nonce: self.leverage(*lv, nonce, self.cred), http)
            # stop: what the trade's stop loss is now. be: move it, towards profit only (break-even).
            if type(m.get('market')) is not int or not 0 <= m['market'] <= 32767:
                return {'ok': False, 'msg': 'unknown market'}
            try:
                o, why = the_stop(await self.orders(m['market'], http), m['market'])
            except Exception as e:
                return {'ok': False, 'msg': str(e) or type(e).__name__}
            if op == 'stop':
                return {'ok': False, 'msg': why} if why else {'ok': True, 'sl': float(o['trigger_price']) if o else None}
            trigger, price = m.get('trigger'), m.get('price')
            if not o:
                return {'ok': False, 'msg': why or 'no stop loss order on this market'}
            if not all(type(v) is int and 1 <= v <= 4e9 for v in (trigger, price)) or (price > trigger if o['is_ask'] else price < trigger):
                return {'ok': False, 'msg': "the new stop doesn't add up, nothing was sent"}
            if trigger <= o['ticks'] if o['is_ask'] else trigger >= o['ticks']:  # a long's stop is a sell: it may only go up
                return {'ok': False, 'msg': 'a stop only moves towards profit, nothing was sent'}
            return await self.send(lambda nonce: self.move(o, trigger, price, nonce, self.cred), http)

    async def send(self, sign, http):
        """One signed transaction to Lighter. sign(nonce) → (type, info, error)."""
        q = f"account_index={self.cred['account']}&api_key_index={self.cred['keyIndex']}"
        if DRY:
            _, info, err = sign(7)
            return {'ok': False, 'msg': f"self-check: {'would sign' if info and not err else err}, nothing is sent"}
        try:
            if self.nonce is None:
                async with http.get(f'{API}/api/v1/nextNonce?{q}') as r:
                    j = await r.json(content_type=None)
                if type(j.get('nonce')) is not int:
                    return {'ok': False, 'msg': f"no nonce from Lighter ({j.get('message', 'no answer')}), nothing was sent"}
                self.nonce = j['nonce']
        except Exception as e:
            return {'ok': False, 'msg': f'Lighter not reached ({type(e).__name__}), nothing was sent'}
        kind, info, err = sign(self.nonce)
        if err or not (info or '').startswith('{'):
            return {'ok': False, 'msg': f"signing failed ({err or 'no result'}), nothing was sent"}
        nonce, self.nonce = self.nonce, None  # asked again next time unless Lighter takes this one
        try:
            async with http.post(f'{API}/api/v1/sendTx', data={'tx_type': str(kind), 'tx_info': info}) as r:
                j = await r.json(content_type=None)
        except Exception:
            return {'ok': False, 'msg': 'no answer from Lighter: check there whether the order exists before sending again'}
        if r.status != 200 or j.get('code') != 200:
            return {'ok': False, 'msg': str(j.get('message') or f'HTTP {r.status}')}
        self.nonce = nonce + 1
        return {'ok': True, 'msg': j.get('tx_hash', '')}


HEADERS = {
    # Scripts only from here; the page talks to Lighter and to the order-flow collector on the tailnet.
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
                               "connect-src 'self' https://mainnet.zklighter.elliot.ai wss://mainnet.zklighter.elliot.ai https://*.ts.net:*; "
                               "frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-cache',
}


def make_app(trader):
    async def trade(req):
        secret = req.headers.get('X-Bracket-Device', '')
        # The header is what keeps other websites out: a browser lets a foreign page send it only if we allowed it, and we don't.
        if not re.fullmatch(r'[0-9a-f]{64}', secret) or req.content_type != 'application/json':
            raise web.HTTPForbidden()
        try:
            m = await req.json()
        except Exception:
            raise web.HTTPBadRequest()
        if not isinstance(m, dict):
            raise web.HTTPBadRequest()
        return web.json_response(await trader.call(secret, m, req.app['http']))

    async def headers(req, resp):
        resp.headers.update(HEADERS)

    async def http(app):
        app['http'] = ClientSession(timeout=ClientTimeout(total=10))
        yield
        await app['http'].close()

    app = web.Application(client_max_size=4096)
    app.on_response_prepare.append(headers)
    app.cleanup_ctx.append(http)
    app.add_routes([web.post('/api/trade', trade), web.get('/', lambda r: web.HTTPFound('/app.html')),
                    web.get('/health', lambda r: web.json_response({'ok': True, 'key': trader.file.exists(), 'dry': DRY})), web.static('/', WWW)])
    return app


if __name__ == '__main__':
    web.run_app(make_app(Trader(load(os.environ.get('SIGNER', '/app/signer.so')), DATA / 'key.json')), port=8250, access_log=None)
