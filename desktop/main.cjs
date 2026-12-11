const {
  app, BrowserWindow, desktopCapturer, dialog, ipcMain, Menu,
  nativeImage, net, protocol, session, shell, Tray,
} = require("electron");
const { createSocket } = require("node:dgram");
const { once } = require("node:events");
const { writeFileSync } = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { openPoseReceiver } = require("./pose.cjs");
const { PcInputController } = require("./pc-control.cjs");
const { PhoneBridge } = require("./phone-relay.cjs");
const { ViaBrowserController } = require("./via-browser.cjs");

const appUrl = "g3-console://local/";
const smoke = process.argv.includes("--smoke-check");
let window;
let tray;
let receiver;
let binding;
let readingStick = false;
let quitting = false;
let pcControl;
let phoneBridge;
let viaBrowser;

protocol.registerSchemesAsPrivileged([{
  scheme: "g3-console",
  privileges: { standard: true, secure: true, supportFetchAPI: true },
}]);

function isAppPage(value) {
  return typeof value === "string" && (value === appUrl.slice(0, -1) || value.startsWith(appUrl));
}

function trustedFrame(frame) {
  return window && frame === window.webContents.mainFrame && isAppPage(frame.url);
}

function setupProtocol() {
  const root = path.join(__dirname, "..", "dist", "site");
  protocol.handle("g3-console", request => {
    const url = new URL(request.url);
    const filename = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const allowed = /^(?:index\.html|NOTICE|LICENSE|THIRD-PARTY-NOTICES|g3-console-source\.zip|eyepiece-headtrack-arm64|assets\/[\w.-]+\.(?:js|css))$/;
    if (url.host !== "local" || !allowed.test(filename) || request.method !== "GET") {
      return new Response("Not found", { status: 404 });
    }
    return net.fetch(pathToFileURL(path.join(root, filename)).toString());
  });
}

function setupPermissions() {
  const ses = session.defaultSession;
  ses.setPermissionCheckHandler((contents, permission, origin, details) =>
    contents === window?.webContents && isAppPage(origin) && details.isMainFrame !== false &&
    (permission === "usb" || permission === "display-capture"),
  );
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(contents === window?.webContents && details.isMainFrame && isAppPage(details.requestingUrl) &&
      (permission === "usb" || permission === "display-capture"));
  });
  ses.on("select-usb-device", (event, details, callback) => {
    event.preventDefault();
    if (!trustedFrame(details.frame)) return callback();
    const devices = details.deviceList.filter(device => device.vendorId === 0x2ca3 && device.productId === 0x0020);
    if (!devices.length) return callback();
    const names = devices.map((device, index) => device.productName || `飞行眼镜 ${index + 1}`);
    dialog.showMessageBox(window, {
      type: "question", title: "连接飞行眼镜", message: "请选择要连接的 G3。",
      buttons: [...names, "取消"], cancelId: names.length, noLink: true,
    }).then(({ response }) => callback(devices[response]?.deviceId), () => callback());
  });
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    if (!trustedFrame(request.frame) || !request.userGesture || !request.videoRequested) return callback(null);
    let selection;
    try {
      const sources = await desktopCapturer.getSources({
        types: ["screen", "window"], thumbnailSize: { width: 0, height: 0 },
      });
      if (sources.length) {
        const names = sources.map(item => item.name);
        const { response } = await dialog.showMessageBox(window, {
          type: "question", title: "选择投屏画面", message: "请选择要共享的屏幕或窗口。",
          buttons: [...names, "取消"], cancelId: names.length, noLink: true,
        });
        selection = sources[response];
      }
    } catch { /* The capture source may close while the picker is open. */ }
    callback(selection && trustedFrame(request.frame) ? { video: selection } : null);
  });
}

