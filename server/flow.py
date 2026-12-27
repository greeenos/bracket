"""Lighter order-flow collector for Bracket.

Keeps one WebSocket to Lighter's public stream and records, per market, at 1-minute granularity:
  heat  – the order book within ±BAND of the mid, summed per price row (~0.01 % of the price), sampled every SAMPLE s;
          a minute keeps the biggest size each row showed (bid and ask separately)
  fp    – footprint: traded size per price row and minute, buyer- and seller-initiated
  liq   – every liquidation (not aggregated: they're rare and the exact price / size matter)
  big   – big taker orders: the fills of one instant and side are one order; kept from 5 times the average order
  pull  – pulled liquidity: a wall (a price row of 3 times the book's average row or more) that lost half of its size
          with too few trades there to explain it
  cnt   – trades per minute
  oi    – open interest (USD) of every Lighter market at the end of each minute
big, pull and cnt follow the same rules as the workspace's own live layers (extension/orderflow.js: tape, track).
Written as Parquet on the data disk, one folder per kind and day (parts every FLUSH s, merged into one file per day
once the day is over). A small HTTP API serves it to the Bracket workspace over the tailnet (CORS open, read only).
"""
import asyncio
import datetime as dt
import json
import logging
import math
import os
import pathlib
import threading
import time

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq
import websockets
from aiohttp import ClientSession, web

API = 'https://mainnet.zklighter.elliot.ai/api/v1'
WS = 'wss://mainnet.zklighter.elliot.ai/stream'
DATA = pathlib.Path(os.environ.get('DATA', '/data'))
MARKETS = [s.strip().upper() for s in os.environ.get('MARKETS', '').split(',') if s.strip()]
TOP = int(os.environ.get('TOP', '12'))       # without MARKETS: the TOP perps by 24 h volume (+ BTC, ETH, SOL)
BAND = float(os.environ.get('BAND', '0.03'))  # book kept within ±3 % of the mid
SAMPLE = float(os.environ.get('SAMPLE', '5'))
FLUSH = int(os.environ.get('FLUSH', '600'))
PORT = int(os.environ.get('PORT', '8240'))

log = logging.getLogger('flow')
SCHEMA = {
    'heat': pa.schema([('t', pa.int64()), ('m', pa.string()), ('p', pa.float64()), ('b', pa.float32()), ('a', pa.float32())]),
    'fp': pa.schema([('t', pa.int64()), ('m', pa.string()), ('p', pa.float64()), ('buy', pa.float32()), ('sell', pa.float32()), ('n', pa.float32())]),  # n: trades (null in files from before this column)
    'liq': pa.schema([('ts', pa.int64()), ('m', pa.string()), ('p', pa.float64()), ('size', pa.float32()), ('usd', pa.float32()), ('buy', pa.bool_())]),
    'big': pa.schema([('ts', pa.int64()), ('m', pa.string()), ('p', pa.float64()), ('usd', pa.float32()), ('buy', pa.bool_()), ('x', pa.float32())]),
    'pull': pa.schema([('ts', pa.int64()), ('m', pa.string()), ('p', pa.float64()), ('usd', pa.float32()), ('buy', pa.bool_()), ('x', pa.float32()), ('age', pa.float32())]),
    'cnt': pa.schema([('ts', pa.int64()), ('m', pa.string()), ('n', pa.int32())]),
    'oi': pa.schema([('t', pa.int64()), ('m', pa.string()), ('oi', pa.float64())]),
}
EVENTS = ('liq', 'big', 'pull', 'cnt')  # rows with their own time in ms (`ts`); the others are per minute (`t`, seconds)


def nice(x):
    p = 10 ** math.floor(math.log10(x))
    r = x / p
    return (1 if r <= 1 else 2 if r <= 2 else 2.5 if r <= 2.5 else 5 if r <= 5 else 10) * p


