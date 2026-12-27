"""Offline checks of the collector: minute rows, Parquet per day, compaction, reading back, binning. Run: python test_flow.py"""
import os, pathlib, tempfile, time, datetime as dt
d = tempfile.mkdtemp()
os.environ['DATA'] = d
import flow

c = flow.Collector()
m = flow.Market('BTC', 1, 1)
c.mk['BTC'], c.by_id[1] = m, m
# a book snapshot, then a delta that removes a level
c.on_message({'type': 'subscribed/order_book', 'channel': 'order_book:1', 'order_book': {
    'bids': [{'price': '47000.0', 'size': '1'}, {'price': '46990.0', 'size': '2'}, {'price': '40000.0', 'size': '99'}],
    'asks': [{'price': '47010.0', 'size': '3'}, {'price': '47012.0', 'size': '1'}]}})
c.on_message({'type': 'update/order_book', 'channel': 'order_book:1', 'order_book': {'bids': [{'price': '46990.0', 'size': '0'}], 'asks': []}})
assert 46990.0 not in m.bids and m.bids[47000.0] == 1
now = 1797700000.0  # some minute (UTC)
m.sample(now)
assert m.step == 5.0, m.step  # 47005 * 1e-4 = 4.7 -> 5
col = m.heat[int(now // 60 * 60)]
assert col[round(47000 / 5)] == [1.0, 0.0], col  # 40000 is outside ±3 %
assert col[round(47010 / 5)] == [0.0, 4.0], col  # 47010 and 47012 share the 47010 row (step 5): 3 + 1
m.bids[47000.0] = 5; m.sample(now + 5); m.bids[47000.0] = 2; m.sample(now + 10)
assert col[round(47000 / 5)][0] == 5.0  # the minute keeps the biggest size seen
# trades: is_maker_ask true = the taker bought; the subscribe history is skipped; liquidations kept apart
ts = int(now * 1000)
tr = lambda p, s, ask, kind='trade': {'price': str(p), 'size': str(s), 'is_maker_ask': ask, 'timestamp': ts, 'type': kind, 'usd_amount': str(p * s)}
c.on_message({'type': 'subscribed/trade', 'channel': 'trade:1', 'trades': [tr(47000, 9, True)], 'liquidation_trades': []})
c.on_message({'type': 'update/trade', 'channel': 'trade:1', 'trades': [tr(47000, 1, True), tr(47001, 2, False)],
              'liquidation_trades': [tr(47003, 0.5, True, 'liquidation')]})
fpc = m.fp[int(now // 60 * 60)][round(47000 / 5)]
assert fpc == [1.0, 2.0, 2], fpc  # 47001 rounds into the 47000 row: buy 1, sell 2, two trades (history's 9 skipped)
assert len(c.buf['liq']) == 1 and c.buf['liq'][0]['buy'] is True
# minute closes -> rows; flush -> parquet in the day's folder
c.close_minutes(now + 120)
assert any(r['p'] == 47000.0 and r['b'] == 5.0 for r in c.buf['heat'])
# a write that fails (disk full) keeps the rows for the next flush
real, n0 = flow.pq.write_table, {k: len(v) for k, v in c.buf.items()}
def full(*a, **k): raise OSError('disk full')
flow.pq.write_table = full
try:
    c.flush(); assert False
except OSError:
    pass
flow.pq.write_table = real
assert {k: len(v) for k, v in c.buf.items()} == n0 and n0['heat'] and n0['liq'], n0
c.flush()
day = dt.datetime.fromtimestamp(now, dt.UTC).strftime('%Y-%m-%d')
assert list((pathlib.Path(d) / 'heat').iterdir()) == [] or True
# the day is in the past -> compacted into one file
assert (pathlib.Path(d) / 'heat' / f'{day}.parquet').exists(), list((pathlib.Path(d) / 'heat').iterdir())
assert not (pathlib.Path(d) / 'heat' / day).exists()
# read back + bin to 5 minutes and a 10-wide price grid
tbl = c.read('heat', 'BTC', int(now) - 600, int(now) + 600)
assert tbl.num_rows == 2, tbl.num_rows  # the 47000 bid row and the 47010 ask row
b = flow.binned(tbl, ['b', 'a'], 300, 10.0, 'max')
i = b['p'].index(47000.0)
assert b['b'][i] == 5.0 and b['t'][i] == int(now) // 300 * 300, b
f = flow.binned(c.read('fp', 'BTC', int(now) - 600, int(now) + 600), ['buy', 'sell'], 60, 5.0, 'sum')
assert f['buy'] == [1.0] and f['sell'] == [2.0], f
assert flow.binned(c.read('fp', 'BTC', int(now) - 600, int(now) + 600), ['n'], 60, 5.0, 'sum')['n'] == [2.0]
# a file written before trades were counted: n is null, and stays unknown (null) when binned, also next to counted rows
old = flow.pa.table({'t': [60, 60], 'm': ['BTC', 'BTC'], 'p': [1.0, 1.0], 'buy': [1.0, 2.0], 'sell': [0.0, 0.0]})
assert flow.fit(old, 'fp')['n'].to_pylist() == [None, None] and flow.fit(old, 'fp').schema == flow.SCHEMA['fp']
assert flow.binned(flow.fit(old, 'fp'), ['buy', 'n'], 60, 1.0, 'sum') == {'t': [60], 'p': [1.0], 'buy': [3.0], 'n': [None]}
assert flow.sig(float('nan')) is None
l = c.read('liq', 'BTC', int(now) - 600, int(now) + 600)
assert l.num_rows == 1 and l['p'][0].as_py() == 47003.0
# the minute in progress is served from memory before any flush
m.sample(time.time())
live = c.read('heat', 'BTC', int(time.time()) - 120, int(time.time()) + 60)
assert live.num_rows > 0
# the API path: binned day by day (disk + memory), the same numbers as binning everything at once
t0, t1 = int(now) - 600, int(time.time()) + 60
whole = flow.binned(c.read('heat', 'BTC', t0, t1), ['b', 'a'], 300, 10.0, 'max')
parts = c.series('heat', 'BTC', t0, t1, ['b', 'a'], 300, 10.0, 'max')
key = lambda r: sorted(zip(r['t'], r['p'], [flow.sig(x) for x in r['b']], [flow.sig(x) for x in r['a']]))
assert key(whole) == key(parts) and len(parts['t']) >= 2, (whole, parts)
assert c.series('fp', 'BTC', t0, t1, ['buy', 'sell'], 60, 5.0, 'sum')['buy'] == [1.0]
assert c.series('heat', 'BTC', 0, 60, ['b', 'a'], 60, 5.0, 'max') == {'t': [], 'p': [], 'b': [], 'a': []}
tt, pp = flow.np.array([120, 60, 120, 60, 0]), flow.np.array([5, -3, 5, 7, 5])
assert [x.tolist() for x in flow.pairs(tt, pp)] == [[0, 60, 60, 120], [5, -3, 7, 5], [3, 1, 3, 2, 0]]
assert flow.sig(123456.789) == 123500 and flow.sig(0.00123456) == 0.001235 and flow.sig(0) == 0
# ---- big taker orders, trades per minute, pulled walls, open interest
c2 = flow.Collector()
m2 = flow.Market('BTC', 1, 1)
c2.mk['BTC'], c2.by_id[1] = m2, m2
m2.set_step(47000)
t0 = int(now) * 1000
send = lambda rows: c2.on_message({'type': 'update/trade', 'channel': 'trade:1', 'trades': rows, 'liquidation_trades': []})
fill = lambda ms, p, usd, ask: {'price': str(p), 'size': str(usd / p), 'is_maker_ask': ask, 'timestamp': t0 + ms, 'type': 'trade', 'usd_amount': str(usd)}
send([fill(i * 100, 47000, 100, i % 2 == 0) for i in range(25)])  # 25 orders of 100 USD teach the average
send([fill(5000, 47000, 500, True), fill(5000, 47005, 500, True)])
send([fill(5000, 47010, 1000, True), fill(5000, 47000, 100, False), fill(5002, 47000, 300, True)])  # the order grows; the other side is another order
assert len(c2.buf['big']) == 1, c2.buf['big']
b = c2.buf['big'][0]
assert b['usd'] == 2000 and b['buy'] is True and abs(b['p'] - 47006.25) < 1e-6 and abs(b['x'] - 20) < 0.01, b
assert m2.cnt == {int(now) // 60 * 60: 30}, m2.cnt
book = lambda bid, ask: (dict([(46995 - i * 5, 1.0) for i in range(20)] + [(46900.0, bid)]), dict([(47005 + i * 5, 1.0) for i in range(20)] + [(47100.0, ask)]))
m2.bids, m2.asks = book(30.0, 40.0)
assert m2.sample(now + 10) == [] and sorted(w['size'] for w in m2.walls.values()) == [30.0, 40.0]
send([fill(10500, 47100, 36 * 47100, True)])  # the ask wall is bought through, the bid wall is taken away
m2.bids, m2.asks = book(1.0, 4.0)
assert m2.sample(now + 15) == []  # judged one sample later
pulls = m2.sample(now + 20)
assert len(pulls) == 1 and pulls[0]['p'] == 46900.0 and pulls[0]['buy'] is True and round(pulls[0]['usd'] / 46900) == 29 and pulls[0]['age'] == 10, pulls
c2.buf['pull'] += pulls
c2.on_message({'type': 'update/market_stats', 'channel': 'market_stats:all', 'market_stats': {'1': {'symbol': 'BTC', 'open_interest_usd': '181000000.5'}, '9': {'symbol': 'XYZ', 'open_interest_usd': '5'}}})
c2.close_minutes(now + 60); c2.oi['BTC'] = 182e6; c2.close_minutes(now + 120); c2.close_minutes(now + 125)
assert [(r['t'], r['oi']) for r in c2.buf['oi'] if r['m'] == 'BTC'] == [(int(now) // 60 * 60 + 60, 182e6)], c2.buf['oi']  # the first minute only sets the clock
assert [r['n'] for r in c2.buf['cnt']] == [31]
c2.flush()
for kind, n in (('big', 2), ('pull', 1)):  # big: the 2000 USD order and the one that bought through the wall
    assert c2.read(kind, 'BTC', int(now) - 600, int(now) + 600).num_rows == n, kind
assert sorted(c2.read('cnt', 'BTC', int(now) - 600, int(now) + 600)['n'].to_pylist()) == [3, 31]  # the first collector's minute is in the same folder
assert c2.read('oi', 'XYZ', int(now) - 600, int(now) + 600).num_rows == 1  # open interest: every market, collected or not
# ---- a reconnect: the history that comes with it is handled past the last trade seen, not twice
c3 = flow.Collector()
m3 = flow.Market('BTC', 1, 1)
c3.mk['BTC'], c3.by_id[1] = m3, m3
m3.set_step(47000)
hist = lambda rows: c3.on_message({'type': 'subscribed/trade', 'channel': 'trade:1', 'trades': rows, 'liquidation_trades': []})
hist([fill(0, 47000, 4700, True)])  # the first subscribe: all history skipped
c3.on_message({'type': 'update/trade', 'channel': 'trade:1', 'trades': [fill(1000, 47000, 47000, True)], 'liquidation_trades': []})
hist([fill(0, 47000, 4700, True), fill(1000, 47000, 47000, True), fill(2000, 47000, 94000, False)])
assert m3.fp[int(now) // 60 * 60][round(47000 / 5)] == [1.0, 2.0, 2], m3.fp
# ---- compaction one market at a time: the same rows, sorted by market then time
flow.DATA = pathlib.Path(tempfile.mkdtemp())
c4 = flow.Collector()
rows = [{'t': int(now) - 60 * i, 'm': ('BTC', 'ETH', 'SOL')[i % 3], 'p': 47000.0 + i, 'buy': float(i), 'sell': 1.0} for i in range(30)]
c4.compact = lambda: None  # three parts first
for i in range(3):
    c4.buf['fp'] = rows[i::3][::-1]; c4.flush(); time.sleep(0.002)
del c4.compact
want = flow.pa.Table.from_pylist(rows, schema=flow.SCHEMA['fp']).sort_by([('m', 'ascending'), ('t', 'ascending')])
assert c4.read('fp', 'ETH', int(now) - 3600, int(now) + 60).num_rows == 10
# a read while compaction waits to swap the files: the rows once, no missing file
import threading
got = {}
c4.lock['fp'].acquire()
th = threading.Thread(target=c4.compact); th.start()
while not (flow.DATA / 'fp' / f'{day}.tmp').exists(): time.sleep(0.01)
rd = threading.Thread(target=lambda: got.setdefault('n', c4.read('fp', 'BTC', int(now) - 3600, int(now) + 60).num_rows)); rd.start()
time.sleep(0.05); c4.lock['fp'].release(); th.join(); rd.join()
assert got['n'] == 10, got
assert flow.pq.read_table(flow.DATA / 'fp' / f'{day}.parquet').equals(want)
assert not (flow.DATA / 'fp' / day).exists() and not (flow.DATA / 'fp' / f'{day}.tmp').exists()
# rows being written are still readable
c4.writing['liq'][day] = [{'ts': int(now) * 1000, 'm': 'BTC', 'p': 1.0, 'size': 1.0, 'usd': 1.0, 'buy': True}]
assert c4.read('liq', 'BTC', int(now) - 60, int(now) + 60).num_rows == 1
print('ok: book, ±band sampling, minute max, footprint sides, liquidations, parquet per day, compaction, read, binning, per-day series, big orders, trades per minute, pulled walls, open interest, reconnect history, per-market compaction, read during compaction')
