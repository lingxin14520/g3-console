// Frontend controller for:
// 1. Via-style minimalist browser casting directly to Goggles 3
// 2. Phone-to-Goggles 3 bridge (LAN HTTP receiver + Android USB ADB capture)
// 3. Operating PC / USB Android phone from inside Goggles 3 (5-way joystick + head-tracking)

import type { Adb } from "@yume-chan/adb";
import { run } from "./device-io";
import { readInputRecords } from "./telemetry";
import { showToast, updateMotionPad } from "./ui-motion";

const FB_RECEIVER_VENDOR = "/vendor/natartos/apps/stream/fb_receiver";
const FB_RECEIVER_TMP = "/data/local/tmp/fb_receiver";
const FB_PIPE_PATH = "/data/local/tmp/fb_pipe";
const FB_STOP_PATH = "/data/local/tmp/fb_stop";

interface G3DesktopBridge {
  startPcControl?: (opts: { mode: "mouse" | "scroll"; headMouse: boolean }) => Promise<{ ok?: boolean; error?: string }>;
  updatePcControl?: (opts: { mode?: "mouse" | "scroll"; headMouse?: boolean }) => Promise<{ ok?: boolean; error?: string }>;
  stopPcControl?: () => Promise<{ ok?: boolean }>;
  sendMotion3Pointer?: (nx: number, ny: number) => void;
  sendMotion3Action?: (action: string) => void;
  startPhoneLan?: (port: number) => Promise<{ ok?: boolean; urls?: string[]; error?: string }>;
  stopPhoneLan?: () => Promise<{ ok?: boolean }>;
  listAndroidPhones?: () => Promise<{ devices: Array<{ serial: string; label: string }>; error?: string }>;
  startPhoneUsb?: (serial?: string) => Promise<{ ok?: boolean; serial?: string; error?: string }>;
  stopPhoneUsb?: () => Promise<{ ok?: boolean }>;
  onPhoneFrame?: (cb: (payload: { data: Uint8Array; mime: "image/jpeg" | "image/png" }) => void) => void;
  onPhoneStatus?: (cb: (info: { source: string; active: boolean; urls?: string[]; serial?: string }) => void) => void;
  openVia?: (url?: string) => Promise<{ ok?: boolean; error?: string }>;
  navigateVia?: (url: string) => Promise<{ ok?: boolean; url?: string; error?: string }>;
  actionVia?: (name: "back" | "forward" | "reload" | "home") => Promise<{ ok?: boolean; error?: string }>;
  startViaStream?: (fps: number, quality: number) => Promise<{ ok?: boolean; error?: string }>;
  stopViaStream?: () => Promise<{ ok?: boolean }>;
  onViaFrame?: (cb: (jpeg: Uint8Array) => void) => void;
  onViaState?: (cb: (state: { open: boolean; streaming: boolean; url: string }) => void) => void;
}

class GogglesFrameSink {
  private proc: Awaited<ReturnType<Adb["subprocess"]["noneProtocol"]["spawn"]>> | undefined;
  private writer: ReturnType<Awaited<ReturnType<Adb["subprocess"]["noneProtocol"]["spawn"]>>["stdin"]["getWriter"]> | undefined;
  private busy = false;
  private activeAdb: Adb | undefined;
  frames = 0;

  get active() { return Boolean(this.writer); }

  async open(adb: Adb) {
    if (this.writer && this.activeAdb === adb) return;
    await this.close();
    const hasVendor = (await run(adb, `[ -x ${FB_RECEIVER_VENDOR} ] && echo OK || echo NO`).catch(() => "")).includes("OK");
    const hasTmp = !hasVendor && (await run(adb, `[ -x ${FB_RECEIVER_TMP} ] && echo OK || echo NO`).catch(() => "")).includes("OK");
    const receiverPath = hasVendor ? FB_RECEIVER_VENDOR : hasTmp ? FB_RECEIVER_TMP : undefined;
    if (!receiverPath) throw new Error("眼镜上找不到投屏接收程序 fb_receiver，请先启动 Natartos。");

    await run(adb, `rm -f ${FB_STOP_PATH}`).catch(() => {});
    const isPipe = (await run(adb, `[ -p ${FB_PIPE_PATH} ] && echo PIPE || echo NONE`).catch(() => "")).includes("PIPE");
    const proc = await adb.subprocess.noneProtocol.spawn(isPipe ? `cat > ${FB_PIPE_PATH}` : receiverPath);
    this.proc = proc;
    this.writer = proc.stdin.getWriter();
    this.activeAdb = adb;
    this.frames = 0;
  }