class Market:
    def __init__(self, sym, mid, dec):
        self.sym, self.id, self.dec = sym, mid, dec
        self.asks, self.bids = {}, {}
        self.step = 0.0
        self.heat = {}   # minute -> {row: [bid, ask]}
        self.fp = {}     # minute -> {row: [buy, sell, trades]}
        self.book_at = 0.0
        self.cnt = {}    # minute -> trades
        self.ord, self.n_ord, self.avg = None, 0, 0.0  # the taker order being filled, how many were seen, their average USD
        self.walls = {}  # row -> the wall resting there
        self.seen = 0    # the newest trade timestamp (ms) handled: history after a reconnect is handled past it

    def row(self, p):
        return round(p / self.step)

    def set_step(self, mid):
        if not self.step and mid > 0:  # same rule as the workspace (orderflow.js): ~0.01 % on a round number, ≥ the tick
            self.step = max(10 ** -self.dec, nice(mid * 1e-4))

    def sample(self, now):
        if not self.bids or not self.asks:
            return
        mid = (max(self.bids) + min(self.asks)) / 2
        self.set_step(mid)
        lo, hi, t = mid * (1 - BAND), mid * (1 + BAND), int(now // 60 * 60)
        col = self.heat.setdefault(t, {})
        near = {}  # both sides within ±2 %, as the workspace samples it: what walls are measured against
        for i, side in ((0, self.bids), (1, self.asks)):
            tmp = {}
            for p, s in side.items():
                if lo <= p <= hi:
                    k = self.row(p)
                    tmp[k] = tmp.get(k, 0.0) + s
                    if abs(p - mid) <= mid * 0.02:
                        near[k] = near.get(k, 0.0) + s
            for k, s in tmp.items():
                c = col.setdefault(k, [0.0, 0.0])
                if s > c[i]:
                    c[i] = s
        return self.track(near, mid, now) if near else []

    def track(self, tmp, mid, now):
        """Walls and the pulled ones (rows for `pull`). A wall that lost half of its size is judged one sample later:
        the trades that ate it can arrive after the book. A wall that grew starts over."""
        avg, out = sum(tmp.values()) / len(tmp), []
        for k, s in tmp.items():
            if s >= avg * 3 and k not in self.walls:
                self.walls[k] = {'p': k * self.step, 'bid': k * self.step < mid, 'size': s, 'x': s / avg, 'from': now, 'eaten': 0.0, 'low': 0}
        for k, wl in list(self.walls.items()):
            s = tmp.get(k, 0.0)
            if s >= wl['size'] * 0.5:
                wl['low'] = 0
                if s > wl['size']:
                    wl.update(size=s, x=max(wl['x'], s / avg), eaten=0.0)
                continue
            wl['low'] += 1
            if wl['low'] < 2:
                continue
            del self.walls[k]
            gone = wl['size'] - s
            if abs(wl['p'] - mid) < mid * 0.019 and wl['eaten'] < gone * 0.3:  # out of the ±2 % it only left the view
                out.append({'ts': int(now * 1000), 'm': self.sym, 'p': round(wl['p'], 10), 'usd': gone * wl['p'], 'buy': wl['bid'],
                            'x': wl['x'], 'age': now - wl['from']})
        return out

    def tape(self, ts, p, size, usd, buy, liq):
        """One trade: counted in its minute, taken off the wall it hit, added to its taker order. Returns that order
        the moment it becomes a big one (5 times the average of the last ~500, after the first 20); it keeps growing in place."""
        t = ts // 60000 * 60
        self.cnt[t] = self.cnt.get(t, 0) + 1
        wl = self.walls.get(self.row(p))
        if wl:
            wl['eaten'] += size
        if liq:  # liquidations have their own rows
            return None
        o = self.ord
        if o and o['ts'] == ts and o['buy'] == buy:
            o['p'] = (o['p'] * o['usd'] + p * usd) / (o['usd'] + usd)
            o['usd'] += usd
        else:
            if o:
                self.n_ord += 1
                self.avg += (o['usd'] - self.avg) / min(self.n_ord, 500)
            o = self.ord = {'ts': ts, 'm': self.sym, 'p': p, 'usd': usd, 'buy': buy, 'x': 0.0}
        if self.n_ord < 20 or o['usd'] < self.avg * 5:
            return None
        new, o['x'] = not o['x'], o['usd'] / self.avg
        return o if new else None


class Collector:
    def __init__(self):
        self.mk = {}        # sym -> Market
        self.by_id = {}
        self.buf = {k: [] for k in SCHEMA}  # finished rows (dicts of columns) not yet on disk
        self.writing = {k: {} for k in SCHEMA}  # day -> rows being written: still readable until they're on disk
        self.lock = {k: threading.Lock() for k in SCHEMA}  # rows move between memory, parts and the day file under it
        self.oi = {}        # sym -> the latest open interest (USD), every market
        self.oi_min = 0     # the minute whose end was last written
        self.msgs = 0
        self.last_msg = 0.0
        self.started = time.time()

    async def load_markets(self):
        async with ClientSession() as s, s.get(f'{API}/orderBookDetails') as r:
            d = await r.json()
        perps = [x for x in d.get('order_book_details', []) if x.get('market_type') == 'perp' and x.get('status') == 'active']
        if MARKETS:
            want = set(MARKETS)
        else:
            top = sorted(perps, key=lambda x: -float(x.get('daily_quote_token_volume') or 0))[:TOP]
            want = {x['symbol'] for x in top} | {'BTC', 'ETH', 'SOL'}
        for x in perps:
            if x['symbol'] in want and x['symbol'] not in self.mk:
                m = Market(x['symbol'], x['market_id'], int(x['price_decimals']))
                self.mk[m.sym], self.by_id[m.id] = m, m
        log.info('markets: %s', ', '.join(sorted(self.mk)))

    # ---- stream ----
    async def stream(self):
        while True:
            try:
                # websockets' own pings: a dead connection raises within ~40 s instead of waiting forever
                async with websockets.connect(WS, max_size=None, ping_interval=20, ping_timeout=20, open_timeout=20) as ws:
                    await ws.send(json.dumps({'type': 'subscribe', 'channel': 'market_stats/all'}))
                    for m in self.mk.values():
                        m.asks.clear(); m.bids.clear()
                        await ws.send(json.dumps({'type': 'subscribe', 'channel': f'order_book/{m.id}'}))
                        await ws.send(json.dumps({'type': 'subscribe', 'channel': f'trade/{m.id}'}))
                    ping = asyncio.create_task(self.pinger(ws))
                    resync = time.time() + 1800
                    try:
                        async for raw in ws:
                            self.on_message(json.loads(raw))
                            if time.time() > resync:  # a fresh snapshot now and then, so a missed delta can't linger
                                break
                    finally:
                        ping.cancel()
                if time.time() < resync:  # the server closed it: don't hammer it
                    await asyncio.sleep(2)
            except Exception as e:  # deployments drop connections: reconnect and resubscribe
                log.warning('stream: %s', e)
                await asyncio.sleep(2)

    async def pinger(self, ws):
        while True:
            await asyncio.sleep(60)
            await ws.send('{"type":"ping"}')

    def on_message(self, msg):
        ch = msg.get('channel') or ''
        kind, _, mid = ch.partition(':')
        if kind == 'market_stats':  # every market at once, only what changed
            for x in (msg.get('market_stats') or {}).values():
                if x.get('symbol') and x.get('open_interest_usd') is not None:
                    self.oi[x['symbol']] = float(x['open_interest_usd'])
            self.last_msg = time.time()
            return
        m = self.by_id.get(int(mid)) if mid.isdigit() else None
        if not m:
            return
        self.msgs += 1
        self.last_msg = time.time()
        if kind == 'order_book':
            ob = msg.get('order_book') or {}
            if msg.get('type') == 'subscribed/order_book':
                m.asks.clear(); m.bids.clear()
            for side, book in (('asks', m.asks), ('bids', m.bids)):
                for lv in ob.get(side) or []:
                    p, s = float(lv['price']), float(lv['size'])
                    if s > 0:
                        book[p] = s
                    else:
                        book.pop(p, None)
            m.book_at = time.time()
        elif kind == 'trade':
            # recent history comes with every (re)subscribe: skipped after a start, past the last trade seen after a reconnect
            cut = m.seen if msg.get('type') == 'subscribed/trade' else -1
            old = lambda x: cut >= 0 and (not cut or int(x['timestamp']) <= cut)
            for x in msg.get('liquidation_trades') or []:
                if not old(x):
                    m.seen = max(m.seen, int(x['timestamp']))
                    self.add_liq(m, x)
                    if m.step:
                        m.tape(int(x['timestamp']), float(x['price']), float(x['size']), 0.0, bool(x.get('is_maker_ask')), True)
            for x in msg.get('trades') or []:
                if old(x):
                    continue
                m.seen = max(m.seen, int(x['timestamp']))
                liq = x.get('type') == 'liquidation'
                if liq:
                    self.add_liq(m, x)
                if not m.step:
                    continue
                p, s, ts, buy = float(x['price']), float(x['size']), int(x['timestamp']), bool(x.get('is_maker_ask'))
                c = m.fp.setdefault(ts // 60000 * 60, {}).setdefault(m.row(p), [0.0, 0.0, 0])
                c[0 if buy else 1] += s  # the taker bought when the resting (maker) side was the ask
                c[2] += 1
                big = m.tape(ts, p, s, float(x.get('usd_amount') or p * s), buy, liq)
                if big:
                    self.buf['big'].append(big)

    def add_liq(self, m, x):
        self.buf['liq'].append({'ts': int(x['timestamp']), 'm': m.sym, 'p': float(x['price']), 'size': float(x['size']),
                                'usd': float(x.get('usd_amount') or 0), 'buy': bool(x.get('is_maker_ask'))})

    # ---- 1-minute rows ----
    async def sampler(self):
        while True:
            now = time.time()
            for m in self.mk.values():
                if now - m.book_at < 30:
                    self.buf['pull'].extend(m.sample(now) or [])  # not +=: that stores back a list flush() may have just taken
            self.close_minutes(now)
            await asyncio.sleep(SAMPLE - (time.time() % SAMPLE))

    def close_minutes(self, now, every=False):
        cur = int(now // 60 * 60)
        for m in self.mk.values():
            for t in [t for t in m.heat if t < cur or every]:
                for k, (b, a) in m.heat.pop(t).items():
                    self.buf['heat'].append({'t': t, 'm': m.sym, 'p': round(k * m.step, 10), 'b': b, 'a': a})
            for t in [t for t in m.fp if t < cur or every]:
                for k, (buy, sell, n) in m.fp.pop(t).items():
                    self.buf['fp'].append({'t': t, 'm': m.sym, 'p': round(k * m.step, 10), 'buy': buy, 'sell': sell, 'n': n})
            for t in [t for t in m.cnt if t < cur or every]:
                self.buf['cnt'].append({'ts': t * 1000, 'm': m.sym, 'n': m.cnt.pop(t)})
        if cur != self.oi_min:  # a minute just ended: what every market's open interest was then
            if self.oi_min:
                self.buf['oi'].extend({'t': cur - 60, 'm': sym, 'oi': v} for sym, v in self.oi.items())
            self.oi_min = cur

    # ---- disk ----
    def flush(self):
        for kind in SCHEMA:
            key = 'ts' if kind in EVENTS else 't'
            by_day = self.writing[kind]
            with self.lock[kind]:
                rows, self.buf[kind] = self.buf[kind], []
                for r in rows:
                    day = dt.datetime.fromtimestamp(r[key] / (1000 if kind in EVENTS else 1), dt.UTC).strftime('%Y-%m-%d')
                    by_day.setdefault(day, []).append(r)
            for day in list(by_day):
                with self.lock[kind]:  # a reader sees the rows either in memory or on disk, never both or neither
                    try:
                        d = DATA / kind / day
                        d.mkdir(parents=True, exist_ok=True)
                        tbl = pa.Table.from_pylist(by_day[day], schema=SCHEMA[kind])
                        pq.write_table(tbl, d / f'{int(time.time() * 1000)}.parquet', compression='zstd')
                        del by_day[day]
                    except Exception:  # disk full or the like: the unwritten rows go back for the next flush
                        self.buf[kind][:0] = [r for x in by_day.values() for r in x]
                        by_day.clear()
                        raise
        self.compact()

    def compact(self):
        """A finished day (UTC) becomes one file: kind/YYYY-MM-DD.parquet."""
        today = dt.datetime.now(dt.UTC).strftime('%Y-%m-%d')
        for kind in SCHEMA:
            base = DATA / kind
            if not base.exists():
                continue
            for d in base.iterdir():
                if not d.is_dir() or d.name >= today:
                    continue
                parts = sorted(d.glob('*.parquet'))
                out, tmp = base / f'{d.name}.parquet', base / f'{d.name}.tmp'
                files = parts + ([out] if out.exists() else [])
                if files:  # one market at a time: a whole day of every market doesn't fit in the container's memory
                    syms = sorted({s for f in files for s in pq.read_table(f, columns=['m'])['m'].unique().to_pylist()})
                    with pq.ParquetWriter(tmp, SCHEMA[kind], compression='zstd') as w:
                        for sym in syms:
                            tbl = pa.concat_tables([fit(pq.read_table(f, filters=[('m', '=', sym)]), kind) for f in files])
                            w.write_table(tbl.sort_by('ts' if kind in EVENTS else 't'), row_group_size=200_000)
                with self.lock[kind]:
                    if files:
                        tmp.replace(out)
                    for p in parts:
                        p.unlink()
                    d.rmdir()
                log.info('compacted %s/%s', kind, d.name)

    async def flusher(self):
        while True:
            await asyncio.sleep(FLUSH)
            try:
                await asyncio.to_thread(self.flush)
            except Exception:
                log.exception('flush')

    # ---- reading ----
    def read_days(self, kind, sym, t0, t1):
        """Rows of one market in [t0, t1) (seconds; EVENTS by their ms timestamp), one table per UTC day (its files and its rows still in memory), then the minutes in progress."""
        key = 'ts' if kind in EVENTS else 't'
        k0, k1 = (t0 * 1000, t1 * 1000) if kind in EVENTS else (t0, t1)
        day = dt.datetime.fromtimestamp(t0, dt.UTC).date()
        while day <= dt.datetime.fromtimestamp(t1, dt.UTC).date():
            name = day.isoformat()
            with self.lock[kind]:  # flush / compaction can't delete or add a file, or move rows, while this day is read
                files = [DATA / kind / f'{name}.parquet'] + sorted((DATA / kind / name).glob('*.parquet'))
                tables = [fit(pq.read_table(f, filters=[('m', '=', sym), (key, '>=', k0), (key, '<', k1)]), kind) for f in files if f.exists()]
                lo = int(dt.datetime.combine(day, dt.time(), dt.UTC).timestamp()) * (1000 if kind in EVENTS else 1)
                lo, hi = max(k0, lo), min(k1, lo + 86400 * (1000 if kind in EVENTS else 1))
                mem = [r for r in [*self.writing[kind].get(name, ()), *self.buf[kind]] if r['m'] == sym and lo <= r[key] < hi]
            if mem:
                tables.append(pa.Table.from_pylist(mem, schema=SCHEMA[kind]))
            if tables:
                yield pa.concat_tables(tables)
            day += dt.timedelta(days=1)
        mem = []
        m = self.mk.get(sym)
        if m and kind in ('heat', 'fp'):  # the minute in progress too
            for t, col in list(getattr(m, kind).items()):
                if k0 <= t < k1:
                    for k, v in list(col.items()):
                        mem.append({'t': t, 'm': sym, 'p': round(k * m.step, 10), **({'b': v[0], 'a': v[1]} if kind == 'heat' else {'buy': v[0], 'sell': v[1], 'n': v[2]})})
        if m and kind == 'cnt':  # the minutes in progress too: the workspace adds what it counts itself from when it opened
            mem += [{'ts': t * 1000, 'm': sym, 'n': n} for t, n in list(m.cnt.items()) if k0 <= t * 1000 < k1]
        if mem:
            yield pa.Table.from_pylist(mem, schema=SCHEMA[kind])

    def read(self, kind, sym, t0, t1):
        tables = list(self.read_days(kind, sym, t0, t1))
        return pa.concat_tables(tables) if tables else SCHEMA[kind].empty_table()

    def series(self, kind, sym, t0, t1, cols, tf, step, how):
        """Binned rows for the API. Each day is binned on its own and only the small result is kept; the days are then combined once more."""
        parts = [binned(tbl, cols, tf, step, how, raw=True) for tbl in self.read_days(kind, sym, t0, t1)]
        parts = [x for x in parts if x is not None]
        if not parts:
            return {'t': [], 'p': [], **{c: [] for c in cols}}
        t = np.concatenate([x[0] for x in parts]); pi = np.concatenate([x[1] for x in parts])
        vals = [np.concatenate([x[2][i] for x in parts]) for i in range(len(cols))]
        if len(parts) > 1:  # the same bucket can come from disk and from memory, or from two days (a timeframe over midnight)
            ut, up, inv = pairs(t, pi)
            out = []
            for v in vals:
                if how == 'sum':
                    out.append(np.bincount(inv, weights=v, minlength=len(ut)))
                else:
                    r = np.zeros(len(ut)); np.maximum.at(r, inv, v); out.append(r)
            t, pi, vals = ut, up, out
        dec = max(0, -math.floor(math.log10(step)) + 2)
        return {'t': t.tolist(), 'p': [round(x * step, dec) for x in pi.tolist()], **{c: [sig(x) for x in o.tolist()] for c, o in zip(cols, vals)}}


def sig(x, n=4):
    """Four significant digits are plenty for a colour or a bar, and they keep the answer small. NaN (not counted) is null."""
    if x != x:
        return None
    return 0 if x == 0 else round(x, n - 1 - math.floor(math.log10(abs(x))))


def pairs(t, p):
    """The distinct (time, price index) pairs, sorted, and where each input row went: np.unique on one int64 key,
    ~15x faster than np.unique(axis=0) on a day of heat."""
    t0, p0 = t.min(), p.min()
    span = int(p.max() - p0) + 1
    if span * (int(t.max() - t0) + 1) >= 2 ** 62:  # an absurdly fine step: the key would overflow
        u, inv = np.unique(np.stack([t, p], axis=1), axis=0, return_inverse=True)
        return u[:, 0], u[:, 1], inv.reshape(-1)
    u, inv = np.unique((t - t0) * span + (p - p0), return_inverse=True)
    return u // span + t0, u % span + p0, inv.reshape(-1)


def fit(tbl, kind):
    """A table as the schema has it now: a column added later (fp's n) is null in files written before it."""
    for f in SCHEMA[kind]:
        if f.name not in tbl.column_names:
            tbl = tbl.append_column(f.name, pa.nulls(tbl.num_rows, f.type))
    return tbl.select(SCHEMA[kind].names).cast(SCHEMA[kind])


def binned(tbl, cols, tf, step, how, raw=False):
    """Rows to a timeframe (tf s) and price grid (step): price rows summed per minute, then minutes combined with `how`.
    raw=True returns the arrays (bucket time, price index, values) for series() to combine."""
    if tbl.num_rows == 0:
        return None if raw else {'t': [], 'p': [], **{c: [] for c in cols}}
    t = tbl['t'].to_numpy()
    p = np.round(tbl['p'].to_numpy() / step).astype(np.int64)
    vals = [tbl[c].to_numpy().astype(np.float64) for c in cols]
    # 1) the same minute and price bin: sum
    ut, up, inv = pairs(t, p)
    sums = [np.bincount(inv, weights=v, minlength=len(ut)) for v in vals]
    # 2) minutes into the timeframe: max (resting size) or sum (traded size)
    t2, p2, inv2 = pairs(ut // tf * tf, up)
    out = []
    for v in sums:
        if how == 'sum':
            out.append(np.bincount(inv2, weights=v, minlength=len(t2)))
        else:
            r = np.zeros(len(t2)); np.maximum.at(r, inv2, v); out.append(r)
    if raw:
        return t2, p2, out
    dec = max(0, -math.floor(math.log10(step)) + 2)
    return {'t': t2.tolist(), 'p': [round(x * step, dec) for x in p2.tolist()],
            **{c: [None if x != x else round(x, 6) for x in o.tolist()] for c, o in zip(cols, out)}}


def make_app(c):
    @web.middleware
    async def cors(req, handler):
        try:
            res = await handler(req)
        except web.HTTPException as e:
            res = e
        res.headers['Access-Control-Allow-Origin'] = '*'
        return res

    def args(req, any_market=False):
        q = req.query
        sym = q.get('m', '').upper()
        if sym not in c.mk and not any_market:
            raise web.HTTPBadRequest(text=json.dumps({'error': f'{sym} is not collected', 'markets': sorted(c.mk)}), content_type='application/json')
        now = int(time.time())
        try:
            t1, t0 = int(float(q.get('to', now + 60))), int(float(q.get('from', now - 6 * 3600)))
            tf, step = int(q.get('tf', 60)), float(q.get('step') or (c.mk[sym].step if sym in c.mk else 0) or 1)
            float(q.get('x') or 0)
        except ValueError:
            raise web.HTTPBadRequest(text=json.dumps({'error': 'from, to, tf, step and x must be numbers (from/to in seconds)'}), content_type='application/json')
        t0, t1 = (x // 1000 if x > 1e11 else x for x in (t0, t1))  # milliseconds by mistake
        t1 = min(t1, now + 60)
        t0 = max(t0, t1 - 14 * 86400, 0)  # at most two weeks per request
        if tf < 60 or step <= 0:
            raise web.HTTPBadRequest(text=json.dumps({'error': 'tf is at least 60 s, step above 0'}), content_type='application/json')
        return sym, t0, t1, tf, step

    def out(data):
        res = web.json_response(data)
        res.enable_compression()  # gzip when the browser takes it: a heatmap is mostly repeated numbers
        return res

    async def heat(req):
        sym, t0, t1, tf, step = args(req)
        return out({'m': sym, 'tf': tf, 'step': step, **await asyncio.to_thread(c.series, 'heat', sym, t0, t1, ['b', 'a'], tf, step, 'max')})

    async def fp(req):
        sym, t0, t1, tf, step = args(req)
        return out({'m': sym, 'tf': tf, 'step': step, **await asyncio.to_thread(c.series, 'fp', sym, t0, t1, ['buy', 'sell', 'n'], tf, step, 'sum')})

    def events(kind):
        """Rows as they were recorded (liq, big, pull, cnt). x=<n>: only those at least n times the average (big orders, walls)."""
        async def handler(req):
            sym, t0, t1, _, _ = args(req)
            tbl = await asyncio.to_thread(c.read, kind, sym, t0, t1)
            x = float(req.query.get('x') or 0)
            if x > 0 and 'x' in tbl.column_names:
                tbl = tbl.filter(pc.greater_equal(tbl['x'], x))
            d = tbl.sort_by('ts').to_pydict()
            d.pop('m')
            return out({'m': sym, **d})
        return handler

    async def oi(req):
        """Open interest (USD) at the end of each tf bucket, for any Lighter market."""
        sym, t0, t1, tf, _ = args(req, any_market=True)
        tbl = (await asyncio.to_thread(c.read, 'oi', sym, t0, t1)).sort_by('t')
        tb, v = tbl['t'].to_numpy() // tf * tf, tbl['oi'].to_numpy()
        last = np.r_[tb[1:] != tb[:-1], True] if len(tb) else np.zeros(0, bool)
        return out({'m': sym, 'tf': tf, 't': tb[last].tolist(), 'oi': [sig(x, 6) for x in v[last].tolist()]})

    async def health(req):
        size = sum(f.stat().st_size for f in DATA.rglob('*.parquet')) if DATA.exists() else 0
        return web.json_response({'ok': time.time() - c.last_msg < 60, 'since_msg_s': round(time.time() - c.last_msg, 1),
            'messages': c.msgs, 'uptime_s': int(time.time() - c.started), 'disk_mb': round(size / 1e6, 1),
            'buffered': {k: len(v) for k, v in c.buf.items()},
            'markets': {s: {'id': m.id, 'step': m.step, 'book_levels': len(m.asks) + len(m.bids)} for s, m in sorted(c.mk.items())}})

    async def index(req):
        return web.Response(text=INDEX, content_type='text/html')

    app = web.Application(middlewares=[cors])
    app.add_routes([web.get('/', index), web.get('/health', health), web.get('/api/heat', heat), web.get('/api/fp', fp), web.get('/api/oi', oi),
                    *[web.get(f'/api/{k}', events(k)) for k in EVENTS]])
    return app


INDEX = """<!doctype html><meta charset=utf-8><title>Lighter flow</title><meta name=viewport content="width=device-width">
<style>body{font:14px/1.5 system-ui;margin:24px;background:#0b0e11;color:#e6e8ea}pre{background:#14171c;padding:12px;border-radius:8px;overflow:auto}a{color:#3b82f6}</style>
<h1>Lighter flow</h1><p>Order book heatmap, footprint, liquidations, big trades, pulled liquidity, trades per minute and open interest from Lighter, stored as Parquet per day. Used by the Bracket workspace.</p>
<pre id=h>…</pre><p>API: <code>/api/heat?m=BTC&amp;from=&amp;to=&amp;tf=60&amp;step=</code> · <code>/api/fp</code> · <code>/api/liq</code> · <code>/api/big?x=15</code> · <code>/api/pull?x=6</code> · <code>/api/cnt</code> · <code>/api/oi</code> (any market) · <a href=health>/health</a></p>
<script>fetch('health').then(r=>r.json()).then(j=>h.textContent=JSON.stringify(j,null,2))</script>"""


async def main():
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
    DATA.mkdir(parents=True, exist_ok=True)
    c = Collector()
    while not c.mk:
        try:
            await c.load_markets()
        except Exception as e:
            log.warning('markets: %s', e)
            await asyncio.sleep(10)
    await asyncio.to_thread(c.compact)
    runner = web.AppRunner(make_app(c))
    await runner.setup()
    await web.TCPSite(runner, '0.0.0.0', PORT).start()
    log.info('serving on :%d, data in %s', PORT, DATA)
    tasks = [asyncio.create_task(x) for x in (c.stream(), c.sampler(), c.flusher())]
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    import signal
    for s in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(s, stop.set)
    await stop.wait()
    for t in tasks:
        t.cancel()
    c.close_minutes(time.time(), every=True)
    c.flush()  # nothing collected is lost on a restart / update
    log.info('stopped, flushed')


if __name__ == '__main__':
    asyncio.run(main())
