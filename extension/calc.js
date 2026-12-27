// Fixed-risk sizing incl. fees: loss at SL = qty * (|entry - sl| + entry*fOpen + sl*fClose) = balance * risk%.
// fOpen = maker (limit) or taker (market) fee, fClose = taker (SL fills as market), fTp = maker (TP as limit).
// TP where net profit (after open fee + maker close fee) = rr * loss at SL. Depends only on prices and fees, not on size/balance.
globalThis.rrTp = ({ entry, sl, fOpen = 0, fClose = 0, fTp = 0, rr = 0 }) => {
  if (!(rr > 0 && entry > 0 && sl > 0 && entry !== sl)) return null;
  const s = entry > sl ? 1 : -1;
  return (entry * (1 + s * fOpen) + s * rr * (Math.abs(entry - sl) + entry * fOpen + sl * fClose)) / (1 - s * fTp);
};

// Auto: biggest whole-contract size within risk% (and within maxVol: what can really be opened, then `capped`).
// Manual: `manualVol` contracts as typed in the exchange's form; risk follows from it.
globalThis.rrSize = (o) => {
  const { balance, riskPct, entry, sl, fOpen = 0, fClose = 0, rr = 0, lev = 1, cs = 0, volScale = 0, maxVol = Infinity, manualVol } = o;
  const target = balance * riskPct / 100, dist = Math.abs(entry - sl), manual = manualVol >= 0;
  if (!(balance > 0 && (target > 0 || manual) && dist > 0 && entry > 0 && sl > 0)) return null;
  const perUnit = dist + entry * fOpen + sl * fClose, s = entry > sl ? 1 : -1;
  let qty = target / perUnit, vol = null, capped = false;
  if (cs > 0) {
    const k = 10 ** volScale;
    vol = manual ? manualVol : Math.floor(qty / cs * k + 1e-9) / k; // whole contracts, never above risk
    if (!manual && vol > maxVol) { vol = maxVol; capped = true; }
    qty = vol * cs;
  }
  const notional = qty * entry, risk = qty * perUnit;
  return {
    side: s > 0 ? 'LONG' : 'SHORT', target, qty, vol, notional, margin: notional / lev, capped,
    risk, riskPct: risk / balance * 100, maxRiskPct: cs > 0 ? maxVol * cs * perUnit / balance * 100 : Infinity,
    fees: qty * (entry * fOpen + sl * fClose), distPct: dist / entry * 100, tp: rrTp(o), profit: rr * risk,
  };
};

// Stop to break-even for an open trade: `trigger` = where the trade has run `at` R (counted like the TP line), `price` =
// the new SL that still nets `lock` R after the open fee and the stop's taker close, rounded to the tick on the profit
// side. null = off, or the SL is already at break-even or better.
globalThis.rrBreakEven = ({ side, avg, sl, last, at, lock, fOpen = 0, fClose = 0, fTp = 0, tick, dec }) => {
  const s = side === 'LONG' ? 1 : -1;
  if (!(at > 0 && avg > 0 && sl > 0 && s * (avg - sl) > 0)) return null;
  const trigger = rrTp({ entry: avg, sl, fOpen, fClose, fTp, rr: at }), be = rrTp({ entry: avg, sl, fOpen, fClose, fTp: fClose, rr: lock });
  if (!(trigger > 0 && be > 0)) return null;
  const price = +((s > 0 ? Math.ceil(be / tick - 1e-9) : Math.floor(be / tick + 1e-9)) * tick).toFixed(dec);
  return { trigger, price, hit: s * (last - trigger) >= 0 };
};

// Largest order that can really be opened: margin at this leverage, the per-order cap and the risk-limit tier.
// tiers: [{ maxLeverage, maxVol }], a tier allows maxVol while leverage <= its maxLeverage. costK: the exchange's
// margin + fee reserve per unit of order value.
globalThis.rrMaxVol = ({ balance, price, cs, volScale = 0, orderMax = Infinity, tiers = [], costK, lev = 1 }) => {
  if (!(balance > 0 && price > 0 && cs > 0)) return 0;
  const tier = Math.max(0, ...tiers.filter((t) => t.maxLeverage >= lev).map((t) => t.maxVol)) || Infinity, k = 10 ** volScale;
  return Math.floor(Math.min(balance / (cs * price * costK), orderMax, tier) * k + 1e-9) / k;
};

