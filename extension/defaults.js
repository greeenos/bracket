// Settings defaults, shared by the popup and rr-*.js (page world).
globalThis.RR_DEF = {
  risk: 2, rr: 2, maxTrades: 3, cooldownMin: 15, maxLossPct: 3, // risk + discipline (lockable); maxLossPct 0 = off
  riskHold: false, // the Trade panel's Max held down: every size is the biggest one the margin allows, `risk` waits
  simOn: false, simCap: 0, // Mac / phone app: sizes are planned on this capital instead of the account's, and no order goes out
  notify: true, // desktop notifications: closed trade, cooldown over, loss limit
  fastSl: true, slEarly: 0.01, // Mac / phone app: closes the trade itself when the price is slEarly % before the stop loss
  tradeLock: true, beAt: 5, beLock: 0.1, // open trade: no adding / manual close / TP-SL edits; SL to break-even + beLock R at beAt R
  lineWidth: 1, lineStyle: 0, entryColor: '#3b82f6', slColor: '#f6465d', tpColor: '#2ebd85', // chart
  labelSide: 'right', labelSize: 12, labelValues: true, zones: true, zoneOpacity: 12, hotkeys: true,
  cardPos: 'buttons', cardRisk: true, btnReason: true, // the order-form card (kept hidden on Lighter, so not in the settings)
  cardSide: true, cardPrices: true, cardValue: true, cardForm: true, cardTrades: true,
  // Chart window: a colour preset (options.html) sets all seven at once; no grid, ever. `chartPreset` = the picked one.
  chartPreset: 'black', chartBg: '#000000', chartUp: '#ffffff', chartDown: '#000000', chartBorderUp: '#ffffff', chartBorderDown: '#ffffff', chartWickUp: '#ffffff', chartWickDown: '#ffffff',
  // `lossStreak` SL in a row pause new trades for `lossPauseMin` minutes (0 = off).
  lossStreak: 2, lossPauseMin: 60,
  // Bracket terminal (app.html): address of your own order-flow collector (server/flow.py), e.g. 'https://my-server.example:10459'.
  // It serves the footprint / liquidation / open interest history from before the window was opened. '' = live data only.
  flowUrl: '',
};
