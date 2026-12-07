// Minimalist Via-style browser window inside Electron desktop app.
// Supports direct capturePage() JPEG streaming straight into DJI Goggles 3 without OS screen pickers,
// and direct joystick navigation (scroll / back / forward / click) from inside the goggles.

const { BrowserWindow } = require("electron");

const VIA_HOME_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>Via 极简浏览器 · G3 伴侣</title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#f2f2f7;color:#1c1c1e;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",sans-serif;padding:24px}
    .logo{font-size:44px;font-weight:700;letter-spacing:-0.03em;margin-bottom:20px;color:#1c1c1e}
    .logo span{color:#007aff}
    form{width:100%;max-width:560px;display:flex;gap:8px;margin-bottom:28px}
    input{flex:1;padding:12px 18px;border-radius:999px;border:1px solid rgba(60,60,67,0.14);background:#ffffff;color:#1c1c1e;font-size:15px;outline:none;box-shadow:0 2px 10px rgba(0,0,0,0.04)}
    input:focus{border-color:#007aff;box-shadow:0 0 0 3px rgba(0,122,255,0.14)}
    button{padding:0 22px;border-radius:999px;border:none;background:#007aff;color:#fff;font-size:14px;font-weight:600;cursor:pointer;transition:transform 150ms cubic-bezier(0.23,1,0.32,1)}
    button:active{transform:scale(0.97)}
    .grid{display:grid;grid-template-columns:repeat(4,minmax(90px,1fr));gap:12px;width:100%;max-width:560px}
    a{display:flex;flex-direction:column;align-items:center;justify-content:center;padding:15px 8px;border-radius:16px;background:#ffffff;border:1px solid rgba(60,60,67,0.08);color:#1c1c1e;text-decoration:none;font-size:13.5px;font-weight:500;box-shadow:0 2px 8px rgba(0,0,0,0.03);transition:transform 160ms cubic-bezier(0.23,1,0.32,1),box-shadow 160ms ease}
    a:hover{transform:translateY(-2px);box-shadow:0 6px 18px rgba(0,0,0,0.06)}
    .hint{margin-top:26px;font-size:12.5px;color:#8e8e93;text-align:center}
  </style>
</head>
<body>
  <div class="logo">V<span>i</span>a</div>
  <form id="f"><input id="q" placeholder="搜索或输入网址…" autofocus><button type="submit">前往</button></form>
  <div class="grid">
    <a href="https://www.bilibili.com">哔哩哔哩</a>
    <a href="https://m.youtube.com">YouTube</a>
    <a href="https://github.com">GitHub</a>
    <a href="https://www.baidu.com">百度</a>
    <a href="https://www.bing.com">必应</a>
    <a href="https://www.zhihu.com">知乎</a>
    <a href="https://toolya.dev">Toolya</a>
    <a href="https://tinkerglass.org">Tinkerglass</a>
  </div>
  <p class="hint">Via 极简模式 · 可在 G3 控制台一键投屏本窗口到眼镜，并用眼镜五向摇杆上下翻页/后退</p>
  <script>
    document.getElementById("f").onsubmit = e => {
      e.preventDefault();
      const v = document.getElementById("q").value.trim();
      if (!v) return;
      if (/^https?:\\/\\//i.test(v)) location.href = v;
      else if (/^[\\w-]+\\.[a-z]{2,}/i.test(v)) location.href = "https://" + v;
      else location.href = "https://www.bing.com/search?q=" + encodeURIComponent(v);
    };
  </script>
</body>
</html>`;

class ViaBrowserController {
  constructor(onFrame, onState) {
    this.onFrame = onFrame; // (jpegBuffer) => void
    this.onState = onState; // ({ open, streaming, url }) => void
    this.win = null;
    this.streaming = false;
    this.timer = null;
  }

  open(initialUrl) {
    if (this.win && !this.win.isDestroyed()) {
      this.win.show();
      this.win.focus();
      if (initialUrl) this.navigate(initialUrl);
      return { ok: true };
    }
    const win = new BrowserWindow({
      title: "Via 极简浏览器 · G3 伴侣",
      width: 1280,
      height: 720,
      backgroundColor: "#101419",
      autoHideMenuBar: true,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    this.win = win;
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) win.loadURL(url);
      return { action: "deny" };
    });
    win.webContents.on("did-navigate", (_e, url) => this.emitState(url));
    win.webContents.on("did-navigate-in-page", (_e, url) => this.emitState(url));
    win.on("closed", () => {
      this.stopStream();
      this.win = null;
      this.emitState("");
    });

    if (initialUrl && /^https?:\/\//i.test(initialUrl)) {
      void win.loadURL(initialUrl);
    } else {
      void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(VIA_HOME_HTML)}`);
    }
    this.emitState();
    return { ok: true };
  }

  navigate(input) {
    if (!this.win || this.win.isDestroyed()) this.open();
    const raw = String(input || "").trim();
    if (!raw) {
      void this.win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(VIA_HOME_HTML)}`);
      return { ok: true };
    }
    let target = raw;
    if (!/^https?:\/\//i.test(target)) {
      target = /^[\w-]+\.[a-z]{2,}/i.test(target)
        ? `https://${target}`
        : `https://www.bing.com/search?q=${encodeURIComponent(target)}`;
    }
    void this.win.loadURL(target);
    return { ok: true, url: target };
  }

  action(name) {
    if (!this.win || this.win.isDestroyed()) return { error: "Via 浏览器未打开。" };
    const wc = this.win.webContents;
    if (name === "back" && wc.canGoBack()) wc.goBack();
    else if (name === "forward" && wc.canGoForward()) wc.goForward();
    else if (name === "reload") wc.reload();
    else if (name === "home") void this.win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(VIA_HOME_HTML)}`);
    return { ok: true };
  }

  startStream(fps = 18, quality = 68) {
    if (!this.win || this.win.isDestroyed()) this.open();
    if (this.streaming) return { ok: true };
    this.streaming = true;
    this.emitState();
    let busy = false;
    const interval = Math.max(33, Math.round(1000 / Math.min(30, Math.max(5, fps))));
    this.timer = setInterval(async () => {
      if (!this.streaming || busy || !this.win || this.win.isDestroyed()) return;
      busy = true;
      try {
        const image = await this.win.webContents.capturePage();
        if (this.streaming && !image.isEmpty()) {
          this.onFrame(image.toJPEG(quality));
        }
      } catch { /* ignore transient capture errors */ }
      finally { busy = false; }
    }, interval);
    return { ok: true };
  }

  stopStream() {
    this.streaming = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.emitState();
    return { ok: true };
  }

  /** Direct Goggles 3 joystick control of the Via browser window. */
  handleStickEvent(eventText) {
    if (!this.win || this.win.isDestroyed() || typeof eventText !== "string") return;
    const isPress = eventText.endsWith("· 按下") || eventText.endsWith("· 拨动");
    if (!isPress) return;
    const wc = this.win.webContents;
    if (eventText.startsWith("上")) void wc.executeJavaScript("window.scrollBy({top:-360,behavior:'smooth'})");
    else if (eventText.startsWith("下")) void wc.executeJavaScript("window.scrollBy({top:360,behavior:'smooth'})");
    else if (eventText.startsWith("左") || eventText.startsWith("返回")) { if (wc.canGoBack()) wc.goBack(); }
    else if (eventText.startsWith("右")) { if (wc.canGoForward()) wc.goForward(); }
  }

  emitState(url) {
    const open = Boolean(this.win && !this.win.isDestroyed());
    const currentUrl = url ?? (open ? this.win.webContents.getURL() : "");
    this.onState({
      open,
      streaming: this.streaming,
      url: currentUrl.startsWith("data:") ? "via://home" : currentUrl,
    });
  }

  dispose() {
    this.stopStream();
    if (this.win && !this.win.isDestroyed()) this.win.close();
    this.win = null;
  }
}

module.exports = { ViaBrowserController };
