"""Self-check of web/serve.py: run in its own image with DRY=1 (python test_serve.py). Nothing is sent to Lighter."""
import asyncio
import json
import os
import tempfile
from pathlib import Path

os.environ['DRY'] = '1'
import serve  # noqa: E402
from aiohttp.test_utils import TestClient, TestServer  # noqa: E402

LONG = {'market': 1, 'isAsk': False, 'base': 460, 'price': 469500, 'ioc': False, 'sl': {'trigger': 465000, 'price': 460350}, 'tp': {'trigger': 478500, 'price': 473715}}
assert serve.bracket(LONG) and serve.bracket({**LONG, 'tp': None})
for bad in ({**LONG, 'sl': {'trigger': 471000, 'price': 466290}},                 # a long with its stop above the entry
            {**LONG, 'isAsk': True}, {**LONG, 'tp': {'trigger': 460000, 'price': 455400}},  # a short with a long's stop; a target below the stop
            {**LONG, 'base': 0}, {**LONG, 'base': 1.5}, {**LONG, 'price': '469500'}, {**LONG, 'market': 40000}, {**LONG, 'ioc': 1}, {**LONG, 'tp': {}}, None, []):
    assert serve.bracket(bad) is None, bad

assert serve.leverage({'market': 1, 'lev': 20, 'mode': 0}) == (1, 20, 0) and serve.leverage({'market': 0, 'lev': 1, 'mode': 1}) == (0, 1, 1)
for bad in ({'market': 1, 'lev': 0, 'mode': 0}, {'market': 1, 'lev': 2.5, 'mode': 0}, {'market': 1, 'lev': 1001, 'mode': 0}, {'market': 1, 'lev': '20', 'mode': 0},
            {'market': 1, 'lev': 20, 'mode': 2}, {'market': 1, 'lev': 20, 'mode': True}, {'market': 1, 'lev': 20}, {'market': -1, 'lev': 20, 'mode': 0}, None):
    assert serve.leverage(bad) is None, bad

assert serve.flat({'market': 1}) == (1, None) and serve.flat({'market': 1, 'close': {'base': 10, 'isAsk': True, 'price': 460000}}) == (1, {'base': 10, 'isAsk': True, 'price': 460000})
for bad in ({'market': 1, 'close': {'base': 0, 'isAsk': True, 'price': 1}}, {'market': 1, 'close': {'base': 1, 'isAsk': 1, 'price': 1}}, {'market': 1, 'close': {'base': 1, 'isAsk': True, 'price': 3e9}},
            {'market': 1, 'close': 5}, {'market': 'x'}, None):
    assert serve.flat(bad) is None, bad

A, B = 'a' * 64, 'b' * 64
box = serve.seal(A, {'account': 1, 'keyIndex': 4, 'key': 'secret-key'})
assert serve.unseal(A, box)['key'] == 'secret-key' and serve.unseal(B, box) is None and 'secret-key' not in json.dumps(box)
assert serve.unseal(A, {**box, 'box': box['box'][:-2] + '00'}) is None  # a changed file doesn't open


