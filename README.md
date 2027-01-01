<div align="center">

<img src="docs/logo.png" alt="Bracket logo" width="96">

# Bracket

**A free trading terminal for [Lighter](https://app.lighter.xyz) perpetuals.**<br>
Drag ENTRY and SL on the chart. Bracket sizes the position from the risk you allow<br>and sends the order with its stop loss and take profit attached.

[Download](https://github.com/greeenos/bracket/releases/latest) · [Install](#install) · [Order-flow data](#order-flow-history-optional) · [Keys](#keys) · [License](LICENSE)

</div>

![The terminal: a BTC chart with liquidations, volume profile, open interest and cumulative delta. ENTRY, SL and TP lines are on the chart, the Trade panel with the calculated size is on the right](docs/terminal.png)

Bracket runs as a browser extension, a Mac app, a Windows 11 app, or a web app for your phone. There is no Bracket account, no subscription and no telemetry.

*The screenshots use real market data. The account and its trades are made up.*

> **Trading perpetuals can lose you all your money.** Bracket is a hobby project under the MIT license, with no warranty. It is not financial advice and it is not affiliated with Lighter. Read the code, start with a tiny size, and check every order on Lighter itself.

## What it does

**Orders by risk**
- ENTRY, SL and TP lines you drag on the chart, or set with keys at the cursor.
- Size comes from risk per trade (% of balance), fees included and capped by your margin.
- Take profit as a multiple of the risk (2R, 3R…).
- Market orders are sized from where the live order book would fill them, and wait when the price feed is down (Mac, Windows and phone app).
- Simulated capital: plan on any balance while orders stay off.

**Charts**
- Every Lighter market (crypto, stocks, indices, metals), one to four charts at once with synced symbol, interval, crosshair or time.
- Candles, hollow candles, bars, line, area, Heikin Ashi, footprint, depth heatmap.
- EMA, SMA, VWAP, Bollinger Bands, RSI, MACD, ATR, volume, open interest.
- Trend lines, rays, levels, Fibonacci, rectangles, brush, text, long / short positions, measure. Drawings are saved per symbol.

![Four charts on one screen: BTC, ETH, SOL and TSLA](docs/layout.png)

*Four markets at once, each with its own interval and indicators: VWAP, Bollinger Bands, RSI and MACD.*

**Order flow**
- Footprint with imbalances, maximum level, filters and several colour schemes.
- Volume profile with POC, value area and naked POCs.
- Imbalance levels, high-volume nodes and the live order book (DOM) on the chart.
- Cumulative delta, delta divergence, absorption, liquidations.
- Live depth heatmap of the order book, order book panel, time & sales.

![Footprint chart of BTC](docs/footprint.png)

*Footprint: volume sold and bought at each price, a bar for the delta of each row, the busiest row framed in yellow. The volume profile is on the right.*

**Discipline**
- Maximum trades per day, maximum daily loss, a cooldown after each close, a pause after a losing streak.
- A lock on open trades: no adding, the trade ends at its SL or TP. In the apps an order waiting in the book counts too.
- Stop loss to break-even at a chosen R.
- Fast stop loss: the app closes the trade itself just before the SL, and the SL on Lighter stays as the backup.

**History**
- Net PnL, win rate, profit factor, drawdown, and results by date, hour, weekday and time held.
- Why each trade closed: SL, TP or by hand.

![Trade statistics](docs/history.png)

*Statistics from your account's fills on Lighter. Filter them by period, market and side.*

## Which version to use

| | Browser extension | Mac app | Windows app | Phone web app |
|---|---|---|---|---|
| Runs on | Chrome, Brave, Vivaldi, Edge | macOS 13+, Apple silicon | Windows 11, x86-64 | any phone, needs your own server |
| Orders go through | your logged-in Lighter tab | a Lighter API key | a Lighter API key | a Lighter API key |
| Key is stored | no key needed | macOS Keychain | on your computer, encrypted for your Windows account (DPAPI) | on your server, encrypted with a secret only your phone holds |
| Set leverage, close a position, cancel orders | on Lighter | ✓ | ✓ | ✓ |
| Stop to break-even | – | ✓, while the app is open | ✓, while the app is open | ✓, while the app is open |
| Daily loss and losing streak rules | – | ✓ | ✓ | ✓ |
| Fast stop loss | – | ✓, while the app is open | ✓, while the app is open | ✓, while the app is open |
| Simulated capital | – | ✓ | ✓ | ✓ |

The extension is the quickest to try.

## Install

The browser extension and the Mac app are ready to download from [Releases](https://github.com/greeenos/bracket/releases/latest). The Windows app and the phone web app are built from the code: **Code → Download ZIP**, or `git clone` this repository.

### Browser extension

1. Download `Bracket-v5.1.zip` and unpack it.
2. Open `chrome://extensions` (`brave://`, `vivaldi://` or `edge://extensions`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and pick the unpacked `Bracket` folder (or `extension/` in the code).
5. Open [app.lighter.xyz](https://app.lighter.xyz), log in and keep a market page open.
6. Click the Bracket icon in the toolbar, then **Open Bracket app**.

Charts work without logging in. Orders need the Lighter tab open.

### Mac app

Download `Bracket.dmg`, open it and drag Bracket to Applications. The app is not notarized by Apple, so macOS blocks the first start: open **System Settings → Privacy & Security** and click **Open Anyway**.

Create an API key on Lighter (Tools → API keys) and enter it in **Bracket → Lighter API Key…** (⌘K). The app asks for Touch ID or your password at every start.

To build it yourself you need Xcode's command line tools (`xcode-select --install`) and Node.js:

```sh
npm run mac     # makes dist/Bracket.app and dist/Bracket.dmg
```

After a rebuild macOS asks once for your password before the new build can read the Keychain.

### Windows app

> **New and not yet tried on a real Windows 11 PC.** It builds, and its order checks pass on Windows. If you run it, start with a tiny size and please report what you find.

You need Windows 11 with Git Bash, Python 3.13 and Inno Setup 6.

```sh
pip install -r win/requirements.txt
sh win/build.sh     # makes dist/win/Bracket-Setup.exe
```

It installs for your account only, without administrator rights. The installer is not signed, so SmartScreen warns about it: **More info → Run anyway**.

Create an API key on Lighter (Tools → API keys) and add it in the **⋯** menu → **Lighter API key…**. Use a different API key index than on your other devices, because Lighter numbers the orders of each key separately. The app asks for Windows Hello at every start. Without Hello set up, it opens with your Windows account alone.

### Phone web app

You need an x86-64 machine with Docker, and HTTPS in front of it. [Tailscale](https://tailscale.com) is the easy way, and it keeps the app off the public internet.

```sh
sh web/build.sh                      # makes dist/web, copy it to your server
cd dist/web                          # on the server
mkdir -p data && sudo chown 10001 data
docker compose up -d --build
tailscale serve --bg --https=10460 http://127.0.0.1:8250
```

Open the address on your phone, choose **Add to Home Screen**, and tap the note in the Trade panel to add your API key. Give each device its own API key index, because Lighter numbers the orders of each key separately.

**Never expose this server to the internet.** It can place orders.

### Order-flow history (optional)

Without a server, order flow starts when you open the chart. The collector in `server/` records Lighter's public feed all the time, so the footprint, volume profile, liquidations and open interest also cover the past.

```sh
cd server
docker compose up -d --build
tailscale serve --bg --https=10459 http://127.0.0.1:8240
```

Then put its address in **Settings → Chart → Collector address** and reload the chart. The phone web app only connects to `*.ts.net` addresses; for another domain, change `connect-src` in `web/serve.py`.

#### Start with recorded data

[Releases](https://github.com/greeenos/bracket/releases/latest) has a one-time snapshot from our own collector, so your charts don't start empty:

| | |
|---|---|
| File | `lighter-orderflow-2026-12-20_2026-12-31.tar` (43 MB) |
| Period | 20–31 December 2026, UTC. The first day is partial |
| `fp/` | Footprint: volume bought and sold per minute and price, for the busiest markets |
| `liq/` | Every recorded liquidation in those markets |
| `oi/` | Open interest per minute, for every Lighter market |
| Format | Parquet, one file per day |

Unpack it before the first start of the collector:

```sh
cd server
mkdir -p data && tar xf ~/Downloads/lighter-orderflow-2026-12-20_2026-12-31.tar -C data
docker compose up -d --build
```

**The snapshot will not be updated.** From then on your own collector records and keeps the data, and the days between the snapshot and your first start stay empty. Price candles are not in it: Bracket loads their history from Lighter.

By default it records the 12 busiest markets plus BTC, ETH and SOL. Set `MARKETS` or `TOP` in `server/compose.yml` to change that.

## Keys

| Key | Action |
|---|---|
| `S` | Stop loss at the cursor |
| `L` or `E` | Limit order, ENTRY at the cursor |
| `M` | Market order |
| any other letter, `⌘K` | Symbol search |
| `1`–`9` | Change the interval |
| `/` | Indicators |
| `⌥T` `⌥H` `⌥J` `⌥V` `⌥F` | Trend line, horizontal line, horizontal ray, vertical line, Fibonacci |
| `?` | All shortcuts |

`S`, `L`, `E` and `M` only set up the order. Nothing is sent until you press **Open Long** or **Open Short**.

## Know the limits

- A stop loss is a limit order up to 1 % past its trigger, because Lighter refuses one too far from it. If the price jumps over that, the position stays open. The apps say so, while they are open.
- Lighter's servers hold your SL and TP. Break-even, the fast stop, daily loss and losing streak only work while the app is open.

## Your data and keys

- Bracket talks to Lighter's public API, and to your own servers if you run them. Nothing else.
- Settings, layout and drawings stay in your browser or on your computer. The Mac app encrypts them; the Windows app encrypts only the API key. Chrome may sync the extension's settings through your browser profile.
- The API key is used to open and close positions, cancel orders, move a stop and set leverage. Bracket's code never calls Lighter's withdraw or transfer functions.
- Lighter is not available everywhere. Whether you may use it where you live is up to you to check.

## Phone

<img src="docs/phone.png" alt="Bracket on a phone: chart on top, Trade panel below" width="300">

## Development

There is no framework and no build step for the extension: edit a file in `extension/` and reload it.

| Path | What |
|---|---|
| `extension/app.*`, `pane.js` | The terminal and one chart |
| `extension/orderflow.js`, `depth.js`, `indicators.js`, `drawings.js`, `stats.js` | Order flow, depth heatmap, indicators, drawings, trade statistics |
| `extension/lighter.js` | Lighter's public API and WebSocket |
| `extension/calc.js` | Sizing, fees, trade history: pure functions |
| `extension/rr-*.js`, `site-lighter.js`, `bridge.js` | What runs on Lighter's own page |
| `mac/` | Swift shell, order engine and Lighter's signing library |
| `web/` | The phone web app and its server |
| `win/` | The Windows app: a WebView2 window around the web app |
| `server/` | The order-flow collector |
| `tools/screenshots.cjs` | Takes the pictures in this README |

```sh
npm install
npm test
```

The tests drive Brave or Vivaldi on a Mac. Set `BRACKET_CHROME` to the path of another Chromium browser if you have neither. No test sends a real order.

Bug reports and pull requests are welcome.

## License

[MIT](LICENSE). Bracket includes:

- [TradingView Lightweight Charts™](https://github.com/tradingview/lightweight-charts), Apache 2.0. Charts by [TradingView](https://www.tradingview.com/).
- Interface icons from [Streamline](https://www.streamlinehq.com/) Flex, CC BY 4.0, some redrawn or added.
- Lighter's signing library from [lighter-python](https://github.com/elliottech/lighter-python), Apache 2.0 (`mac/vendor/`).
