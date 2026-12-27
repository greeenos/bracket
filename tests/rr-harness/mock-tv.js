// Stand-in for the exchange's TradingView: shapes kept in a Map, 1m bars whose live candle starts at the current (faked)
// minute.
(() => {
  const RAW = [[100, 101, 99, 100], [100, 101, 99, 100], [100, 101, 98, 99], [99, 100, 95, 99.5], [99.5, 100, 97, 98], [98, 98.5, 96, 97]];
  const bars = () => { const m = Math.floor(Date.now() / 60000) * 60; return RAW.map((x, i) => [m - (RAW.length - 1 - i) * 60, ...x, 1000 + i]); };
  const shapes = new Map(); let next = 1;
  const sub = () => ({ subscribe() {}, unsubscribe() {} });
  const add = (points, opts) => { const id = `s${next++}`; shapes.set(id, { points, props: { text: opts.text, ...opts.overrides }, kind: opts.shape }); return id; };
  const chart = {
    resolution: () => '1',
    getAllShapes: () => [...shapes.keys()].map((id) => ({ id })),
    getShapeById(id) {
      const s = shapes.get(id);
      if (!s) throw new Error('no shape ' + id);
      return { getPoints: () => s.points, setPoints: (p) => { s.points = p; }, getProperties: () => s.props, setProperties: (p) => Object.assign(s.props, p) };
    },
    createShape: async (pt, opts) => add([pt], opts),
    createMultipointShape: (pts, opts) => add(pts, opts),
    removeEntity: (id) => shapes.delete(id),
    exportData: async () => ({
      schema: [{ plotTitle: 'Time' }, { plotTitle: 'Open' }, { plotTitle: 'High' }, { plotTitle: 'Low' }, { plotTitle: 'Close' }, { plotTitle: 'Volume', sourceTitle: 'Volume' }],
      data: bars(),
    }),
    crossHairMoved: sub, onDataLoaded: sub,
    getPanes: () => [],
    getTimezoneApi: () => ({ getTimezone: () => ({ id: Intl.DateTimeFormat().resolvedOptions().timeZone }), setTimezone() {} }),
    setResolution() {}, getVisibleRange: () => ({ from: 0, to: 1 }), setVisibleRange: async () => {}, getAllStudies: () => [], createStudy: async () => {},
  };
  window.__shapes = shapes;
  window.__mountTv = () => { document.getElementById('tradingview_test').contentWindow.tradingViewApi = { activeChart: () => chart, subscribe() {}, applyOverrides() {} }; };
})();