function setupTelemetry() {
  ipcMain.handle("pose:start", async (event, port) => {
    if (!trustedFrame(event.senderFrame) || !Number.isInteger(port) || port < 1024 || port > 65535) {
      return { error: "请选择 1024 至 65535 之间的端口。" };
    }
    if (receiver || binding) return { error: "头追监听正在运行。" };
    binding = openPoseReceiver(port, message => {
      if (message.type === "error") receiver = undefined;
      if (window && !window.isDestroyed()) window.webContents.send("pose:update", message);
    });
    try {
      receiver = await binding;
      return {};
    } catch (error) {
      return { error: error.code === "EADDRINUSE" ? "端口已被占用，请选择另一个端口。" : "无法启动本机 UDP 监听。" };
    } finally { binding = undefined; }
  });
  ipcMain.handle("pose:stop", event => {
    if (!trustedFrame(event.senderFrame)) return;
    receiver?.close();
    receiver = undefined;
  });
  ipcMain.on("stick:active", (event, active) => {
    if (trustedFrame(event.senderFrame) && typeof active === "boolean") readingStick = active;
  });

  // Goggles 3 -> PC / Phone / Via remote control
  pcControl = new PcInputController();
  phoneBridge = new PhoneBridge(
    (buffer, mime) => {
      if (window && !window.isDestroyed()) {
        window.webContents.send("phone:frame", { data: new Uint8Array(buffer), mime });
      }
    },
    info => {
      if (window && !window.isDestroyed()) window.webContents.send("phone:status", info);
    },
  );
  viaBrowser = new ViaBrowserController(
    jpeg => {
      if (window && !window.isDestroyed()) window.webContents.send("via:frame", new Uint8Array(jpeg));
    },
    state => {
      if (window && !window.isDestroyed()) window.webContents.send("via:state", state);
    },
  );

  ipcMain.on("control:stick", (event, text) => {
    if (!trustedFrame(event.senderFrame)) return;
    pcControl.handleStickEvent(text);
    phoneBridge.controlAndroidPhone(text);
    if (viaBrowser.streaming) viaBrowser.handleStickEvent(text);
  });
  ipcMain.on("control:pose", (event, angles) => {
    if (!trustedFrame(event.senderFrame)) return;
    pcControl.handlePoseSample(angles);
  });
  ipcMain.on("control:motion3-ptr", (event, pos) => {
    if (!trustedFrame(event.senderFrame) || !pos) return;
    pcControl.handleMotion3Pointer(pos.nx, pos.ny);
  });
  ipcMain.on("control:motion3-act", (event, action) => {
    if (!trustedFrame(event.senderFrame)) return;
    pcControl.handleMotion3Action(action);
  });
  ipcMain.handle("control:start", (event, opts) =>
    trustedFrame(event.senderFrame) ? pcControl.start(opts) : { error: "未授权调用" });
  ipcMain.handle("control:config", (event, opts) =>
    trustedFrame(event.senderFrame) ? pcControl.updateConfig(opts) : { error: "未授权调用" });
  ipcMain.handle("control:stop", event =>
    trustedFrame(event.senderFrame) ? pcControl.stop() : { error: "未授权调用" });

  // Phone-to-Goggles bridge (LAN + Android USB)
  ipcMain.handle("phone:lan-start", (event, port) =>
    trustedFrame(event.senderFrame) ? phoneBridge.startLan(Number(port) || 8775) : { error: "未授权调用" });
  ipcMain.handle("phone:lan-stop", event =>
    trustedFrame(event.senderFrame) ? phoneBridge.stopLan() : { error: "未授权调用" });
  ipcMain.handle("phone:usb-list", event =>
    trustedFrame(event.senderFrame) ? phoneBridge.listAndroidPhones() : { error: "未授权调用", devices: [] });
  ipcMain.handle("phone:usb-start", (event, serial) =>
    trustedFrame(event.senderFrame) ? phoneBridge.startAndroidUsb(serial) : { error: "未授权调用" });
  ipcMain.handle("phone:usb-stop", event =>
    trustedFrame(event.senderFrame) ? phoneBridge.stopAndroidUsb() : { error: "未授权调用" });

  // Via-style minimalist browser
  ipcMain.handle("via:open", (event, url) =>
    trustedFrame(event.senderFrame) ? viaBrowser.open(url) : { error: "未授权调用" });
  ipcMain.handle("via:navigate", (event, url) =>
    trustedFrame(event.senderFrame) ? viaBrowser.navigate(url) : { error: "未授权调用" });
  ipcMain.handle("via:action", (event, name) =>
    trustedFrame(event.senderFrame) ? viaBrowser.action(name) : { error: "未授权调用" });
  ipcMain.handle("via:stream-start", (event, fps, quality) =>
    trustedFrame(event.senderFrame) ? viaBrowser.startStream(fps, quality) : { error: "未授权调用" });
  ipcMain.handle("via:stream-stop", event =>
    trustedFrame(event.senderFrame) ? viaBrowser.stopStream() : { error: "未授权调用" });
}

