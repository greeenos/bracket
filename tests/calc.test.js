const assert = require('node:assert');
const { rrSize, rrTp, rrMaxVol, rrTrack, rrFromHistory, rrBreakEven, rrLossStreak, rrStats } = require('../extension/calc.js');
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

// no fees: 2 USDT risk / 10 distance = 0.2
let r = rrSize({ balance: 100, riskPct: 2, entry: 1000, sl: 990, rr: 2, lev: 10 });
assert.strictEqual(r.side, 'LONG'); near(r.qty, 0.2); near(r.risk, 2); near(r.notional, 200); near(r.margin, 20); near(r.tp, 1020); near(r.profit, 4);
assert.ok(rrSize({ balance: 100, riskPct: 2, entry: 1000, sl: 995 }).qty > r.qty); // closer SL -> bigger size
r = rrSize({ balance: 100, riskPct: 2, entry: 1000, sl: 1020, rr: 1 });
assert.strictEqual(r.side, 'SHORT'); near(r.qty, 0.1); near(r.tp, 980);

// fees are inside the risk: open 0.02% maker, SL 0.06% taker
r = rrSize({ balance: 100, riskPct: 2, entry: 1000, sl: 990, fOpen: 0.0002, fClose: 0.0006, fTp: 0.0002, rr: 2 });
near(r.risk, 2); near(r.qty * 10 + r.fees, 2); assert.ok(r.qty < 0.2);
near(r.qty * (r.tp - 1000) - r.qty * 1000 * 0.0002 - r.qty * r.tp * 0.0002, 2 * r.risk); // net TP profit = 2R

// contracts: 0.2 ZEC / 0.01 = 20 Cont; floor never exceeds risk
r = rrSize({ balance: 100, riskPct: 2, entry: 1000, sl: 990, cs: 0.01 }); assert.strictEqual(r.vol, 20);
r = rrSize({ balance: 100, riskPct: 2, entry: 1000, sl: 993, cs: 0.01 }); assert.strictEqual(r.vol, 28); assert.ok(r.risk <= 2);
assert.strictEqual(rrSize({ balance: 100, riskPct: 2, entry: 1000, sl: 1000 }), null);
assert.strictEqual(rrSize({ balance: NaN, riskPct: 2, entry: 1000, sl: 990 }), null);

// TP needs no balance (Available 0 must still move the TP line)
assert.strictEqual(rrSize({ balance: 0, riskPct: 2, entry: 1000, sl: 990 }), null);
near(rrTp({ entry: 1000, sl: 990, rr: 2 }), 1020); near(rrTp({ entry: 1000, sl: 1010, rr: 3 }), 970);
assert.strictEqual(rrTp({ entry: 1000, sl: 1000, rr: 2 }), null);

// max openable: margin bound (100 USDT at 10x ~ 1000 notional = 75 Cont at 1319.65), order cap, risk tier for the leverage
const mo = { balance: 100, price: 1319.65, cs: 0.01, lev: 10, costK: 0.1 };
assert.strictEqual(rrMaxVol(mo), Math.floor(100 / (0.01 * 1319.65 * 0.1)));
assert.strictEqual(rrMaxVol({ ...mo, orderMax: 50 }), 50);
const tiers = [{ maxLeverage: 100, maxVol: 40 }, { maxLeverage: 20, maxVol: 60 }, { maxLeverage: 5, maxVol: 900 }];
assert.strictEqual(rrMaxVol({ ...mo, tiers }), 60); // 10x is allowed by the 100x and 20x tiers -> 60
assert.strictEqual(rrMaxVol({ ...mo, balance: 0 }), 0);
assert.strictEqual(rrMaxVol({ ...mo, costK: 0.5 }), Math.floor(100 / (0.01 * 1319.65 * 0.5))); // exchange's own margin formula

// auto size above what can be opened -> capped; manual size -> risk follows the contracts
r = rrSize({ balance: 100, riskPct: 50, entry: 1000, sl: 990, cs: 0.01, maxVol: 300 });
assert.strictEqual(r.vol, 300); assert.ok(r.capped); near(r.risk, 30); near(r.riskPct, 30); near(r.maxRiskPct, 30);
r = rrSize({ balance: 100, riskPct: 2, entry: 1000, sl: 990, cs: 0.01, manualVol: 50, rr: 2 });
assert.strictEqual(r.vol, 50); near(r.risk, 5); near(r.riskPct, 5); near(r.profit, 10); assert.ok(!r.capped);