  async pushJpeg(jpeg: Uint8Array) {
    if (!this.writer || this.busy) return;
    this.busy = true;
    try {
      const header = new Uint8Array(4);
      new DataView(header.buffer).setUint32(0, jpeg.byteLength, true);
      await this.writer.write(header);
      await this.writer.write(jpeg);
      this.frames++;
    } finally {
      this.busy = false;
    }
  }

  async close() {
    const adb = this.activeAdb;
    this.activeAdb = undefined;
    const writer = this.writer;
    this.writer = undefined;
    const proc = this.proc;
    this.proc = undefined;
    if (adb) await run(adb, `touch ${FB_STOP_PATH}`).catch(() => {});
    try { await writer?.close(); } catch { /* ignore */ }
    try { await proc?.kill(); } catch { /* ignore */ }
  }
}

async function pngToJpegAndPreview(
  bytes: Uint8Array,
  mime: "image/jpeg" | "image/png",
  previewCanvas: HTMLCanvasElement,
): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mime });
  const bitmap = await createImageBitmap(blob);
  try {
    const pctx = previewCanvas.getContext("2d");
    if (pctx) {
      pctx.fillStyle = "#000";
      pctx.fillRect(0, 0, previewCanvas.width, previewCanvas.height);
      const scale = Math.min(previewCanvas.width / bitmap.width, previewCanvas.height / bitmap.height);
      const dw = Math.round(bitmap.width * scale);
      const dh = Math.round(bitmap.height * scale);
      pctx.drawImage(bitmap, Math.round((previewCanvas.width - dw) / 2), Math.round((previewCanvas.height - dh) / 2), dw, dh);
    }
    if (mime === "image/jpeg") return bytes;

    // Convert PNG to 720p max JPEG for fb_receiver
    const maxH = 720;
    const scale = bitmap.height > maxH ? maxH / bitmap.height : 1;
    const off = document.createElement("canvas");
    off.width = Math.max(2, Math.round(bitmap.width * scale));
    off.height = Math.max(2, Math.round(bitmap.height * scale));
    off.getContext("2d")!.drawImage(bitmap, 0, 0, off.width, off.height);
    const outBlob = await new Promise<Blob | null>(r => off.toBlob(r, "image/jpeg", 0.68));
    if (!outBlob) return bytes;
    return new Uint8Array(await outBlob.arrayBuffer());
  } finally {
    bitmap.close();
  }
}

