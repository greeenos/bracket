// Bracket for Mac: the extension's terminal (extension/app.html) in a window of its own, without a browser.
//  - Opens only after Touch ID (or the Mac's password). The pages are served from the app bundle as bracket://app/…
//  - What the pages store (settings, layout, drawings, wallet address) is one AES-256-GCM file; WebKit itself keeps nothing.
//  - Orders: mac/engine.js sizes them in the page, this file signs them with Lighter's own library and sends them. The API
//    key lives in the Keychain and never reaches a page; a page can ask for an entry with its stop and target, nothing else.
// Build: sh mac/build.sh. Check without the lock, the Keychain or any order: Bracket --selftest shot.png ["javascript"]
import Cocoa
import CryptoKit
import LocalAuthentication
import WebKit

struct Problem: LocalizedError { let text: String; init(_ t: String) { text = t }; var errorDescription: String? { text } }

enum Keychain {
  static func query(_ name: String) -> [String: Any] { [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "local.bracket.terminal", kSecAttrAccount as String: name] }
  static func read(_ name: String) -> (Data?, OSStatus) {
    var q = query(name), out: CFTypeRef?
    q[kSecReturnData as String] = true
    let status = SecItemCopyMatching(q as CFDictionary, &out)
    return (status == errSecSuccess ? out as? Data : nil, status)
  }
  static func write(_ name: String, _ data: Data?) -> Bool {
    SecItemDelete(query(name) as CFDictionary)
    guard let data else { return true }
    var q = query(name)
    q[kSecValueData as String] = data; q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
  }
}

// chrome.storage of the pages: area -> key -> the value as JSON text. Sealed with AES-256-GCM on every change.
final class Vault {
  var areas: [String: [String: String]] = ["sync": [:], "local": [:]]
  let file: URL, key: SymmetricKey
  init(file: URL, key: SymmetricKey) throws {
    self.file = file; self.key = key
    guard FileManager.default.fileExists(atPath: file.path) else { return }
    areas = try JSONDecoder().decode([String: [String: String]].self, from: AES.GCM.open(AES.GCM.SealedBox(combined: Data(contentsOf: file)), using: key))
  }
  // The real one: ~/Library/Application Support/Bracket/store.bin, its key in the Keychain. A key that can't be read is
  // never replaced while the file exists: a new key would make the saved data unreadable for good.
  static func open() throws -> Vault {
    let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Bracket")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let file = dir.appendingPathComponent("store.bin"), (data, status) = Keychain.read("store")
    if let data { return try Vault(file: file, key: SymmetricKey(data: data)) }
    guard status == errSecItemNotFound, !FileManager.default.fileExists(atPath: file.path) else {
      throw Problem("The key to Bracket's saved data can't be read from the Keychain (status \(status)). Nothing was changed. To start over, delete \(file.path).")
    }
    let key = SymmetricKey(size: .bits256)
    guard Keychain.write("store", key.withUnsafeBytes { Data($0) }) else { throw Problem("Couldn't save a key to the Keychain.") }
    return try Vault(file: file, key: key)
  }
  func save() {
    do { try AES.GCM.seal(JSONEncoder().encode(areas), using: key).combined!.write(to: file, options: .atomic) } catch { NSLog("Bracket: saving failed: \(error)") }
  }
}

struct Cred: Codable { var account: Int64, keyIndex: Int32, key: String }
struct Leg { var trigger: UInt32, price: UInt32 }
struct Bracket { var market: Int64, isAsk: Bool, base: Int64, price: UInt32, ioc: Bool, sl: Leg, tp: Leg? }
// A trade's resting stop-loss order as Lighter lists it: trigger as a price, ticks = the same in price ticks.
struct Stop { var market: Int64, index: Int64, size: Int64, isAsk: Bool, trigger: Double, ticks: Int64 }

// Lighter with an API key: one signer client, one order group at a time, everything on its own queue.
final class Lighter {
  static let api = "https://mainnet.zklighter.elliot.ai", chain: Int32 = 304
  let queue = DispatchQueue(label: "lighter")
  private var cred: Cred?, nonce: Int64?
  private var token = "", tokenUntil = 0.0 // Lighter's login token for reading the account's own orders, made by the signer
  private let http = URLSession(configuration: .ephemeral)

  static func take(_ p: UnsafeMutablePointer<CChar>?) -> String? { guard let p else { return nil }; defer { Free(p) }; return String(cString: p) }

  // nil = the key is loaded (and, with check, is the one registered for that account on Lighter); otherwise why not.
  func connect(_ c: Cred, check: Bool) -> String? {
    cred = nil; nonce = nil; tokenUntil = 0
    let made = c.key.withCString { k in Lighter.api.withCString { u in Lighter.take(CreateClient(UnsafeMutablePointer(mutating: u), UnsafeMutablePointer(mutating: k), Lighter.chain, c.keyIndex, c.account)) } }
    if let made { return made }
    if check, let wrong = Lighter.take(CheckClient(c.keyIndex, c.account)) { return wrong }
    cred = c
    return nil
  }

