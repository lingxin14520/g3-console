// Dual-mode phone-to-Goggles 3 bridge for Electron desktop:
// 1. LAN HTTP Receiver: phones (Android app / iOS / browser) POST raw JPEG frames to http://<PC-IP>:<port>/frame
// 2. Android USB ADB Capture: captures a USB-connected Android phone via local `adb` and forwards PNG/JPEG frames,
//    plus supports remote controlling that Android phone from Goggles 3 joystick (`adb shell input`).

const http = require("node:http");
const os = require("node:os");
const { execFile, spawn } = require("node:child_process");

function getLanUrls(port) {
  const urls = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family === "IPv4" && !info.internal) {
        urls.push(`http://${info.address}:${port}/`);
      }
    }
  }
  return urls.length ? urls : [`http://127.0.0.1:${port}/`];
}

const SENDER_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
  <title>G3 手机局域网投屏端</title>
  <style>
    body{margin:0;padding:18px;font-family:system-ui,-apple-system,sans-serif;background:#101419;color:#e8edf2}
    .card{background:#182029;border:1px solid #2b3847;border-radius:12px;padding:16px;margin-bottom:14px}
    h1{font-size:18px;margin:0 0 8px}
    p{font-size:13px;color:#9fb0c3;line-height:1.5;margin:6px 0}
    button,select{padding:10px 14px;border-radius:8px;border:1px solid #354659;background:#223040;color:#fff;font-size:14px;margin:4px 6px 4px 0}
    button.primary{background:#2d7ef7;border-color:#2d7ef7}
    video,canvas{width:100%;border-radius:8px;background:#000;margin-top:10px}
    #stat{font-size:13px;color:#7ee787}
  </style>
</head>
<body>
  <div class="card">
    <h1>手机 → G3 眼镜局域网投屏</h1>
    <p>本页由电脑端 G3 控制台提供。支持通过浏览器共享画面/相机，或配合「G3 手机控制台」Android App 直接后台录屏推流到本地址的 <code>/frame</code> 接口。</p>
    <div>
      <button id="cast-screen" class="primary">共享屏幕（支持时）</button>
      <button id="cast-cam">共享摄像头</button>
      <button id="stop">停止</button>
    </div>
    <p id="stat">未开始推流</p>
    <video id="v" playsinline muted autoplay></video>
  </div>
<script>
const v = document.getElementById("v");
const stat = document.getElementById("stat");
const c = document.createElement("canvas");
const ctx = c.getContext("2d");
let stream = null, running = false, frames = 0;

async function start(kind) {
  stop();
  try {
    stream = kind === "screen"
      ? await navigator.mediaDevices.getDisplayMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 20 } }, audio: false })
      : await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  } catch (e) {
    stat.textContent = "无法采集画面：" + e.message + "（若在手机浏览器提示不支持录屏，请使用 G3 Android App 的局域网推流或 USB 直连模式）";
    return;
  }
  v.srcObject = stream;
  running = true;
  frames = 0;
  loop();
}
function stop() {
  running = false;
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  stat.textContent = "已停止";
}
async function loop() {
  while (running) {
    if (v.videoWidth > 0) {
      const h = Math.min(720, v.videoHeight);
      const w = Math.round(v.videoWidth * (h / v.videoHeight));
      c.width = w; c.height = h;
      ctx.drawImage(v, 0, 0, w, h);
      const blob = await new Promise(r => c.toBlob(r, "image/jpeg", 0.65));
      if (blob && running) {
        try {
          await fetch("/frame", { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: blob });
          frames++;
          stat.textContent = "正在推流到电脑 → G3 眼镜 · 已发 " + frames + " 帧";
        } catch (e) {
          stat.textContent = "发送失败：" + e.message;
        }
      }
    }
    await new Promise(r => setTimeout(r, 50));
  }
}
document.getElementById("cast-screen").onclick = () => start("screen");
document.getElementById("cast-cam").onclick = () => start("cam");
document.getElementById("stop").onclick = stop;
</script>
</body>
</html>`;

class PhoneBridge {
  constructor(onFrame, onStatus) {
    this.onFrame = onFrame; // (jpegOrPngBuffer, mime: "image/jpeg" | "image/png") => void
    this.onStatus = onStatus; // (info) => void
    this.server = null;
    this.port = 8775;
    this.usbRunning = false;
    this.usbSerial = null;
    this.usbCursor = { x: 540, y: 960 };
  }

  startLan(port = 8775) {
    if (this.server) return Promise.resolve({ ok: true, urls: getLanUrls(this.port) });
    this.port = port;
    return new Promise(resolve => {
      const server = http.createServer((req, res) => {
        if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(SENDER_HTML);
          return;
        }
        if (req.method === "POST" && req.url === "/frame") {
          const chunks = [];
          let total = 0;
          req.on("data", chunk => {
            total += chunk.length;
            if (total <= 2 * 1024 * 1024) chunks.push(chunk);
          });
          req.on("end", () => {
            if (total > 0 && total <= 2 * 1024 * 1024) {
              this.onFrame(Buffer.concat(chunks), "image/jpeg");
            }
            res.writeHead(204, { "Access-Control-Allow-Origin": "*" });
            res.end();
          });
          return;
        }
        if (req.method === "OPTIONS") {
          res.writeHead(204, {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
          });
          res.end();
          return;
        }
        res.writeHead(404);
        res.end("Not found");
      });
      server.on("error", err => {
        resolve({ error: err.code === "EADDRINUSE" ? "端口已被占用，请更换端口。" : err.message });
      });
      server.listen(port, "0.0.0.0", () => {
        this.server = server;
        const urls = getLanUrls(port);
        this.onStatus({ source: "lan", active: true, urls });
        resolve({ ok: true, urls });
      });
    });
  }

  stopLan() {
    if (this.server) {
      this.server.close();
      this.server = null;
    }
    this.onStatus({ source: "lan", active: false });
    return { ok: true };
  }

  listAndroidPhones() {
    return new Promise(resolve => {
      execFile("adb", ["devices", "-l"], { windowsHide: true, timeout: 4000 }, (err, stdout) => {
        if (err) {
          resolve({ error: "本机未检测到 adb 命令。请安装 Android Platform-Tools 并加入 PATH，或使用局域网推流。", devices: [] });
          return;
        }
        const devices = [];
        for (const line of String(stdout).split(/\r?\n/)) {
          const m = /^(\S+)\s+device\b(.*)$/.exec(line.trim());
          if (!m) continue;
          const serial = m[1];
          const detail = m[2].trim();
          // Filter out DJI Goggles 3 if it happens to show up on host adb
          if (/dji|goggles/i.test(detail)) continue;
          devices.push({ serial, label: detail || serial });
        }
        resolve({ devices });
      });
    });
  }

  async startAndroidUsb(serial) {
    this.stopAndroidUsb();
    let target = serial;
    if (!target) {
      const list = await this.listAndroidPhones();
      if (list.error) return { error: list.error };
      if (!list.devices.length) return { error: "未检测到通过 USB 连接并开启 USB 调试的 Android 手机。" };
      target = list.devices[0].serial;
    }
    this.usbSerial = target;
    this.usbRunning = true;
    this.onStatus({ source: "usb-phone", active: true, serial: target });
    void this.usbCaptureLoop(target);
    return { ok: true, serial: target };
  }

  stopAndroidUsb() {
    this.usbRunning = false;
    this.usbSerial = null;
    this.onStatus({ source: "usb-phone", active: false });
    return { ok: true };
  }

  async usbCaptureLoop(serial) {
    while (this.usbRunning && this.usbSerial === serial) {
      const ok = await new Promise(resolve => {
        const child = spawn("adb", ["-s", serial, "exec-out", "screencap", "-p"], {
          stdio: ["ignore", "pipe", "ignore"],
          windowsHide: true,
        });
        const chunks = [];
        child.stdout.on("data", c => chunks.push(c));
        child.on("error", () => resolve(false));
        child.on("close", code => {
          if (code === 0 && chunks.length && this.usbRunning) {
            this.onFrame(Buffer.concat(chunks), "image/png");
            resolve(true);
          } else {
            resolve(false);
          }
        });
      });
      if (!ok) {
        await new Promise(r => setTimeout(r, 500));
      }
    }
  }

  /** Operate USB-connected Android phone using Goggles 3 joystick events. */
  controlAndroidPhone(eventText) {
    if (!this.usbRunning || !this.usbSerial || typeof eventText !== "string") return;
    const isPress = eventText.endsWith("· 按下") || eventText.endsWith("· 拨动");
    const isHold = eventText.endsWith("· 长按");
    if (!isPress && !isHold) return;

    let args = null;
    if (eventText.startsWith("上")) args = ["shell", "input", "swipe", "540", "700", "540", "1300", "180"];
    else if (eventText.startsWith("下")) args = ["shell", "input", "swipe", "540", "1300", "540", "700", "180"];
    else if (eventText.startsWith("左")) args = ["shell", "input", "swipe", "300", "960", "800", "960", "180"];
    else if (eventText.startsWith("右")) args = ["shell", "input", "swipe", "800", "960", "300", "960", "180"];
    else if (eventText.startsWith("确认")) args = isHold ? ["shell", "input", "keyevent", "3"] : ["shell", "input", "tap", String(this.usbCursor.x), String(this.usbCursor.y)];
    else if (eventText.startsWith("返回")) args = isHold ? ["shell", "input", "keyevent", "3"] : ["shell", "input", "keyevent", "4"];

    if (args) {
      execFile("adb", ["-s", this.usbSerial, ...args], { windowsHide: true, timeout: 2000 }, () => {});
    }
  }

  dispose() {
    this.stopLan();
    this.stopAndroidUsb();
  }
}

module.exports = { PhoneBridge };