function showWindow() {
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function setupTray() {
  const size = 16;
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 2; y < 14; y++) {
    for (let x = 1; x < 15; x++) {
      if ((x < 3 || x > 12) && (y < 4 || y > 11)) continue;
      const lens = y > 5 && y < 10 && ((x > 3 && x < 7) || (x > 8 && x < 12));
      pixels.writeUInt32LE(lens ? 0xff243124 : 0xffffdc9b, (y * size + x) * 4);
    }
  }
  tray = new Tray(nativeImage.createFromBitmap(pixels, { width: size, height: size }));
  tray.setToolTip("G3 控制台");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "打开 G3 控制台", click: showWindow },
    { label: "退出", click: () => app.quit() },
  ]));
  tray.on("double-click", showWindow);
}

function createWindow() {
  Menu.setApplicationMenu(null);
  window = new BrowserWindow({
    title: "G3 控制台",
    width: 1120, height: 820, minWidth: 430, minHeight: 560,
    backgroundColor: "#f2f2f7", show: false,
    webPreferences: {
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      backgroundThrottling: false, spellcheck: false, preload: path.join(__dirname, "preload.cjs"),
    },
  });
  window.webContents.setWindowOpenHandler(({url}) => {
    if (url === "https://github.com/lingxin14520/g3-console/releases/tag/v0.1.0") void shell.openExternal(url);
    return {action:"deny"};
  });
  window.webContents.on("will-frame-navigate", event => {
    if (!event.isMainFrame || !isAppPage(event.url)) event.preventDefault();
  });
  window.on("close", event => {
    if (!quitting && (receiver || binding || readingStick)) {
      event.preventDefault();
      window.hide();
    }
  });
  window.on("closed", () => { window = undefined; });
  if (!smoke) window.once("ready-to-show", showWindow);
  return window.loadURL(appUrl);
}

async function checkDesktop() {
  const endpoint = createSocket("udp4");
  endpoint.bind(0, "127.0.0.1");
  await once(endpoint, "listening");
  const { port } = endpoint.address();
  endpoint.close();
  const send = createSocket("udp4");
  try {
    await window.webContents.executeJavaScript(`
      if (!isSecureContext || !navigator.usb || document.querySelector("#telemetry").hidden) throw Error("Renderer unavailable");
      document.querySelector("#pose-port").value = ${port};
      document.querySelector("#pose-toggle").click();
    `);
    const packet = Buffer.alloc(48);
    [1, 2, 3, 12.5, -4.25, 7].forEach((value, index) => packet.writeDoubleLE(value, index * 8));
    for (let attempt = 0; attempt < 30; attempt++) {
      send.send(packet, port, "127.0.0.1");
      await new Promise(resolve => setTimeout(resolve, 70));
      const shown = await window.webContents.executeJavaScript('document.querySelector("#pose-yaw").textContent');
      if (shown === "12.5°") {
        window.close();
        if (window.isDestroyed() || window.isVisible()) throw Error("Background window state");
        send.send(packet, port, "127.0.0.1");
        await new Promise(resolve => setTimeout(resolve, 100));
        return "WebUSB present, OpenTrack UDP received, tray background active.";
      }
    }
    throw Error("Pose UI did not receive data");
  } finally { send.close(); }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.on("before-quit", () => {
    quitting = true;
    receiver?.close();
    if (binding) void binding.then(active => active.close(), () => {});
    pcControl?.dispose();
    phoneBridge?.dispose();
    viaBrowser?.dispose();
    tray?.destroy();
  });
  app.on("window-all-closed", () => app.quit());
  app.whenReady().then(async () => {
    setupProtocol();
    setupPermissions();
    setupTelemetry();
    setupTray();
    await createWindow();
    if (smoke) {
      const result = await checkDesktop();
      const output = process.argv.find(arg => arg.startsWith("--smoke-output="))?.slice(15);
      if (output) writeFileSync(output, result);
      app.quit();
    }
  }).catch(error => {
    console.error(error);
    const output = smoke && process.argv.find(arg => arg.startsWith("--smoke-output="))?.slice(15);
    if (output) writeFileSync(output, String(error.stack ?? error));
    app.exit(1);
  });
}