  private func request(_ path: String, form: [String: String]? = nil, auth: String? = nil) -> (Int, [String: Any]) {
    var r = URLRequest(url: URL(string: Lighter.api + path)!)
    r.timeoutInterval = 10
    if let auth { r.setValue(auth, forHTTPHeaderField: "Authorization") }
    if let form {
      let safe = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
      r.httpMethod = "POST"; r.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
      r.httpBody = form.map { "\($0)=\($1.addingPercentEncoding(withAllowedCharacters: safe)!)" }.joined(separator: "&").data(using: .utf8)
    }
    let done = DispatchSemaphore(value: 0)
    var out: (Int, [String: Any]) = (0, [:])
    http.dataTask(with: r) { data, resp, _ in
      out = ((resp as? HTTPURLResponse)?.statusCode ?? 0, (data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:])
      done.signal()
    }.resume()
    done.wait()
    return out
  }

  // The entry with its stop loss and take profit as one transaction (Lighter's grouped orders, as in lighter-python's
  // create_grouped_ioc_with_attached_sl_tp): the stop and the target are reduce-only, take the size the entry filled,
  // and one cancels the other. Without a target: entry + stop.
  func sign(_ o: Bracket, nonce: Int64, _ c: Cred) -> (UInt8, String?, String?) {
    let exit = { (type: UInt8, l: Leg) in CreateOrderTxReq(MarketIndex: o.market, ClientOrderIndex: 0, BaseAmount: 0, Price: l.price, IsAsk: o.isAsk ? 0 : 1, Type: type, TimeInForce: 1, ReduceOnly: 1, TriggerPrice: l.trigger, OrderExpiry: -1) }
    var orders = [CreateOrderTxReq(MarketIndex: o.market, ClientOrderIndex: 0, BaseAmount: o.base, Price: o.price, IsAsk: o.isAsk ? 1 : 0, Type: 0, TimeInForce: o.ioc ? 0 : 1, ReduceOnly: 0, TriggerPrice: 0, OrderExpiry: o.ioc ? 0 : -1)]
    if let tp = o.tp { orders.append(exit(5, tp)) } // 5 = take profit limit, 3 = stop loss limit
    orders.append(exit(3, o.sl))
    let r = SignCreateGroupedOrders(o.tp == nil ? 1 : 3, &orders, Int32(orders.count), 0, 0, 0, 0, 0, 0, nonce, c.keyIndex, c.account)
    let err = Lighter.take(r.err), info = Lighter.take(r.txInfo)
    _ = Lighter.take(r.txHash); _ = Lighter.take(r.messageToSign)
    return (r.txType, info, err)
  }
  // The market's one resting reduce-only stop-loss order, from Lighter's own list of the account's orders (private, so
  // read with a 10-minute token the signer makes from the key). (nil, nil) = there is none; (nil, why) = not readable.
  func stop(_ market: Int64) -> (Stop?, String?) {
    let (orders, why) = orders(market)
    guard let orders else { return (nil, why) }
    return Lighter.theStop(orders, market)
  }
  // One market's active orders, or the latest completed orders for matching fills in History.
  func orders(_ market: Int64?) -> ([[String: Any]]?, String?) {
    guard let c = cred else { return (nil, "no API key loaded") }
    let now = Date().timeIntervalSince1970
    if now > tokenUntil {
      let r = CreateAuthToken(Int64(now) + 600, c.keyIndex, c.account), t = Lighter.take(r.str), err = Lighter.take(r.err)
      guard err == nil, let t, !t.isEmpty else { return (nil, "no login token (\(err ?? "empty"))") }
      token = t; tokenUntil = now + 480
    }
    let path = market.map { "accountActiveOrders?account_index=\(c.account)&market_id=\($0)" } ?? "accountInactiveOrders?account_index=\(c.account)&limit=100"
    let (status, j) = request("/api/v1/" + path, auth: token)
    guard (j["code"] as? NSNumber)?.intValue == 200 else { return (nil, status == 0 ? "no answer from Lighter" : "\(j["message"] ?? "HTTP \(status)")") }
    return (j["orders"] as? [[String: Any]] ?? [], nil)
  }
  static func theStop(_ orders: [[String: Any]], _ market: Int64) -> (Stop?, String?) {
    let xs = orders.filter { ($0["market_index"] as? NSNumber)?.int64Value == market && ($0["reduce_only"] as? Bool) == true && ($0["type"] as? String ?? "").hasPrefix("stop-loss") }
    guard let o = xs.first else { return (nil, nil) }
    guard xs.count == 1 else { return (nil, "\(xs.count) stop loss orders on this market: move it on Lighter") }
    guard let index = (o["order_index"] as? NSNumber)?.int64Value, let size = (o["base_size"] as? NSNumber)?.int64Value, let isAsk = o["is_ask"] as? Bool,
          let trigger = (o["trigger_price"] as? String).flatMap(Double.init), let price = (o["price"] as? String).flatMap(Double.init), price > 0,
          let ticks = (o["base_price"] as? NSNumber)?.doubleValue else { return (nil, "the stop order could not be read") } // base_price = price in ticks
    return (Stop(market: market, index: index, size: size, isAsk: isAsk, trigger: trigger, ticks: Int64((trigger * ticks / price).rounded())), nil)
  }
  // Why the stop may not go to (trigger, price), nil = it may: whole ticks, the limit on the filling side of the trigger,
  // and only towards profit (a long's stop is a sell: it may only go up).
  static func refuse(_ s: Stop, _ trigger: Double?, _ price: Double?) -> String? {
    guard let t = trigger, let p = price, [t, p].allSatisfy({ $0 == $0.rounded() && $0 >= 1 && $0 <= 4e9 }), s.isAsk ? p <= t : p >= t else { return "the new stop doesn't add up, nothing was sent" }
    return (s.isAsk ? t > Double(s.ticks) : t < Double(s.ticks)) ? nil : "a stop only moves towards profit, nothing was sent"
  }
  // The stop order with a new trigger and limit: the same order, the same size (lighter-python's modify_order; order version 0 = none given).
  func move(_ s: Stop, _ trigger: Int64, _ price: Int64, nonce: Int64, _ c: Cred) -> (UInt8, String?, String?) {
    let r = SignModifyOrder(s.market, s.index, s.size, price, trigger, 0, 0, 0, 0, 0, 0, nonce, 0, c.keyIndex, c.account)
    let err = Lighter.take(r.err), info = Lighter.take(r.txInfo)
    _ = Lighter.take(r.txHash); _ = Lighter.take(r.messageToSign)
    return (r.txType, info, err)
  }
  // A leverage request as the page sent it, or nil: a market, whole x 1–1000, margin mode 0 (cross) or 1 (isolated).
  static func lev(_ b: [String: Any]) -> (Int64, Int32, Int32)? {
    guard let market = (b["market"] as? NSNumber)?.doubleValue, market == market.rounded(), (0...32767).contains(market),
          let lev = (b["lev"] as? NSNumber)?.doubleValue, lev == lev.rounded(), (1...1000).contains(lev),
          let mode = (b["mode"] as? NSNumber)?.intValue, mode == 0 || mode == 1 else { return nil }
    return (Int64(market), Int32(lev), Int32(mode))
  }
  // A flat request: a market and, when a position is to be closed, its size in steps, side and worst price in ticks.
  static func flat(_ b: [String: Any]) -> (Int64, (base: Int64, isAsk: Bool, price: Int32)?)? {
    guard let market = (b["market"] as? NSNumber)?.doubleValue, market == market.rounded(), (0...32767).contains(market) else { return nil }
    guard let c = b["close"] as? [String: Any] else { return b["close"] is NSNull || b["close"] == nil ? (Int64(market), nil) : nil }
    guard let base = (c["base"] as? NSNumber)?.doubleValue, base == base.rounded(), base >= 1, base <= 1e15, let isAsk = c["isAsk"] as? Bool,
          let price = (c["price"] as? NSNumber)?.doubleValue, price == price.rounded(), price >= 1, price <= 2e9 else { return nil }
    return (Int64(market), (Int64(base), isAsk, Int32(price)))
  }
  // A market's leverage (lighter-python's update_leverage: margin fraction = 10000 / leverage), keeping its margin mode.
  func leverage(_ market: Int64, _ lev: Int32, _ mode: Int32, nonce: Int64, _ c: Cred) -> (UInt8, String?, String?) {
    let r = SignUpdateLeverage(market, 10000 / lev, mode, 0, nonce, c.keyIndex, c.account)
    let err = Lighter.take(r.err), info = Lighter.take(r.txInfo)
    _ = Lighter.take(r.txHash); _ = Lighter.take(r.messageToSign)
    return (r.txType, info, err)
  }
  // Flat in one market: the position closed (reduce-only IOC, so it can never open or flip one), then its resting orders
  // cancelled. If the close fails nothing is cancelled: the stop loss stays on the position.
  // keep: only the close. An IOC may fill in part, and what is left must keep its stop loss on Lighter.
  func flat(_ market: Int64, _ close: (base: Int64, isAsk: Bool, price: Int32)?, keep: Bool) -> (Bool, String) {
    var done: [String] = []
    if let x = close {
      let (ok, msg) = send { n, c in
        let r = SignCreateOrder(market, 0, x.base, x.price, x.isAsk ? 1 : 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, n, c.keyIndex, c.account)
        let err = Lighter.take(r.err), info = Lighter.take(r.txInfo); _ = Lighter.take(r.txHash); _ = Lighter.take(r.messageToSign)
        return (r.txType, info, err)
      }
      guard ok else { return (false, "position not closed: \(msg)") }
      done.append("position closed")
    }
    if keep { return (close != nil, done.first ?? "nothing to close") }
    let (orders, why) = orders(market)
    guard let orders else { return (close != nil, (done + ["orders not read: \(why ?? "")"]).joined(separator: " · ")) }
    var failed: [String] = []
    for o in orders.filter({ ($0["market_index"] as? NSNumber)?.int64Value == market }) {
      guard let i = (o["order_index"] as? NSNumber)?.int64Value else { continue }
      let (ok, msg) = send { n, c in
        let r = SignCancelOrder(market, i, 0, n, c.keyIndex, c.account)
        let err = Lighter.take(r.err), info = Lighter.take(r.txInfo); _ = Lighter.take(r.txHash); _ = Lighter.take(r.messageToSign)
        return (r.txType, info, err)
      }
      if !ok { failed.append(msg) }
    }
    let n = orders.count - failed.count
    done.append(orders.isEmpty ? "no resting orders" : "\(n) of \(orders.count) orders cancelled\(failed.first.map { " (\($0))" } ?? "")")
    return (close != nil || failed.isEmpty, done.joined(separator: " · "))
  }
  // One signed transaction to Lighter.
  func send(_ sign: (Int64, Cred) -> (UInt8, String?, String?)) -> (Bool, String) {
    guard let c = cred else { return (false, "no API key loaded") }
    if nonce == nil {
      let (_, j) = request("/api/v1/nextNonce?account_index=\(c.account)&api_key_index=\(c.keyIndex)")
      guard let n = (j["nonce"] as? NSNumber)?.int64Value else { return (false, "no nonce from Lighter (\(j["message"] ?? "no answer")), nothing was sent") }
      nonce = n
    }
    let (type, info, err) = sign(nonce!, c)
    guard err == nil, let info, info.hasPrefix("{") else { return (false, "signing failed (\(err ?? "no result")), nothing was sent") }
    let (status, j) = request("/api/v1/sendTx", form: ["tx_type": "\(type)", "tx_info": info])
    guard status == 200, (j["code"] as? NSNumber)?.intValue == 200 else {
      nonce = nil // ask again next time: we can't know whether this one was used
      return (false, status == 0 ? "no answer from Lighter: check there whether the order exists before sending again" : "\(j["message"] ?? "HTTP \(status)")")
    }
    nonce! += 1
    return (true, j["tx_hash"] as? String ?? "")
  }
  func prefetch() { // the first order then needs one request, not two
    guard let c = cred, nonce == nil else { return }
    nonce = (request("/api/v1/nextNonce?account_index=\(c.account)&api_key_index=\(c.keyIndex)").1["nonce"] as? NSNumber)?.int64Value
  }
}

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKURLSchemeHandler, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
  let res = Bundle.main.resourceURL!
  let pages = ["app.html": ("Bracket", 1440.0, 900.0), "options.html": ("Bracket settings", 940.0, 720.0)]
  var windows: [String: NSWindow] = [:]
  var saved: URL?
  var vault: Vault!
  let lighter = Lighter()
  var cred: Cred?, ready = false, keyNote = "", connecting = false, triedAt = Date.distantPast // the API key, as the pages are told
  let testing = CommandLine.arguments.contains("--selftest")

  lazy var config: WKWebViewConfiguration = {
    let c = WKWebViewConfiguration()
    c.websiteDataStore = .nonPersistent() // no cache, cookies or page storage on disk
    c.setURLSchemeHandler(self, forURLScheme: "bracket")
    for name in ["app", "store", "trade"] { c.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: name) }
    for file in ["shim.js", "engine.js"] {
      let js = try! String(contentsOf: res.appendingPathComponent(file), encoding: .utf8)
      c.userContentController.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }
    c.preferences.isElementFullscreenEnabled = true // the terminal's full screen button
    return c
  }()

  func applicationDidFinishLaunching(_ n: Notification) {
    NSApp.appearance = NSAppearance(named: .darkAqua)
    menu()
    dockIcon()
    DistributedNotificationCenter.default().addObserver(forName: Notification.Name("AppleInterfaceThemeChangedNotification"), object: nil, queue: .main) { [weak self] _ in self?.dockIcon() }
    if testing { return selftest() }
    NSApp.activate(ignoringOtherApps: true)
    WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {} // what the first version left unencrypted
    unlock()
  }
  // Dock icon follows the system look (the app itself stays dark): night = grey B on black, day = the bundle's blue icon.
  // shortcut: only while the app runs, Finder and Launchpad always show the day icon; upgrade = an Icon Composer .icon with a dark variant.
  func dockIcon() {
    let dark = CFPreferencesCopyAppValue("AppleInterfaceStyle" as CFString, kCFPreferencesAnyApplication) as? String == "Dark"
    NSApp.applicationIconImage = dark ? Bundle.main.url(forResource: "Bracket-night", withExtension: "png").flatMap { NSImage(contentsOf: $0) } : nil
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ a: NSApplication) -> Bool { true }

  // Nothing is read or shown before Touch ID (or the Mac's password where there is no Touch ID) says yes.
  func unlock() {
    let ctx = LAContext()
    var no: NSError?
    guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &no) else { return stop("This Mac has neither Touch ID nor a password to unlock Bracket with.") }
    ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "unlock Bracket") { ok, _ in
      DispatchQueue.main.async {
        if ok { return self.start() }
        let a = NSAlert()
        a.messageText = "Bracket is locked"; a.informativeText = "Unlock it with Touch ID or your Mac's password."
        a.addButton(withTitle: "Unlock"); a.addButton(withTitle: "Quit")
        if a.runModal() == .alertFirstButtonReturn { self.unlock() } else { NSApp.terminate(nil) }
      }
    }
  }
  func stop(_ text: String) {
    let a = NSAlert()
    a.messageText = "Bracket can't open"; a.informativeText = text; a.runModal()
    NSApp.terminate(nil)
  }
  func start() {
    do { vault = try Vault.open() } catch { return stop(error.localizedDescription) }
    let (data, status) = Keychain.read("lighter")
    if let data, let c = try? JSONDecoder().decode(Cred.self, from: data) { cred = c; connect() }
    else if status != errSecItemNotFound { keyNote = "Your Lighter API key can't be read from the Keychain (status \(status))." }
    show("app.html")
  }

  // The stored API key is loaded into the signer and checked against Lighter; tried again every 10 s while that fails (offline).
  func connect() {
    guard let c = cred, !ready, !connecting, Date().timeIntervalSince(triedAt) > 10 else { return }
    connecting = true; triedAt = Date()
    lighter.queue.async {
      let why = self.lighter.connect(c, check: true)
      if why == nil { self.lighter.prefetch() }
      DispatchQueue.main.async { self.connecting = false; self.ready = why == nil; self.keyNote = why.map { "Lighter API key: \($0)" } ?? "" }
    }
  }
  // Menu Bracket > Lighter API Key…: typed here, in a native field, tried against Lighter, then kept in the Keychain.
  @objc func apiKey() {
    let a = NSAlert(), fields = [NSTextField(string: cred.map { "\($0.account)" } ?? ""), NSTextField(string: cred.map { "\($0.keyIndex)" } ?? ""), NSSecureTextField(string: "")]
    a.messageText = "Lighter API key"
    a.informativeText = "Make an API key on app.lighter.xyz and enter it here. It is checked against Lighter, kept in your Mac's Keychain and used only to sign orders: no page of this app can read it."
    let stack = NSStackView(views: zip(["Account index", "API key index", cred == nil ? "Private key" : "Private key (new)"], fields).map { label, f in
      f.widthAnchor.constraint(equalToConstant: 300).isActive = true
      return NSStackView(views: [NSTextField(labelWithString: label), f])
    })
    stack.orientation = .vertical; stack.alignment = .trailing; stack.setFrameSize(stack.fittingSize)
    a.accessoryView = stack
    a.addButton(withTitle: "Save"); a.addButton(withTitle: "Cancel")
    if cred != nil { a.addButton(withTitle: "Remove key") }
    a.window.initialFirstResponder = fields[0]
    let answer = a.runModal()
    if answer == .alertThirdButtonReturn { _ = Keychain.write("lighter", nil); cred = nil; ready = false; keyNote = ""; lighter.queue.async { _ = self.lighter.connect(Cred(account: 0, keyIndex: 0, key: ""), check: false) }; return }
    guard answer == .alertFirstButtonReturn else { return }
    let hex = fields[2].stringValue.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "0x", with: "")
    guard let account = Int64(fields[0].stringValue.trimmingCharacters(in: .whitespaces)), let index = Int32(fields[1].stringValue.trimmingCharacters(in: .whitespaces)), account >= 0, (0...254).contains(index),
          !hex.isEmpty, hex.allSatisfy(\.isHexDigit) else { return note("That doesn't look right", "The account index and the API key index are numbers, the private key is the long hexadecimal text Lighter showed when the key was made.") }
    let c = Cred(account: account, keyIndex: index, key: hex)
    lighter.queue.async {
      let why = self.lighter.connect(c, check: true)
      if why == nil { self.lighter.prefetch() }
      DispatchQueue.main.async {
        if let why { self.ready = false; self.triedAt = .distantPast; return self.note("Lighter didn't accept this key", "\(why)\n\nThe key you had before is kept.") } // connect() reloads it
        guard let data = try? JSONEncoder().encode(c), Keychain.write("lighter", data) else { return self.note("Couldn't save the key", "The Keychain refused it.") }
        self.cred = c; self.ready = true; self.keyNote = ""
      }
    }
  }
  func note(_ title: String, _ text: String) { let a = NSAlert(); a.messageText = title; a.informativeText = text; a.runModal() }

  // One window per page; asking for an open one brings it forward.
  @objc func settings() { show("options.html") }
  func show(_ page: String) {
    guard let (title, w, h) = pages[page] else { return }
    if let open = windows[page] { return open.makeKeyAndOrderFront(nil) }
    let win = NSWindow(contentRect: NSRect(x: 0, y: 0, width: w, height: h), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    let view = WKWebView(frame: .zero, configuration: config)
    view.navigationDelegate = self; view.uiDelegate = self
    view.setValue(false, forKey: "drawsBackground") // no white flash before the page paints
    win.title = title; win.identifier = NSUserInterfaceItemIdentifier(page); win.contentView = view
    win.backgroundColor = NSColor(red: 0.06, green: 0.06, blue: 0.06, alpha: 1); win.isReleasedWhenClosed = false; win.delegate = self
    win.center(); win.setFrameAutosaveName(page)
    windows[page] = win
    view.load(URLRequest(url: URL(string: "bracket://app/\(page)")!))
    win.makeKeyAndOrderFront(nil)
  }
  func windowWillClose(_ n: Notification) { if let id = (n.object as? NSWindow)?.identifier?.rawValue { windows[id] = nil } }
  @objc func reload() { (NSApp.keyWindow?.contentView as? WKWebView)?.reload() }

  // What the pages may ask for (shim.js, engine.js), and only our own pages.
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage, replyHandler reply: @escaping (Any?, String?) -> Void) {
    guard m.frameInfo.isMainFrame, m.frameInfo.securityOrigin.protocol == "bracket" else { return reply(nil, "not allowed") }
    let body = m.body as? [String: Any] ?? [:]
    switch m.name {
    case "app": if let page = m.body as? String { show(page) }; reply(nil, nil)
    case "store": reply(store(body), nil)
    case "trade": trade(body, reply)
    default: reply(nil, "unknown")
    }
  }
  // get: a whole area. set: values in, keys out; every window hears what changed (chrome.storage.onChanged).
  func store(_ b: [String: Any]) -> Any? {
    guard let area = b["area"] as? String, var now = vault.areas[area] else { return nil }
    guard b["op"] as? String == "set" else { return now }
    var changes: [String: [Any]] = [:]
    for (k, v) in b["items"] as? [String: String] ?? [:] where now[k] != v { changes[k] = [now[k] ?? NSNull(), v]; now[k] = v }
    for k in b["remove"] as? [String] ?? [] { if let old = now.removeValue(forKey: k) { changes[k] = [old, NSNull()] } }
    guard !changes.isEmpty else { return nil }
    vault.areas[area] = now; vault.save()
    let js = String(data: try! JSONSerialization.data(withJSONObject: [area, changes]), encoding: .utf8)!
    for w in windows.values { (w.contentView as? WKWebView)?.evaluateJavaScript("__storageChanged(...\(js))") }
    return nil
  }
  // status: is there a working key. open: one entry with its stop (and target), checked again here before it is signed.
  func trade(_ b: [String: Any], _ reply: @escaping (Any?, String?) -> Void) {
    if b["op"] as? String == "status" {
      connect()
      return reply(["ready": ready, "account": cred.map { NSNumber(value: $0.account) } ?? NSNull(),
        "msg": ready ? "" : keyNote.isEmpty ? (cred == nil ? "Add your Lighter API key: menu Bracket → Lighter API Key…" : "Checking your Lighter API key…") : keyNote] as [String: Any], nil)
    }
    guard let op = b["op"] as? String, ["open", "stop", "be", "lev", "flat", "exits"].contains(op) else { return reply(nil, "unknown") }
    guard !testing else { return reply(["ok": false, "msg": op == "open" ? "self-check: \(bracket(b) == nil ? "refused" : "would sign"), nothing is sent"
      : op == "lev" ? "self-check: \(Lighter.lev(b) == nil ? "refused" : "would sign"), nothing is sent"
      : op == "flat" ? "self-check: \(Lighter.flat(b) == nil ? "refused" : "would close / cancel"), nothing is sent" : "self-check: the stop isn't read or moved"], nil) }
    guard ready else { return reply(["ok": false, "msg": "no working Lighter API key"], nil) }
    if op == "exits" {
      return lighter.queue.async {
        let (orders, why) = self.lighter.orders(nil)
        var exits: [String: String] = [:]
        for o in orders ?? [] {
          guard let market = o["market_index"] as? NSNumber, let id = o["order_index"] as? NSNumber,
                let type = o["type"] as? String, o["status"] as? String == "filled" else { continue }
          if type.hasPrefix("stop-loss") { exits["\(market):\(id)"] = "SL" }
          if type.hasPrefix("take-profit") { exits["\(market):\(id)"] = "TP" }
        }
        DispatchQueue.main.async { reply(["ok": why == nil, "exits": exits, "msg": why ?? ""], nil) }
      }
    }
    // lev: the market's leverage, whole x from 1 to 1000, margin mode kept as it is (0 cross, 1 isolated). Lighter itself
    // refuses more than the market allows or a change the open position's margin can't carry.
    // flat: close the market's position (when the page sends one) and cancel its resting orders.
    if op == "flat" {
      guard let f = Lighter.flat(b) else { return reply(["ok": false, "msg": "the close doesn't add up, nothing was sent"], nil) }
      return lighter.queue.async {
        let (ok, msg) = self.lighter.flat(f.0, f.1, keep: b["keep"] as? Bool == true)
        DispatchQueue.main.async { reply(["ok": ok, "msg": msg], nil) }
      }
    }
    if op == "lev" {
      guard let l = Lighter.lev(b) else { return reply(["ok": false, "msg": "leverage is a whole number from 1x, nothing was sent"], nil) }
      return lighter.queue.async {
        let (ok, msg) = self.lighter.send { self.lighter.leverage(l.0, l.1, l.2, nonce: $0, $1) }
        DispatchQueue.main.async { reply(["ok": ok, "msg": msg], nil) }
      }
    }
    if op == "open" {
      guard let o = bracket(b) else { return reply(["ok": false, "msg": "the order doesn't add up (prices or size), nothing was sent"], nil) }
      return lighter.queue.async {
        let (ok, msg) = self.lighter.send { self.lighter.sign(o, nonce: $0, $1) }
        DispatchQueue.main.async { reply(["ok": ok, "msg": msg], nil) }
      }
    }
    // stop: what the trade's stop loss is now. be: move it, towards profit only (break-even).
    guard let market = (b["market"] as? NSNumber)?.doubleValue, market == market.rounded(), (0...32767).contains(market) else { return reply(["ok": false, "msg": "unknown market"], nil) }
    let trigger = (b["trigger"] as? NSNumber)?.doubleValue, price = (b["price"] as? NSNumber)?.doubleValue
    lighter.queue.async {
      let (s, why) = self.lighter.stop(Int64(market))
      var out: [String: Any] = ["ok": false, "msg": why ?? "no stop loss order on this market"]
      if op == "stop" { if why == nil { out = ["ok": true, "sl": s.map { $0.trigger as Any } ?? NSNull()] } }
      else if let s {
        if let no = Lighter.refuse(s, trigger, price) { out["msg"] = no }
        else { let (ok, msg) = self.lighter.send { self.lighter.move(s, Int64(trigger!), Int64(price!), nonce: $0, $1) }; out = ["ok": ok, "msg": msg] }
      }
      DispatchQueue.main.async { reply(out, nil) }
    }
  }
  func bracket(_ b: [String: Any]) -> Bracket? {
    func whole(_ v: Any?, _ max: Double) -> Double? { guard let n = (v as? NSNumber)?.doubleValue, n == n.rounded(), n >= 1, n <= max else { return nil }; return n }
    func leg(_ v: Any?) -> Leg? { guard let d = v as? [String: Any], let t = whole(d["trigger"], 4e9), let p = whole(d["price"], 4e9) else { return nil }; return Leg(trigger: UInt32(t), price: UInt32(p)) }
    guard let market = (b["market"] as? NSNumber)?.doubleValue, market == market.rounded(), (0...32767).contains(market), let isAsk = b["isAsk"] as? Bool, let ioc = b["ioc"] as? Bool,
          let base = whole(b["base"], 1e15), let price = whole(b["price"], 4e9), let sl = leg(b["sl"]) else { return nil }
    let tp = leg(b["tp"])
    if !(b["tp"] is NSNull), b["tp"] != nil, tp == nil { return nil }
    // A long's stop is below its entry and its target above the stop; a short's the other way round.
    let s: Double = isAsk ? -1 : 1
    guard s * (price - Double(sl.trigger)) > 0, tp.map({ s * (Double($0.trigger) - Double(sl.trigger)) > 0 }) ?? true else { return nil }
    return Bracket(market: Int64(market), isAsk: isAsk, base: Int64(base), price: UInt32(price), ioc: ioc, sl: sl, tp: tp)
  }

  // bracket://app/<file> = Resources/extension/<file>, nothing outside that folder.
  func webView(_ v: WKWebView, start task: WKURLSchemeTask) {
    let url = task.request.url!, root = res.appendingPathComponent("extension").standardizedFileURL, file = root.appendingPathComponent(url.path).standardizedFileURL
    guard file.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: file) else { return task.didFailWithError(URLError(.fileDoesNotExist)) }
    let type = ["html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "svg": "image/svg+xml", "png": "image/png", "woff2": "font/woff2"][file.pathExtension] ?? "application/octet-stream"
    task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": type, "Content-Length": "\(data.count)"])!)
    task.didReceive(data); task.didFinish()
  }
  func webView(_ v: WKWebView, stop task: WKURLSchemeTask) {}

  // A saved chart goes to Downloads; a link to the web opens in the browser, never inside the app.
  func webView(_ v: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    if a.shouldPerformDownload { return decisionHandler(.download) }
    if let url = a.request.url, ["http", "https"].contains(url.scheme ?? ""), a.targetFrame?.isMainFrame != false { NSWorkspace.shared.open(url); return decisionHandler(.cancel) }
    decisionHandler(.allow)
  }
  func webView(_ v: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if let url = a.request.url, ["http", "https"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
    return nil
  }
  func webView(_ v: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
  func download(_ d: WKDownload, decideDestinationUsing r: URLResponse, suggestedFilename name: String, completionHandler: @escaping (URL?) -> Void) {
    let dir = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
    var to = dir.appendingPathComponent(name) // a download fails onto an existing file: a second one in the same minute gets a number
    var n = 2
    while FileManager.default.fileExists(atPath: to.path) { to = dir.appendingPathComponent("\(n)-\(name)"); n += 1 }
    saved = to; completionHandler(to)
  }
  func downloadDidFinish(_ d: WKDownload) { if let saved { print("saved \(saved.path)") } }

  // Without an Edit menu ⌘C / ⌘V don't reach the page's inputs. No Undo there: ⌘Z belongs to the drawings.
  func menu() {
    let bar = NSMenu()
    func add(_ title: String, _ items: [(String, Selector?, String, NSEvent.ModifierFlags)]) {
      let m = NSMenu(title: title), top = NSMenuItem()
      for (t, sel, k, mods) in items {
        if sel == nil { m.addItem(.separator()); continue }
        let it = m.addItem(withTitle: t, action: sel, keyEquivalent: k); it.keyEquivalentModifierMask = mods
      }
      top.submenu = m; bar.addItem(top)
    }
    let cmd: NSEvent.ModifierFlags = .command, sep: (String, Selector?, String, NSEvent.ModifierFlags) = ("", nil, "", cmd)
    add("Bracket", [("About Bracket", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), "", cmd), sep, ("Settings…", #selector(settings), ",", cmd), ("Lighter API Key…", #selector(apiKey), "k", cmd), sep,
      ("Hide Bracket", #selector(NSApplication.hide(_:)), "h", cmd), ("Quit Bracket", #selector(NSApplication.terminate(_:)), "q", cmd)])
    add("Edit", [("Cut", #selector(NSText.cut(_:)), "x", cmd), ("Copy", #selector(NSText.copy(_:)), "c", cmd), ("Paste", #selector(NSText.paste(_:)), "v", cmd), ("Select All", #selector(NSText.selectAll(_:)), "a", cmd)])
    add("View", [("Reload", #selector(reload), "r", cmd), ("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control])])
    add("Window", [("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m", cmd), ("Close", #selector(NSWindow.performClose(_:)), "w", cmd)])
    NSApp.mainMenu = bar
  }

  // --selftest shot.png [js]: no lock, no Keychain, no order. A throwaway store and a key made on the spot stand in:
  //  1. the signer signs a sample bracket (nothing is sent), 2. the terminal loads the markets and the first chart from
  //  Lighter and runs the script if one is given, 3. the store on disk must be unreadable without its key and open with it.
  // Prints what it found and a picture of the window; exit 0 = all three, 1 = not within 40 s.
  func selftest() {
    let args = CommandLine.arguments, i = args.firstIndex(of: "--selftest")!, png = i + 1 < args.count ? args[i + 1] : "/dev/null", js = i + 2 < args.count ? args[i + 2] : nil
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("bracket-selftest-\(getpid()).bin")
    vault = try! Vault(file: file, key: SymmetricKey(size: .bits256))
    let made = GenerateAPIKey(), priv = Lighter.take(made.privateKey) ?? ""
    _ = Lighter.take(made.publicKey); _ = Lighter.take(made.err)
    let c = Cred(account: 1, keyIndex: 4, key: priv), why = lighter.connect(c, check: false)
    let sample = bracket(["market": 1, "isAsk": false, "base": 460, "price": 469500, "ioc": false, "sl": ["trigger": 468000, "price": 463320], "tp": ["trigger": 472500, "price": 467775]])
    let (type, info, err) = sample.map { lighter.sign($0, nonce: 7, c) } ?? (0, nil, "sample refused")
    print("signer: \(why ?? "client ok") · tx type \(type) · \(err ?? "signed") · \(info ?? "")")
    let refused = bracket(["market": 1, "isAsk": false, "base": 460, "price": 469500, "ioc": false, "sl": ["trigger": 471000, "price": 466290]]) == nil
    print("a long with its stop above the entry is refused: \(refused)")
    // break-even: the stop is picked out of Lighter's list (played here), moves only towards profit, and its change signs
    let held: [String: Any] = ["market_index": 1, "order_index": 9001, "type": "stop-loss-limit", "reduce_only": true, "is_ask": true, "trigger_price": "46765.0", "price": "46297.3", "base_price": 462973, "base_size": 0]
    let (st, _) = Lighter.theStop([held, held.merging(["type": "take-profit-limit"]) { $1 }, held.merging(["market_index": 0]) { $1 }], 1), two = Lighter.theStop([held, held], 1)
    let moved = st.map { lighter.move($0, 470235, 465533, nonce: 7, c) } ?? (0, nil, "sample stop not read")
    let be = st?.ticks == 467650 && two.0 == nil && two.1 != nil && Lighter.theStop([held], 5).1 == nil && moved.2 == nil && moved.1?.contains("\"TriggerPrice\":470235") == true
      && Lighter.refuse(st!, 470235, 465533) == nil && Lighter.refuse(st!, 467650, 462973) != nil && Lighter.refuse(st!, 460000, 455400) != nil && Lighter.refuse(st!, 470235, 474937) != nil && Lighter.refuse(st!, 470235.5, 465533) != nil
    let tok = CreateAuthToken(Int64(Date().timeIntervalSince1970) + 600, 4, 1), login = (Lighter.take(tok.str) ?? "").count > 20 && Lighter.take(tok.err) == nil
    print("break-even: the stop is found, signs its move, refuses a move away from profit: \(be) · login token for the order list: \(login)")
    _ = lighter.connect(Cred(account: 0, keyIndex: 0, key: ""), check: false) // the signer forgets the key again
    // BRACKET_TEST_ACCOUNT=<index>: the page is told a key is ready for that account, so its Trade panel sizes against that
    // account's public balance. Without it the panel shows the "add a key" state. Either way trade() sends nothing here.
    if let n = ProcessInfo.processInfo.environment["BRACKET_TEST_ACCOUNT"].flatMap(Int64.init) { cred = Cred(account: n, keyIndex: 4, key: ""); ready = true }
    show("app.html")
    let probe = "JSON.stringify({ ready: Object.keys(markets).length > 0 && document.querySelector('.pane .pmsg').hidden && document.querySelectorAll('.wl tbody tr').length > 0,"
      + " markets: Object.keys(markets).length, symbol: document.querySelector('.pane .lsym').innerText, status: document.querySelector('#conn span').textContent,"
      + " trade: document.querySelector('[data-k=tabMsg]')?.parentElement.innerText.replace(/\\s+/g, ' ').slice(0, 420), pageStorage: Object.keys(localStorage), note: window.note })" // note: left by the script
    var tries = 0
    Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { t in
      guard let view = self.windows["app.html"]?.contentView as? WKWebView else { return }
      tries += 1
      view.evaluateJavaScript(probe) { r, _ in
        let s = r as? String ?? ""
        if !t.isValid { return }
        if !s.contains("\"ready\":true") { if tries >= 40 { print("FAIL \(s)"); exit(1) }; return }
        t.invalidate()
        view.evaluateJavaScript(js ?? "0") { out, e in
          if js != nil { print("js: \(out ?? e?.localizedDescription ?? "")") }
          // BRACKET_TEST_WAIT=<seconds>: how long the live page runs before its picture (the order-flow layers need a while)
          DispatchQueue.main.asyncAfter(deadline: .now() + (ProcessInfo.processInfo.environment["BRACKET_TEST_WAIT"].flatMap(Double.init) ?? 2)) {
            view.takeSnapshot(with: nil) { img, _ in
              if let tiff = img?.tiffRepresentation, let data = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) { try? data.write(to: URL(fileURLWithPath: png)) }
              view.evaluateJavaScript(probe) { r, _ in
                print(r as? String ?? s); print("windows: \(self.windows.keys.sorted())")
                let raw = (try? Data(contentsOf: file)) ?? Data(), keys = self.vault.areas.values.map(\.count).reduce(0, +)
                let plain = self.vault.areas.values.flatMap(\.keys).contains { raw.range(of: Data($0.utf8)) != nil }
                let again = (try? Vault(file: file, key: self.vault.key))?.areas == self.vault.areas, other = (try? Vault(file: file, key: SymmetricKey(size: .bits256))) == nil
                print("store: \(keys) keys · readable on disk: \(plain) · opens with its key: \(again) · refuses another key: \(other)")
                try? FileManager.default.removeItem(at: file)
                exit(why == nil && err == nil && refused && be && login && keys > 0 && !plain && again && other ? 0 : 1)
              }
            }
          }
        }
      }
    }
  }
}

let app = NSApplication.shared, delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
