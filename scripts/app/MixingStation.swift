// Ableton Mixing Station.app: runs the bridge while the app runs (tablets keep reaching it at localhost:8810 through
// adb, exactly as before) and shows the same mixer in a window of its own, for a second screen on the Mac.
// Click the Dock icon or press Cmd+1 for the window; the app menu and the Dock menu show whether Live and the tablets
// are connected. Quitting stops the bridge, the adb loop and everything they started.
// Built by scripts/make-app.sh, which writes the project folder into Info.plist (MSProjectRoot).
import AppKit
import WebKit

private let port = 8810
private let appURL = URL(string: "http://localhost:\(port)/")!
private let statusURL = URL(string: "http://localhost:\(port)/status")!
/** Appended to the window's user agent, so the bridge counts it apart from tablets. */
private let userAgentTag = "MixingStationMac"
private let windowOpenKey = "windowOpen"
private let background = NSColor(srgbRed: 0x1c / 255.0, green: 0x1c / 255.0, blue: 0x1c / 255.0, alpha: 1)

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate {
  /** The bridge, in its own process group (its pid is the group id); nil once stopped. */
  private var bridge: Process?
  private var quitting = false
  private var window: NSWindow?
  private var webView: WKWebView?
  /** Live and tablet status, shown in the app menu, the Dock menu and under the window title. */
  private let statusItem = NSMenuItem(title: "Starting the bridge…", action: nil, keyEquivalent: "")
  private var pollTimer: Timer?
  private let root = Bundle.main.object(forInfoDictionaryKey: "MSProjectRoot") as? String ?? ""
  private let logPath = (NSHomeDirectory() as NSString).appendingPathComponent("Library/Logs/Ableton Mixing Station.log")

  // ---------------------------------------------------------------- life cycle
  func applicationDidFinishLaunching(_ notification: Notification) {
    buildMenu()
    if portAnswers() {
      alert("Ableton Mixing Station is already running",
            "Something else is using port \(port), most likely a bridge started from Terminal. Stop it there, then open Ableton Mixing Station again.")
      NSApp.terminate(nil)
      return
    }
    guard FileManager.default.fileExists(atPath: root + "/scripts/start.sh") else {
      alert("Project folder not found",
            "The app looks for the project in \(root.isEmpty ? "(not set)" : root). Run scripts/make-app.sh in the project folder to build the app again.")
      NSApp.terminate(nil)
      return
    }
    startBridge()
    pollTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.poll() }
    poll()
    if UserDefaults.standard.bool(forKey: windowOpenKey) { showMixer() }
  }

  /** Clicking the Dock icon opens the mixer window. */
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    showMixer()
    return true
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  func applicationWillTerminate(_ notification: Notification) {
    quitting = true
    stopBridge()
  }

  func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
    let menu = NSMenu()
    let s = NSMenuItem(title: statusItem.title, action: nil, keyEquivalent: "")
    s.isEnabled = false
    menu.addItem(s)
    menu.addItem(.separator())
    menu.addItem(withTitle: "Open Mixer Window", action: #selector(showMixer), keyEquivalent: "")
    return menu
  }

  // ---------------------------------------------------------------- bridge
  private func startBridge() {
    FileManager.default.createFile(atPath: logPath, contents: nil) // a fresh log per run, as before
    let log = FileHandle(forWritingAtPath: logPath)
    let p = Process()
    // its own process group, so quitting can stop the bridge, the adb loop and everything they started
    p.executableURL = URL(fileURLWithPath: "/usr/bin/perl")
    p.arguments = ["-e", "setpgrp(0,0); exec @ARGV", "/bin/sh", "scripts/start.sh"]
    p.currentDirectoryURL = URL(fileURLWithPath: root)
    var env = ProcessInfo.processInfo.environment
    env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + (env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin")
    p.environment = env
    p.standardInput = FileHandle.nullDevice
    p.standardOutput = log
    p.standardError = log
    p.terminationHandler = { [weak self] _ in DispatchQueue.main.async { self?.bridgeEnded() } }
    do {
      try p.run()
    } catch {
      alert("Ableton Mixing Station could not start", error.localizedDescription)
      NSApp.terminate(nil)
      return
    }
    bridge = p
  }

  private func stopBridge() {
    guard let group = bridge?.processIdentifier, group > 0 else { return }
    bridge = nil
    kill(-group, SIGTERM)
    usleep(500_000)
    kill(-group, SIGKILL)
  }

  private func bridgeEnded() {
    guard !quitting else { return }
    bridge = nil
    let tail = (try? String(contentsOfFile: logPath, encoding: .utf8))?
      .split(separator: "\n").suffix(4).joined(separator: "\n") ?? ""
    alert("Mixing Station stopped", tail.isEmpty ? "See ~/Library/Logs/Ableton Mixing Station.log" : tail)
    NSApp.terminate(nil)
  }

  /** True when something already answers on the bridge's port. */
  private func portAnswers() -> Bool {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { return false }
    defer { close(fd) }
    var addr = sockaddr_in()
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = in_port_t(UInt16(port).bigEndian)
    addr.sin_addr.s_addr = inet_addr("127.0.0.1")
    let ok = withUnsafePointer(to: &addr) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
    }
    return ok == 0
  }

  // ---------------------------------------------------------------- status
  private func poll() {
    var req = URLRequest(url: statusURL)
    req.timeoutInterval = 1
    req.cachePolicy = .reloadIgnoringLocalCacheData
    URLSession.shared.dataTask(with: req) { [weak self] data, _, _ in
      var text = "Bridge is starting…"
      if let data, let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
        let live = (o["live"] as? Bool) == true
        let tablets = o["tablets"] as? Int ?? 0
        text = "\(live ? "Live connected" : "Waiting for Live") · \(tablets == 0 ? "no tablet" : tablets == 1 ? "1 tablet" : "\(tablets) tablets")"
      }
      DispatchQueue.main.async { self?.setStatus(text) }
    }.resume()
  }

  private func setStatus(_ text: String) {
    statusItem.title = text
    window?.subtitle = text
  }

  // ---------------------------------------------------------------- mixer window
  @objc func showMixer() {
    if window == nil {
      let config = WKWebViewConfiguration()
      config.applicationNameForUserAgent = userAgentTag
      let wv = WKWebView(frame: .zero, configuration: config)
      wv.navigationDelegate = self
      wv.allowsBackForwardNavigationGestures = false
      wv.allowsMagnification = false
      wv.underPageBackgroundColor = background // Live's gray while the page loads, not white
      if #available(macOS 13.3, *) { wv.isInspectable = true }
      let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 800),
                       styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
      w.title = "Mixing Station"
      w.subtitle = statusItem.title
      w.backgroundColor = background
      w.appearance = NSAppearance(named: .darkAqua)
      w.contentView = wv
      w.contentMinSize = NSSize(width: 800, height: 480)
      w.collectionBehavior = [.fullScreenPrimary]
      w.isReleasedWhenClosed = false
      w.delegate = self
      w.center()
      w.setFrameAutosaveName("MixerWindow")
      wv.load(URLRequest(url: appURL))
      window = w
      webView = wv
    }
    window?.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    UserDefaults.standard.set(true, forKey: windowOpenKey)
  }

  /** A closed window lets go of its page, so it no longer counts as a connected screen. */
  func windowWillClose(_ notification: Notification) {
    guard (notification.object as? NSWindow) === window else { return }
    if !quitting { UserDefaults.standard.set(false, forKey: windowOpenKey) }
    webView?.stopLoading()
    webView?.navigationDelegate = nil
    window?.contentView = nil
    webView = nil
    window = nil
  }

  @objc func reloadMixer() { webView?.reloadFromOrigin() }

  @objc func openLog() { NSWorkspace.shared.open(URL(fileURLWithPath: logPath)) }

  /** The bridge may still be starting when the window opens: try again until it answers. */
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self, weak webView] in
      guard let webView, webView === self?.webView else { return }
      webView.load(URLRequest(url: appURL))
    }
  }

  // ---------------------------------------------------------------- menus
  private func buildMenu() {
    let main = NSMenu()
    let name = "Ableton Mixing Station"

    let appMenu = NSMenu()
    appMenu.addItem(withTitle: "About \(name)", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
    appMenu.addItem(.separator())
    statusItem.isEnabled = false
    appMenu.addItem(statusItem)
    appMenu.addItem(withTitle: "Open Bridge Log", action: #selector(openLog), keyEquivalent: "")
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "Hide \(name)", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    let others = appMenu.addItem(withTitle: "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
    others.keyEquivalentModifierMask = [.command, .option]
    appMenu.addItem(withTitle: "Show All", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "Quit \(name)", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    add(appMenu, title: name, to: main)

    // text fields in the page (layer, set and return names) need the standard editing commands
    let edit = NSMenu(title: "Edit")
    edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    add(edit, title: "Edit", to: main)

    let view = NSMenu(title: "View")
    view.addItem(withTitle: "Reload", action: #selector(reloadMixer), keyEquivalent: "r")
    let full = view.addItem(withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
    full.keyEquivalentModifierMask = [.command, .control]
    add(view, title: "View", to: main)

    let win = NSMenu(title: "Window")
    win.addItem(withTitle: "Mixer", action: #selector(showMixer), keyEquivalent: "1")
    win.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    win.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    add(win, title: "Window", to: main)
    NSApp.windowsMenu = win

    NSApp.mainMenu = main
  }

  private func add(_ menu: NSMenu, title: String, to main: NSMenu) {
    let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
    item.submenu = menu
    main.addItem(item)
  }

  private func alert(_ title: String, _ text: String) {
    let a = NSAlert()
    a.messageText = title
    a.informativeText = text
    NSApp.activate(ignoringOtherApps: true)
    a.runModal()
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