// Daily trade counter, cooldown and lifetime closed-trade count from the open position ids. A position missing for >3 s counts as closed.
globalThis.rrTrack = (g, ids, now, cooldownMs, canClose = true) => {
  const day = new Date(now).toDateString();
  const n = { day, trades: g.day === day ? g.trades || 0 : 0, until: g.until || 0, closed: g.closed || 0, open: { ...g.open } };
  for (const id of ids) { if (!(id in n.open)) n.trades++; n.open[id] = now; }
  if (canClose) for (const [id, seen] of Object.entries(n.open)) {
    if (now - seen > 3000) { delete n.open[id]; n.until = Math.max(n.until, seen + cooldownMs); n.closed++; } // closed: lifetime total
  }
  return n;
};
// Trades today + cooldown from the exchange's position history (every closed position, from any device) plus the open positions.
// A trade = a position opened today (local day, by its open time); the cooldown runs from the last close.
globalThis.rrFromHistory = (history, open, now, cooldownMs) => {
  const day0 = new Date(now).setHours(0, 0, 0, 0), today = new Set();
  let lastClose = 0;
  for (const p of history) {
    if (+p.createTime >= day0) today.add(String(p.positionId));
    if (p.state == null || p.state == 3) lastClose = Math.max(lastClose, +p.updateTime || 0); // 3 = closed
  }
  for (const p of open) if (!(+p.createTime < day0)) today.add(String(p.positionId)); // open time unknown: counts
  return { trades: today.size, until: lastClose ? lastClose + cooldownMs : 0 };
};
// Losing streak over closed trades, newest first: a loss = PnL at or below −0.5 R (unit = 1 R in USDT; without one any loss).
// Break-even exits (+0.1 R, or a few cents lost to the stop's limit offset) end the streak.
globalThis.rrLossStreak = (closed, unit) => {
  let n = 0;
  for (const x of closed) {
    const p = Number(x.pnl);
    if (x.pnl == null || !Number.isFinite(p)) continue;
    if (unit > 0 ? p <= -0.5 * unit : p < 0) n++; else break;
  }
  return { n, lastAt: closed.length ? Number(closed[0].closedAt) || 0 : 0 };
};
// An account's fills (Lighter's public /trades?account_index=) as trades: one per position, from flat to flat.
// closed: newest first, { sym, side, size, entry, exit, pnl (USD, fees off), fee, openedAt, closedAt }; open: the ones
// still running (size, cost, got = what has been closed of them so far). openedAt 0 = it began before these fills.
globalThis.rrRounds = (fills, acc) => {
  const run = {}, closed = [], start = (t, side, openedAt) => ({ sym: t.market_symbol, side, size: 0, cost: 0, got: 0, pnl: 0, fee: 0, openedAt });
  for (const t of [...fills].sort((a, b) => a.timestamp - b.timestamp)) {
    const sell = t.ask_account_id === acc, r = sell === t.is_maker_ask ? 'maker' : 'taker', k = t.market_id;
    const before = +t[`${r}_position_size_before`] || 0, size = +t.size, after = +(before + (sell ? -size : size)).toFixed(9);
    const o = run[k] ||= start(t, (before || after) > 0 ? 'LONG' : 'SHORT', before ? 0 : t.timestamp);
    if (before && sell === before > 0) { // a fill against the position closes that much of it at (price − average entry)
      const q = Math.min(size, Math.abs(before)), avg = +t[`${r}_entry_quote_before`] / Math.abs(before);
      o.size += q; o.cost += q * avg; o.got += q * +t.price; o.pnl += q * (+t.price - avg) * Math.sign(before);
    }
    const fee = +t.usd_amount * (+t[`${r}_fee`] || 0) / 1e6; // the fee comes in millionths of the fill's value
    o.fee += fee; o.pnl -= fee;
    if (before && after * before <= 0) { // flat, or through flat to the other side
      const { cost, got, ...x } = o;
      closed.unshift({ ...x, entry: cost / o.size, exit: got / o.size, closedAt: t.timestamp }); delete run[k];
      if (after) run[k] = start(t, after > 0 ? 'LONG' : 'SHORT', t.timestamp);
    }
  }
  return { closed, open: Object.values(run) };
};
// Figures of closed trades (rrRounds().closed, newest first). `curve`: the net PnL after each one, oldest first, from 0;
// dd = how far under its peak so far. pf = Infinity without a loss; averages of nothing are null.
globalThis.rrStats = (closed) => {
  const list = [...closed].reverse(), n = list.length, sum = (a, k) => a.reduce((x, t) => x + k(t), 0), mean = (a, k) => a.length ? sum(a, k) / a.length : null, pnl = (t) => t.pnl;
  const w = list.filter((t) => t.pnl > 0), l = list.filter((t) => t.pnl < 0), known = (a) => a.filter((t) => t.openedAt), held = (t) => t.closedAt - t.openedAt;
  const net = sum(list, pnl), gain = sum(w, pnl), loss = -sum(l, pnl), avg = mean(list, pnl), avgWin = mean(w, pnl), avgLoss = mean(l, pnl);
  const curve = n ? [{ t: list[0].openedAt || list[0].closedAt, eq: 0, dd: 0 }] : [];
  let eq = 0, peak = 0, dd = 0, run = 0, streakWin = 0, streakLoss = 0;
  for (const t of list) {
    eq += t.pnl; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); curve.push({ t: t.closedAt, eq, dd: peak - eq, trade: t });
    run = t.pnl > 0 ? Math.max(0, run) + 1 : t.pnl < 0 ? Math.min(0, run) - 1 : 0; streakWin = Math.max(streakWin, run); streakLoss = Math.max(streakLoss, -run);
  }
  const sd = n > 1 ? Math.sqrt(sum(list, (t) => (t.pnl - avg) ** 2) / (n - 1)) : 0;
  return { n, wins: w.length, losses: l.length, win: n ? w.length / n : 0, net, gain, loss, avg, avgWin, avgLoss, fees: sum(list, (t) => t.fee), volume: sum(list, (t) => t.size * (t.entry + t.exit)),
    pf: loss ? gain / loss : gain ? Infinity : null, payoff: w.length && l.length ? avgWin / -avgLoss : null, dd, streakWin, streakLoss, curve,
    sqn: n >= 30 && sd ? Math.sqrt(Math.min(n, 100)) * avg / sd : null, // Van Tharp's: under 30 trades it says nothing, over 100 the count stops helping
    best: list.reduce((a, t) => !a || t.pnl > a.pnl ? t : a, null), worst: list.reduce((a, t) => !a || t.pnl < a.pnl ? t : a, null),
    hold: mean(known(list), held), holdWin: mean(known(w), held), holdLoss: mean(known(l), held) };
};
if (typeof module === 'object') module.exports = { rrSize, rrTp, rrMaxVol, rrTrack, rrFromHistory, rrBreakEven, rrLossStreak, rrRounds, rrStats };
