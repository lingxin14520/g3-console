// Dual-mode phone-to-Goggles 3 bridge for Electron desktop:
// 1. LAN receiver for authenticated and encrypted Android screen frames.
// 2. Android USB ADB Capture: captures a USB-connected Android phone via local `adb` and forwards PNG/JPEG frames,
//    plus supports remote controlling that Android phone from Goggles 3 joystick (`adb shell input`).

const { receiver } = require("./lan-receiver.cjs");
const { execFile, spawn } = require("node:child_process");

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
    if (this.pending) return this.pending;
    if (this.server) return Promise.resolve({ok:true,urls:this.lan.urls(this.port)});
    if (!Number.isInteger(port) || port<1024 || port>65535) return Promise.resolve({error:"无效端口"});
    const lan=this.lan=receiver(this.onFrame), server=this.server=lan.server;
    this.port=port;
    this.pending=new Promise(resolve=>{
      const done=(result)=>{this.pending=null;resolve(result);};
      server.once("error",e=>{if(this.server===server)this.server=null;lan.revoke();done({error:e.message});});
      server.once("close",()=>done({error:"接收已停止"}));
      server.listen(port,"0.0.0.0",()=>{
        if(this.server!==server){server.close();done({error:"接收已停止"});return;}
        const urls=lan.urls(port);
        this.onStatus({source:"lan",active:true});done({ok:true,urls});
      });
    });
    return this.pending;
  }

  stopLan() {
    if(this.server){this.lan.revoke();this.server.close();this.server=null;this.lan=null;}
    this.onStatus({source:"lan",active:false});return {ok:true};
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