// tracker
const t = new Date(2026, 9, 7, 10).getTime(), M = 15 * 60e3;
let g = rrTrack({}, ['a'], t, M);                       assert.strictEqual(g.trades, 1);
g = rrTrack(g, ['a'], t + 1000, M);                      assert.strictEqual(g.trades, 1);   // same position
g = rrTrack(g, [], t + 2000, M);                         assert.strictEqual(g.until, 0);    // 1 s gap = glitch
g = rrTrack(g, ['a', 'b'], t + 2500, M);                 assert.strictEqual(g.trades, 2);
g = rrTrack(g, ['b'], t + 6000, M);                      near(g.until, t + 2500 + M);       // 'a' closed -> cooldown
assert.ok(!('a' in g.open)); assert.strictEqual(g.closed, 1);
g = rrTrack(g, ['b'], t + 24 * 3600e3, M);               assert.strictEqual(g.trades, 0);   // new day, carried position not recounted
assert.strictEqual(g.closed, 1);                                                   // lifetime count survives the day reset
g = rrTrack({ day: g.day, trades: 0, open: { x: t } }, [], t + 3600e3, M, false); assert.ok('x' in g.open); // warm-up: no closes
// position history: today's opens (closed + still open, deduped), cooldown from the last close
{
  const now = new Date(2026, 9, 8, 15).getTime(), h = (n) => now - n * 3600e3, M = 15 * 60e3;
  const hist = [
    { positionId: 1, createTime: h(5), updateTime: h(4), state: 3 },
    { positionId: 2, createTime: h(2), updateTime: h(1), state: 3 },
    { positionId: 3, createTime: h(30), updateTime: h(3), state: 3 },  // opened yesterday, closed today: not today's trade
  ];
  let x = rrFromHistory(hist, [{ positionId: 4, createTime: h(0.5) }, { positionId: 2 }], now, M);
  assert.strictEqual(x.trades, 3);                                     // 1, 2, 4 (2 is not counted twice)
  near(x.until, h(1) + M);                                              // latest close + cooldown
  assert.strictEqual(rrFromHistory([], [{ positionId: 9 }], now, M).trades, 1); // unknown open time counts
  assert.deepStrictEqual(rrFromHistory([], [], now, M), { trades: 0, until: 0 });
}
// break-even stop: trigger at 5R, new SL nets +0.1R after fees, rounded to the tick on the profit side
{
  const L = { side: 'LONG', avg: 1000, sl: 990, at: 5, lock: 0.1, tick: 0.1, dec: 1 };
  let b = rrBreakEven({ ...L, last: 1049.9 }); near(b.trigger, 1050); near(b.price, 1001); assert.strictEqual(b.hit, false);
  assert.strictEqual(rrBreakEven({ ...L, last: 1050 }).hit, true);
  b = rrBreakEven({ ...L, last: 1000, fOpen: 0.0004, fClose: 0.0004, fTp: 0.0002 });
  const net = (x) => (x - 1000) - 1000 * 0.0004 - x * 0.0004, risk = 10 + 1000 * 0.0004 + 990 * 0.0004;
  assert.ok(net(b.price) >= 0.1 * risk && net(b.price - 0.1) < 0.1 * risk, `${b.price}`); // the closest tick that still locks 0.1R
  b = rrBreakEven({ side: 'SHORT', avg: 1000, sl: 1010, at: 5, lock: 0.1, tick: 0.1, dec: 1, last: 950 }); near(b.trigger, 950); near(b.price, 999); assert.strictEqual(b.hit, true);
  assert.strictEqual(rrBreakEven({ ...L, sl: 1001, last: 1100 }), null); // SL already past entry: done
  assert.strictEqual(rrBreakEven({ ...L, at: 0, last: 1100 }), null); // off
}

// Losing streak, newest first: two −1 R losses, then a win; a break-even (+0.1 R) ends the streak.
assert.strictEqual(rrLossStreak([{ pnl: -0.5, closedAt: 9 }, { pnl: -0.52, closedAt: 8 }, { pnl: 10, closedAt: 7 }], 0.5).n, 2);
assert.strictEqual(rrLossStreak([{ pnl: 0.05, closedAt: 9 }, { pnl: -0.5, closedAt: 8 }], 0.5).n, 0);
assert.strictEqual(rrLossStreak([{ pnl: -0.04, closedAt: 9 }], 0.5).n, 0); // a few cents lost at break-even isn't an SL
// Figures of closed trades, newest first: +10, −4, −6, +5, a flat one.
const T5 = [0, 5, -6, -4, 10].map((pnl, i) => ({ sym: 'X', side: 'LONG', size: 1, entry: 100, exit: 101, pnl, fee: 1, openedAt: i === 4 ? 0 : (5 - i) * 100 - 50, closedAt: (5 - i) * 100 }));
const st5 = rrStats(T5);
assert.deepStrictEqual([st5.n, st5.wins, st5.losses, st5.net, st5.fees, st5.dd, st5.streakWin, st5.streakLoss, st5.volume, st5.hold, st5.sqn], [5, 2, 2, 5, 5, 10, 1, 2, 1005, 50, null]);
near(st5.pf, 1.5); near(st5.payoff, 1.5); near(st5.win, 0.4); assert.deepStrictEqual(st5.curve.map((p) => p.eq), [0, 10, 6, 0, 5, 5]); assert.strictEqual(st5.best.pnl, 10);
assert.strictEqual(rrStats(T5.slice(4)).pf, Infinity); assert.deepStrictEqual([rrStats([]).pf, rrStats([]).avg, rrStats([]).curve.length], [null, null, 0]);
console.log('ok');