async def main():
    so = serve.load(os.environ.get('SIGNER', '/app/signer.so'))
    made = so.GenerateAPIKey()  # a key pair made on the spot: registered nowhere, so it could not trade even if it were sent
    file = Path(tempfile.mkdtemp()) / 'key.json'
    t = serve.Trader(so, file)
    key = t.take(made.privateKey)
    t.take(made.publicKey)
    www = Path(tempfile.mkdtemp())
    (www / 'app.html').write_text('<!doctype html>hi')
    serve.WWW = www
    async with TestClient(TestServer(serve.make_app(t))) as c:
        async def ask(m, secret=A, **kw):
            r = await c.post('/api/trade', json=m, headers={'X-Bracket-Device': secret} if secret else {}, **kw)
            return r.status, (await r.json() if r.status == 200 else None)
        r = await c.get('/app.html')
        assert r.status == 200 and "script-src" not in r.headers['Content-Security-Policy'] and "default-src 'self'" in r.headers['Content-Security-Policy']
        assert (await c.get('/', allow_redirects=False)).status == 302 and (await c.get('/../serve.py')).status in (403, 404)
        assert (await ask({'op': 'status'}, secret=None))[0] == 403 and (await ask({'op': 'status'}, secret='short'))[0] == 403  # no secret, no answer
        assert (await c.post('/api/trade', data='{"op":"status"}', headers={'X-Bracket-Device': A, 'Content-Type': 'text/plain'})).status == 403  # what a foreign page could send
        assert (await ask({'op': 'status'}))[1] == {'ready': False, 'account': None, 'msg': serve.NO_KEY}
        assert (await ask({'op': 'open', **LONG}))[1]['ok'] is False and not file.exists()
        for bad in ({'account': 'x', 'keyIndex': 4, 'key': key}, {'account': 1, 'keyIndex': 999, 'key': key}, {'account': 1, 'keyIndex': 4, 'key': 'not hex'}):
            assert (await ask({'op': 'key', **bad}))[1]['ok'] is False and not file.exists()
        assert (await ask({'op': 'key', 'account': 1, 'keyIndex': 4, 'key': key}))[1] == {'ok': True, 'msg': ''}
        assert key not in file.read_text() and (os.name == 'nt' or oct(file.stat().st_mode)[-3:] == '600')
        assert (await ask({'op': 'status'}))[1] == {'ready': True, 'account': 1, 'msg': ''}
        assert (await ask({'op': 'open', **LONG}))[1]['msg'] == 'self-check: would sign, nothing is sent'
        assert "doesn't add up" in (await ask({'op': 'open', **LONG, 'isAsk': True}))[1]['msg']
        # leverage: signed with the market's margin mode kept, refused when it doesn't add up or from another device
        assert (await ask({'op': 'lev', 'market': 1, 'lev': 25, 'mode': 0}))[1]['msg'] == 'self-check: would sign, nothing is sent'
        assert 'whole number' in (await ask({'op': 'lev', 'market': 1, 'lev': 0, 'mode': 0}))[1]['msg'] and 'another device' in (await ask({'op': 'lev', 'market': 1, 'lev': 25, 'mode': 0}, secret=B))[1]['msg']
        _, info, err = t.leverage(1, 25, 1, 7, t.cred)
        assert not err and json.loads(info)['InitialMarginFraction'] == 400 and json.loads(info)['MarginMode'] == 1, info
        # break-even: the stop is read from Lighter's own list (played here), and moves only towards profit
        async def held(market, http):
            return book
        t.orders = held
        sl = {'market_index': 1, 'order_index': 9001, 'type': 'stop-loss-limit', 'reduce_only': True, 'is_ask': True, 'trigger_price': '46765.0', 'price': '46297.3', 'base_price': 462973, 'base_size': 0, 'order_version': 2}
        book = [{**sl, 'status': 'filled'}, {**sl, 'order_index': 9002, 'status': 'canceled-oco'},
                {**sl, 'order_index': 9003, 'status': 'filled', 'type': 'take-profit-limit'}]
        assert (await ask({'op': 'exits'}))[1] == {'ok': True, 'exits': {'1:9001': 'SL', '1:9003': 'TP'}}
        assert not (await ask({'op': 'exits'}, secret=B))[1]['ok']
        book = [sl, {**sl, 'order_index': 9002, 'type': 'take-profit-limit', 'trigger_price': '47470.0'}, {**sl, 'order_index': 9003, 'market_index': 0}, {**sl, 'order_index': 9004, 'type': 'limit', 'reduce_only': False}]
        assert serve.the_stop(book, 1)[0]['ticks'] == 467650 and serve.the_stop(book, 5) == (None, '')
        assert (await ask({'op': 'stop', 'market': 1}))[1] == {'ok': True, 'sl': 46765.0} and (await ask({'op': 'stop', 'market': 5}))[1] == {'ok': True, 'sl': None}
        assert (await ask({'op': 'be', 'market': 1, 'trigger': 470235, 'price': 465533}))[1]['msg'] == 'self-check: would sign, nothing is sent'
        for bad, why in (({'trigger': 467650, 'price': 462973}, 'towards profit'), ({'trigger': 460000, 'price': 455400}, 'towards profit'),  # where it is, and further from the entry
                         ({'trigger': 470235, 'price': 474937}, "doesn't add up"), ({'trigger': 470235.5, 'price': 465533}, "doesn't add up"), ({'trigger': 470235}, "doesn't add up")):
            assert why in (await ask({'op': 'be', 'market': 1, **bad}))[1]['msg'], bad
        assert 'no stop loss' in (await ask({'op': 'be', 'market': 5, 'trigger': 470235, 'price': 465533}))[1]['msg']
        book = [sl, {**sl, 'order_index': 9005}]  # two stops: which one is the trade's isn't ours to guess
        assert '2 stop loss orders' in (await ask({'op': 'be', 'market': 1, 'trigger': 470235, 'price': 465533}))[1]['msg'] and '2 stop' in (await ask({'op': 'stop', 'market': 1}))[1]['msg']
        short = {**sl, 'is_ask': False, 'trigger_price': '47235.0', 'price': '47707.4', 'base_price': 477074}
        book = [short]  # a short's stop is a buy: it may only go down
        assert 'would sign' in (await ask({'op': 'be', 'market': 1, 'trigger': 469765, 'price': 474463}))[1]['msg'] and 'towards profit' in (await ask({'op': 'be', 'market': 1, 'trigger': 472400, 'price': 477124}))[1]['msg']
        # flat: the close is a reduce-only IOC order; when it isn't taken (here: dry) nothing is cancelled
        assert (await ask({'op': 'flat', 'market': 1, 'close': {'base': 10, 'isAsk': True, 'price': 460000}}))[1]['msg'] == 'position not closed: self-check: would sign, nothing is sent'
        assert (await ask({'op': 'flat', 'market': 1, 'keep': True}))[1] == {'ok': False, 'msg': 'nothing to close'}  # keep: no order is ever cancelled
        assert (await ask({'op': 'flat', 'market': 1}))[1]['msg'] == '0 of 1 orders cancelled (self-check: would sign, nothing is sent)'
        assert "doesn't add up" in (await ask({'op': 'flat', 'market': 1, 'close': {'base': 0, 'isAsk': True, 'price': 1}}))[1]['msg']
        info = json.loads(t.signed(so.SignCreateOrder(1, 0, 10, 460000, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 7, 4, 1))[1])
        assert [info[k] for k in ('MarketIndex', 'BaseAmount', 'Price', 'IsAsk', 'Type', 'TimeInForce', 'ReduceOnly')] == [1, 10, 460000, 1, 0, 0, 1], info
        assert json.loads(t.signed(so.SignCancelOrder(1, 9001, 0, 7, 4, 1))[1])['Index'] == 9001
        assert 'another device' in (await ask({'op': 'be', 'market': 1, 'trigger': 469765, 'price': 474463}, secret=B))[1]['msg'] and 'another device' in (await ask({'op': 'stop', 'market': 1}, secret=B))[1]['msg']
        token = so.CreateAuthToken(int(__import__('time').time()) + 600, 4, 1)
        assert len(t.take(token.str) or '') > 20 and not t.take(token.err)  # the signer makes a login token from the key
        # another device: not ready, can't trade, and the first one still can
        other = (await ask({'op': 'status'}, secret=B))[1]
        assert other['ready'] is False and 'another device' in other['msg'] and 'another device' in (await ask({'op': 'open', **LONG}, secret=B))[1]['msg']
        assert (await ask({'op': 'open', **LONG}))[1]['msg'].startswith('self-check: would sign')
        # after a restart only the file is left: the right secret opens it, the wrong one doesn't
        t2 = serve.Trader(so, file)
        assert (await t2.call(B, {'op': 'open', **LONG}, None))['ok'] is False and t2.cred is None
        assert (await t2.call(A, {'op': 'status'}, None))['ready'] is True
        assert (await ask({'op': 'forget'}, secret=B))[1]['ok'] and not file.exists() and (await ask({'op': 'open', **LONG}))[1]['msg'] == serve.NO_KEY
    print('ok: order checks, sealed key (other secret, changed file), no secret → 403, key save + status + dry order, leverage, flat, break-even (read, move, refusals), other device refused, restart, forget')

asyncio.run(main())