export function mountBridgeFeatures(getAdb: () => Adb | undefined, appendLog: (msg: string) => void) {
  const bridge = (window as unknown as { g3Telemetry?: G3DesktopBridge }).g3Telemetry;
  const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

  const viaSection = el("via-phone-section");
  const viaUrl = el<HTMLInputElement>("via-url");
  const viaOpen = el<HTMLButtonElement>("via-open");
  const viaGo = el<HTMLButtonElement>("via-go");
  const viaBack = el<HTMLButtonElement>("via-back");
  const viaForward = el<HTMLButtonElement>("via-forward");
  const viaCast = el<HTMLButtonElement>("via-cast");
  const viaStatus = el("via-status");

  const phoneLanPort = el<HTMLInputElement>("phone-lan-port");
  const phoneLanToggle = el<HTMLButtonElement>("phone-lan-toggle");
  const phoneUsbScan = el<HTMLButtonElement>("phone-usb-scan");
  const phoneUsbSelect = el<HTMLSelectElement>("phone-usb-select");
  const phoneUsbToggle = el<HTMLButtonElement>("phone-usb-toggle");
  const phoneStatus = el("phone-status");
  const phonePreview = el<HTMLCanvasElement>("phone-preview");

  const pcControlToggle = el<HTMLButtonElement>("pc-control-toggle");
  const pcControlMode = el<HTMLSelectElement>("pc-control-mode");
  const pcControlHead = el<HTMLInputElement>("pc-control-head");
  const pcControlStatus = el("pc-control-status");
  const motion3Toggle = el<HTMLButtonElement>("motion3-toggle");
  const probeMotion3 = el<HTMLButtonElement>("probe-motion3");

  if (!viaSection) return { sync() {}, disconnected() {} };

  const sink = new GogglesFrameSink();
  let viaStreaming = false;
  let phoneLanActive = false;
  let phoneUsbActive = false;
  let pcControlActive = false;
  let motion3Abort: AbortController | undefined;
  let rendering = false;

  if (!bridge?.openVia) {
    if (viaStatus) viaStatus.textContent = "内置 Via 浏览器、手机中转与眼镜操控电脑需在桌面版（Electron）中运行。";
    if (phoneStatus) phoneStatus.textContent = "请使用桌面版开启局域网/USB 手机投屏，或使用 Android 原生 App 直连眼镜。";
    if (pcControlStatus) pcControlStatus.textContent = "请在桌面版中启用眼镜操控电脑。";
    return { sync() {}, disconnected() {} };
  }

  async function ensureSinkIfConnected() {
    const adb = getAdb();
    if (!adb) return false;
    if (!sink.active) {
      try {
        await sink.open(adb);
        return true;
      } catch (e) {
        appendLog(`开启眼镜投屏通道失败：${e instanceof Error ? e.message : String(e)}`);
        return false;
      }
    }
    return true;
  }

  // Incoming Via browser JPEG frames -> preview + push to Goggles 3
  bridge.onViaFrame?.(jpeg => {
    if (rendering || !phonePreview) return;
    rendering = true;
    void (async () => {
      try {
        await pngToJpegAndPreview(jpeg, "image/jpeg", phonePreview);
        if (await ensureSinkIfConnected()) {
          await sink.pushJpeg(jpeg);
          if (viaStatus) viaStatus.textContent = `正在将 Via 浏览器投屏到眼镜 · 已发送 ${sink.frames} 帧`;
        }
      } finally { rendering = false; }
    })();
  });

  bridge.onViaState?.(state => {
    viaStreaming = state.streaming;
    if (viaUrl && state.url && state.url !== "via://home") viaUrl.value = state.url;
    if (viaCast) viaCast.textContent = viaStreaming ? "停止 Via 投屏" : "投屏 Via 到眼镜";
    if (!viaStreaming && viaStatus) viaStatus.textContent = state.open ? `Via 浏览器已打开（${state.url || "主页"}）` : "Via 浏览器未打开。";
    sync();
  });

  // Incoming Phone frames (LAN JPEG or USB Android PNG) -> preview + push to Goggles 3
  bridge.onPhoneFrame?.(({ data, mime }) => {
    if (rendering || !phonePreview) return;
    rendering = true;
    void (async () => {
      try {
        const jpeg = await pngToJpegAndPreview(data, mime, phonePreview);
        if (await ensureSinkIfConnected()) {
          await sink.pushJpeg(jpeg);
          if (phoneStatus) phoneStatus.textContent = `手机画面已转发到 G3 眼镜 · 已发送 ${sink.frames} 帧`;
        } else if (phoneStatus) {
          phoneStatus.textContent = "已收到手机画面（眼镜未连接，仅本机预览）。";
        }
      } finally { rendering = false; }
    })();
  });

  viaOpen?.addEventListener("click", async () => {
    await bridge.openVia?.(viaUrl?.value.trim() || undefined);
    appendLog("已打开内置 Via 极简浏览器。");
  });
  viaGo?.addEventListener("click", async () => {
    await bridge.navigateVia?.(viaUrl?.value.trim() || "");
  });
  viaBack?.addEventListener("click", () => void bridge.actionVia?.("back"));
  viaForward?.addEventListener("click", () => void bridge.actionVia?.("forward"));
  viaCast?.addEventListener("click", async () => {
    if (viaStreaming) {
      await bridge.stopViaStream?.();
      await sink.close();
      appendLog("已停止 Via 浏览器投屏。");
      return;
    }
    if (!getAdb()) {
      if (viaStatus) viaStatus.textContent = "请先连接 G3 眼镜并启动 Natartos。";
      return;
    }
    try {
      await sink.open(getAdb()!);
      await bridge.startViaStream?.(18, 68);
      appendLog("开始将 Via 极简浏览器直投到 G3 眼镜。");
    } catch (e) {
      if (viaStatus) viaStatus.textContent = e instanceof Error ? e.message : String(e);
    }
  });

  phoneLanToggle?.addEventListener("click", async () => {
    if (phoneLanActive) {
      await bridge.stopPhoneLan?.();
      phoneLanActive = false;
      if (!phoneUsbActive && !viaStreaming) await sink.close();
      if (phoneLanToggle) phoneLanToggle.textContent = "开启局域网手机投屏";
      if (phoneStatus) phoneStatus.textContent = "局域网手机投屏已停止。";
      return;
    }
    const port = Number(phoneLanPort?.value) || 8775;
    const res = await bridge.startPhoneLan?.(port);
    if (res?.error) {
      if (phoneStatus) phoneStatus.textContent = res.error;
      return;
    }
    phoneLanActive = true;
    if (phoneLanToggle) phoneLanToggle.textContent = "停止局域网投屏";
    const urls = res?.urls?.join(" 或 ") || `http://127.0.0.1:${port}/`;
    if (phoneStatus) phoneStatus.textContent = `局域网接收已开启：手机访问 ${urls}（或在 Android App 中填入此地址）`;
    appendLog(`局域网手机投屏接收端已启动：${urls}`);
  });

  phoneUsbScan?.addEventListener("click", async () => {
    const res = await bridge.listAndroidPhones?.();
    if (!phoneUsbSelect) return;
    phoneUsbSelect.replaceChildren();
    if (res?.error) {
      if (phoneStatus) phoneStatus.textContent = res.error;
      return;
    }
    if (!res?.devices?.length) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "未发现 Android 手机";
      phoneUsbSelect.append(opt);
      if (phoneStatus) phoneStatus.textContent = "未检测到开启 USB 调试的 Android 手机。";
      return;
    }
    for (const dev of res.devices) {
      const opt = document.createElement("option");
      opt.value = dev.serial;
      opt.textContent = `${dev.serial} (${dev.label})`;
      phoneUsbSelect.append(opt);
    }
    if (phoneStatus) phoneStatus.textContent = `已发现 ${res.devices.length} 台 Android 手机。`;
  });

  phoneUsbToggle?.addEventListener("click", async () => {
    if (phoneUsbActive) {
      await bridge.stopPhoneUsb?.();
      phoneUsbActive = false;
      if (!phoneLanActive && !viaStreaming) await sink.close();
      if (phoneUsbToggle) phoneUsbToggle.textContent = "开始 USB 手机投屏";
      if (phoneStatus) phoneStatus.textContent = "Android USB 投屏已停止。";
      return;
    }
    const serial = phoneUsbSelect?.value || undefined;
    const res = await bridge.startPhoneUsb?.(serial);
    if (res?.error) {
      if (phoneStatus) phoneStatus.textContent = res.error;
      return;
    }
    phoneUsbActive = true;
    if (phoneUsbToggle) phoneUsbToggle.textContent = "停止 USB 手机投屏";
    if (phoneStatus) phoneStatus.textContent = `正在通过 USB 抓取 Android 手机（${res?.serial}）并转发到眼镜，且支持眼镜摇杆操控手机。`;
    appendLog(`已开始 Android USB 手机投屏：${res?.serial}`);
  });

  pcControlToggle?.addEventListener("click", async () => {
    if (pcControlActive) {
      await bridge.stopPcControl?.();
      pcControlActive = false;
      if (pcControlToggle) pcControlToggle.textContent = "开启眼镜操控电脑";
      if (pcControlStatus) pcControlStatus.textContent = "已关闭眼镜操控电脑。";
      return;
    }
    const mode = pcControlMode?.value === "scroll" ? "scroll" : "mouse";
    const headMouse = Boolean(pcControlHead?.checked);
    const res = await bridge.startPcControl?.({ mode, headMouse });
    if (res?.error) {
      if (pcControlStatus) pcControlStatus.textContent = res.error;
      return;
    }
    pcControlActive = true;
    if (pcControlToggle) pcControlToggle.textContent = "停止眼镜操控电脑";
    if (pcControlStatus) pcControlStatus.textContent = "已开启：请同时在下方「数据回传」开启摇杆监听（及可选头追），即可在眼镜内操控电脑！";
    appendLog(`已开启眼镜操控电脑（模式：${mode}，头追空鼠：${headMouse ? "开" : "关"}）。`);
  });

  pcControlMode?.addEventListener("change", () => {
    if (pcControlActive) void bridge.updatePcControl?.({ mode: pcControlMode.value === "scroll" ? "scroll" : "mouse" });
  });
  pcControlHead?.addEventListener("change", () => {
    if (pcControlActive) void bridge.updatePcControl?.({ headMouse: pcControlHead.checked });
  });

  // DJI RC Motion 3 VR Hand Controller (ext_touch 1920x1080 AR cursor + ext_key + wheel_keys)
  async function watchMotion3Node(adb: Adb, nodePath: string, size: 16 | 24, signal: AbortSignal, onRecord: (r: { type: number; code: number; value: number }) => void) {
    const proc = await adb.subprocess.noneProtocol.spawn(`exec cat ${nodePath} 2>/dev/null`);
    const reader = proc.output.getReader();
    const cancel = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      let pending: Uint8Array = new Uint8Array(0);
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done || signal.aborted) break;
        const data = new Uint8Array(pending.length + chunk.value.length);
        data.set(pending);
        data.set(chunk.value, pending.length);
        pending = readInputRecords(data, size, onRecord);
      }
    } finally {
      signal.removeEventListener("abort", cancel);
      reader.releaseLock();
      await Promise.resolve().then(() => proc.kill()).catch(() => {});
    }
  }

  motion3Toggle?.addEventListener("click", async () => {
    if (motion3Abort) {
      motion3Abort.abort();
      motion3Abort = undefined;
      if (motion3Toggle) motion3Toggle.textContent = "开启穿越摇杆 3 VR 手柄";
      if (pcControlStatus) pcControlStatus.textContent = "已停止穿越摇杆 3 VR 手柄。";
      sync();
      return;
    }
    const adb = getAdb();
    if (!adb) return;
    // Automatically enable Windows input controller so Motion 3 works in one click
    if (!pcControlActive) {
      const res = await bridge.startPcControl?.({ mode: "mouse", headMouse: Boolean(pcControlHead?.checked) });
      if (res?.error) {
        if (pcControlStatus) pcControlStatus.textContent = res.error;
        return;
      }
      pcControlActive = true;
      if (pcControlToggle) pcControlToggle.textContent = "停止眼镜操控电脑";
    }

    const controller = new AbortController();
    motion3Abort = controller;
    if (motion3Toggle) motion3Toggle.textContent = "停止穿越摇杆 3 VR 手柄";
    if (pcControlStatus) pcControlStatus.textContent = "正在连接穿越摇杆 3（ext_touch / ext_key / wheel_keys）…";
    sync();

    try {
      const [namesOut, abi] = await Promise.all([
        run(adb, 'for d in /sys/class/input/event*; do [ -e "$d" ] && printf "%s=%s\\n" "$(basename "$d")" "$(cat "$d/device/name" 2>/dev/null)"; done'),
        run(adb, "uname -m"),
      ]);
      const size: 16 | 24 = abi.includes("64") ? 24 : 16;
      const byName = new Map<string, string>();
      for (const line of namesOut.split(/\r?\n/)) {
        const [ev, name] = line.trim().split("=");
        if (ev && name) byName.set(name, `/dev/input/${ev}`);
      }
      const touchPath = byName.get("ext_touch");
      const keyPath = byName.get("ext_key");
      const wheelPath = byName.get("wheel_keys");
      if (!touchPath) throw new Error("未找到 ext_touch 节点，请确认穿越摇杆 3 已开机并与 G3 眼镜配对。");

      let curX = 960, curY = 540, dirty = false, lastSent = 0, trackingDown = false;
      appendLog(`穿越摇杆 3 VR 手柄已就绪（指针：${touchPath}${wheelPath ? `，滚轮：${wheelPath}` : ""}${keyPath ? `，按键：${keyPath}` : ""}）。`);
      showToast("穿越摇杆 3 VR 手柄已激活", "success");
      if (pcControlStatus) pcControlStatus.textContent = "穿越摇杆 3 VR 手柄运行中：空中指向移动电脑鼠标，扣扳机点击/拖拽，滚轮上下翻页！";

      const tasks: Promise<void>[] = [];
      tasks.push(watchMotion3Node(adb, touchPath, size, controller.signal, r => {
        if (r.type === 3) {
          if (r.code === 0x35) { curX = r.value; dirty = true; }       // ABS_MT_POSITION_X (0..1919)
          else if (r.code === 0x36) { curY = r.value; dirty = true; }  // ABS_MT_POSITION_Y (0..1079)
          else if (r.code === 0x39) {                                  // ABS_MT_TRACKING_ID (0=down, -1=up)
            if (r.value >= 0 && !trackingDown) {
              trackingDown = true;
              bridge.sendMotion3Action?.("ldown");
              updateMotionPad(curX / 1919, curY / 1079, true);
            } else if (r.value < 0 && trackingDown) {
              trackingDown = false;
              bridge.sendMotion3Action?.("lup");
              updateMotionPad(curX / 1919, curY / 1079, false);
            }
          }
        } else if (r.type === 0 && r.code === 0 && dirty) {            // SYN_REPORT
          const now = performance.now();
          if (now - lastSent >= 16) {
            lastSent = now;
            dirty = false;
            const nx = curX / 1919;
            const ny = curY / 1079;
            bridge.sendMotion3Pointer?.(nx, ny);
            updateMotionPad(nx, ny, trackingDown);
          }
        }
      }));

      const handleKeyRecord = (source: string) => (r: { type: number; code: number; value: number }) => {
        if (r.type !== 1 || r.value === 0) return; // press / repeat only
        if (r.code === 103 || r.code === 104 || r.code === 115) bridge.sendMotion3Action?.("wheel_up");
        else if (r.code === 108 || r.code === 109 || r.code === 114) bridge.sendMotion3Action?.("wheel_down");
        else if (r.code === 1 || r.code === 14 || r.code === 158) bridge.sendMotion3Action?.("back");
        else if (r.code === 28 || r.code === 57 || r.code === 96 || r.code === 352) bridge.sendMotion3Action?.("click");
        else appendLog(`穿越摇杆 3 [${source}] 按键码：${r.code} (val=${r.value})`);
      };
      if (wheelPath) tasks.push(watchMotion3Node(adb, wheelPath, size, controller.signal, handleKeyRecord("wheel_keys")));
      if (keyPath) tasks.push(watchMotion3Node(adb, keyPath, size, controller.signal, handleKeyRecord("ext_key")));

      await Promise.all(tasks);
    } catch (e) {
      if (!controller.signal.aborted) {
        const msg = e instanceof Error ? e.message : String(e);
        if (pcControlStatus) pcControlStatus.textContent = "穿越摇杆 3 启动失败：" + msg;
        appendLog("穿越摇杆 3 错误：" + msg);
      }
    } finally {
      if (motion3Abort === controller) {
        motion3Abort = undefined;
        if (motion3Toggle) motion3Toggle.textContent = "开启穿越摇杆 3 VR 手柄";
        sync();
      }
    }
  });

  probeMotion3?.addEventListener("click", async () => {
    const adb = getAdb();
    if (!adb) return;
    if (probeMotion3) probeMotion3.disabled = true;
    if (pcControlStatus) pcControlStatus.textContent = "正在探测穿越摇杆 3（请保持穿越摇杆 3 与眼镜配对，并在 4 秒内挥动摇杆 + 按一下扳机/拨轮）…";
    appendLog("开始探测穿越摇杆 3 输入通道与 AR 光标接口…");
    try {
      const script = [
        'echo "=== WHEEL_KEYS CAPS ==="',
        'getevent -lp /dev/input/event4 2>&1 | head -n 25',
        'echo "=== LIVE ALL INPUTS (5s) ==="',
        'timeout 5 getevent -lt 2>&1 | head -n 80',
      ].join("; ");
      const output = await run(adb, script);
      appendLog("穿越摇杆 3 探测结果：\n" + (output.trim() || "（无输出）"));
      if (pcControlStatus) pcControlStatus.textContent = "穿越摇杆 3 探测完成！结果已输出到下方「操作日志」，可复制发给助手以适配 VR 手柄驱动。";
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      appendLog("穿越摇杆 3 探测失败：" + msg);
      if (pcControlStatus) pcControlStatus.textContent = "探测失败：" + msg;
    } finally {
      sync();
    }
  });

  function sync() {
    if (viaCast) viaCast.disabled = !getAdb() && !viaStreaming;
    if (motion3Toggle) motion3Toggle.disabled = !getAdb() && !motion3Abort;
    if (probeMotion3) probeMotion3.disabled = !getAdb();
  }

  function disconnected() {
    if (viaStreaming) void bridge?.stopViaStream?.();
    if (motion3Abort) { motion3Abort.abort(); motion3Abort = undefined; }
    void sink.close();
    sync();
  }

  sync();
  return { sync, disconnected };
}
