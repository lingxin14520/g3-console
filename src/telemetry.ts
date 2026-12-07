import type { Adb } from "@yume-chan/adb";
import { run } from "./device-io";
import { watchEyepiecePose } from "./eyepiece-pose";
import { relativeTo, type PoseAngles } from "./pose-reference";

type PoseMessage =
  | { type: "sample"; angles: PoseAngles }
  | { type: "idle" }
  | { type: "error"; message: string };

interface DesktopTelemetry {
  startPose(port: number): Promise<{ error?: string }>;
  stopPose(): Promise<void>;
  onPose(callback: (message: PoseMessage) => void): void;
  setStickActive(active: boolean): void;
  sendStickEvent?: (text: string) => void;
  sendPoseSample?: (angles: PoseAngles) => void;
}

declare global {
  interface Window { g3Telemetry?: DesktopTelemetry }
}

export function gogglesInputNodes(devices: string) {
  const found = new Map<string, string>();
  let path: string | undefined;
  for (const line of devices.split(/\r?\n/)) {
    if (/^\s*add device\b/.test(line)) {
      path = /^\s*add device \d+:\s*(\/dev\/input\/event\d+)\s*$/.exec(line)?.[1];
    }
    const name = /^\s*name:\s*"(omc_keys|gpio_keys)"\s*$/.exec(line)?.[1];
    if (path && name) found.set(name, path);
  }
  return found;
}

const buttons: Record<number, string> = {
  0x0067: "上", 0x006c: "下", 0x0069: "左", 0x006a: "右",
  0x001c: "确认", 0x0160: "确认", 0x013a: "确认", 0x009e: "返回",
  0x0220: "上", 0x0221: "下", 0x0222: "左", 0x0223: "右",
};
const actions = ["松开", "按下", "长按"];
type InputRecord = { type: number; code: number; value: number };

export function joystickEvent({ type, code, value }: InputRecord) {
  if (type === 1) {
    const action = actions[value];
    if (buttons[code] && action) return `${buttons[code]} · ${action}`;
    return;
  }
  if (type !== 3 || (code !== 0x10 && code !== 0x11)) return;
  const horizontal = code === 0x10;
  if (value === -1) return horizontal ? "左 · 拨动" : "上 · 拨动";
  if (value === 1) return horizontal ? "右 · 拨动" : "下 · 拨动";
  if (value === 0) return "摇杆回中";
}

export function readInputRecords(data: Uint8Array, size: 16 | 24, onRecord: (event: InputRecord) => void) {
  const bytes = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let start = 0;
  while (start + size <= bytes.byteLength) {
    const fields = start + size - 8;
    onRecord({
      type: bytes.getUint16(fields, true),
      code: bytes.getUint16(fields + 2, true),
      value: bytes.getInt32(fields + 4, true),
    });
    start += size;
  }
  return data.slice(start);
}

/** Minimal WebSocket client for the local pose relay (tools/pose-ws-relay.mjs). */
function openPoseSocket(url: string, timeoutMs = 4000): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      reject(new Error(`无法打开 ${url}。`));
      return;
    }
    const timer = setTimeout(() => {
      try { socket.close(); } catch { /* already closed */ }
      reject(new Error(`连接 ${url} 超时，请先在本机运行头追中继。`));
    }, timeoutMs);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(socket); }, { once: true });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("无法连接本机头追中继。请确认中继已启动，且端口与网页一致。"));
    }, { once: true });
  });
}

export function mountTelemetry(getAdb: () => Adb | undefined) {
  const desktop = window.g3Telemetry;
  const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  element("telemetry").hidden = false;
  element("telemetry-nav").hidden = false;
  if (desktop) element("pose-hint").textContent = "将兼容 OpenTrack 的数据源指向 127.0.0.1 和下方端口。关闭窗口后仍可在托盘后台监听。";

  const poseToggle = element<HTMLButtonElement>("pose-toggle");
  const g3PoseToggle = element<HTMLButtonElement>("pose-g3");
  const port = element<HTMLInputElement>("pose-port");
  const poseStatus = element("pose-state");
  const recenter = element<HTMLButtonElement>("pose-recenter");
  const referenceStatus = element("pose-reference");
  const angles = ["yaw", "pitch", "roll"].map(axis => element(`pose-${axis}`));
  const stickToggle = element<HTMLButtonElement>("stick-toggle");
  const stickStatus = element("stick-state");
  const stickValue = element("stick-value");

  let poseOn = false;
  let poseChanging = false;
  let socket: WebSocket | undefined;
  let g3Pose: AbortController | undefined;
  let stick: AbortController | undefined;
  let latestPose: PoseAngles | undefined;
  let latestPoseAt = 0;
  let transformPose: ReturnType<typeof relativeTo> | undefined;

  function drawPose(values: PoseAngles | undefined) {
    if (!values) {
      angles.forEach(angle => { angle.textContent = "—"; });
      return;
    }
    const shown = transformPose ? transformPose(values) : values;
    desktop?.sendPoseSample?.(shown);
    angles.forEach((angle, index) => {
      const value = shown[index];
      angle.textContent = `${Math.abs(value) < 0.05 ? "0.0" : value.toFixed(1)}°`;
    });
  }

  function applyPose(values: PoseAngles | undefined) {
    latestPose = values;
    if (values) latestPoseAt = performance.now();
    recenter.disabled = !values;
    drawPose(values);
  }

  function clearPoseReference() {
    transformPose = undefined;
    referenceStatus.textContent = "收到姿态后，看向正前方并点击按钮，让三轴归零。";
    applyPose(undefined);
  }

  recenter.addEventListener("click", () => {
    if (!latestPose || performance.now() - latestPoseAt > 500) {
      referenceStatus.textContent = "当前没有实时姿态，请等读数恢复后再归零。";
      return;
    }
    transformPose = relativeTo(latestPose);
    drawPose(latestPose);
    referenceStatus.textContent = "已设为正前方。当前显示相对角度，再次点击可重新归零。";
  });

  function showPose(active: boolean, message: string, error = false) {
    poseOn = active;
    poseToggle.textContent = active ? "停止 OpenTrack 监听" : "监听 OpenTrack";
    poseStatus.textContent = message;
    poseStatus.toggleAttribute("data-error", error);
    if (!active) clearPoseReference();
    sync();
  }

  async function stopPose() {
    const active = socket;
    socket = undefined;
    active?.close();
    if (desktop) {
      try { await desktop.stopPose(); } catch { /* ignore */ }
    }
  }

  poseToggle.addEventListener("click", async () => {
    if (g3Pose) return;
    if (!poseOn && !port.reportValidity()) return;
    poseChanging = true;
    sync();
    try {
      if (poseOn) {
        await stopPose();
        showPose(false, "已停止头追监听。");
        return;
      }
      const portNumber = port.valueAsNumber;
      if (desktop) {
        const result = await desktop.startPose(portNumber);
        if (result.error) throw new Error(result.error);
        showPose(true, `正在监听 127.0.0.1:${portNumber}，等待 OpenTrack 数据。`);
        return;
      }
      // Web build: the browser cannot bind a UDP port, so the page talks to the
      // local relay (UDP 4242 → WebSocket on the same port number).
      const url = `ws://127.0.0.1:${portNumber}/`;
      const active = await openPoseSocket(url);
      socket = active;
      active.addEventListener("message", event => {
        if (!poseOn || socket !== active) return;
        let payload: { yaw?: number; pitch?: number; roll?: number; idle?: boolean };
        try { payload = JSON.parse(String(event.data)); } catch { return; }
        if (!payload || typeof payload !== "object") return;
        if (payload.idle) {
          applyPose(undefined);
          poseStatus.textContent = "数据源已暂停，继续在后台等待。";
        } else if (typeof payload.yaw === "number" && typeof payload.pitch === "number" && typeof payload.roll === "number" &&
                   [payload.yaw, payload.pitch, payload.roll].every(Number.isFinite)) {
          applyPose([payload.yaw, payload.pitch, payload.roll]);
          poseStatus.textContent = "正在接收 OpenTrack 数据。";
        }
      });
      active.addEventListener("close", () => {
        if (socket !== active) return;
        socket = undefined;
        if (poseOn) showPose(false, "头追中继已断开，请重新启动中继后再监听。", true);
      });
      showPose(true, `已连接本机中继 ${url}，等待 OpenTrack 数据。`);
    } catch (error) {
      await stopPose();
      showPose(false, error instanceof Error ? error.message : "无法启动头追监听。", true);
    } finally {
      poseChanging = false;
      sync();
    }
  });

  g3PoseToggle.addEventListener("click", async () => {
    if (g3Pose) {
      g3Pose.abort();
      clearPoseReference();
      return;
    }
    const connection = getAdb();
    if (!connection || poseOn || poseChanging) return;
    const controller = new AbortController();
    g3Pose = controller;
    clearPoseReference();
    poseStatus.removeAttribute("data-error");
    poseStatus.textContent = "正在通过 USB 查找眼镜上的 Eyepiece 接收端…";
    sync();
    let lastDraw = 0;
    try {
      await watchEyepiecePose(connection, controller.signal, sample => {
        const now = performance.now();
        if (controller.signal.aborted || now - lastDraw < 50) return;
        lastDraw = now;
        applyPose(sample);
        poseStatus.textContent = "正在接收 G3 眼镜的真实头追姿态。";
      });
      if (g3Pose === controller) poseStatus.textContent = "已停止眼镜头追。";
    } catch (error) {
      if (g3Pose === controller && !controller.signal.aborted) {
        poseStatus.textContent = error instanceof Error ? error.message : "无法读取眼镜头追。";
        poseStatus.setAttribute("data-error", "");
      }
    } finally {
      if (g3Pose === controller) {
        g3Pose = undefined;
        clearPoseReference();
        sync();
      }
    }
  });

  desktop?.onPose(message => {
    if (!poseOn) return;
    if (message.type === "sample") {
      applyPose(message.angles);
      if (poseStatus.textContent !== "正在接收 OpenTrack 数据。") poseStatus.textContent = "正在接收 OpenTrack 数据。";
    } else if (message.type === "idle") {
      applyPose(undefined);
      poseStatus.textContent = "数据源已暂停，继续在后台等待。";
    } else {
      showPose(false, message.message, true);
    }
  });

  function sync() {
    port.disabled = poseOn || poseChanging || Boolean(g3Pose);
    poseToggle.disabled = poseChanging || Boolean(g3Pose);
    g3PoseToggle.disabled = !getAdb() || poseOn || poseChanging;
    g3PoseToggle.textContent = g3Pose ? "停止眼镜头追" : "连接眼镜头追";
    stickToggle.disabled = !getAdb() && !stick;
    stickToggle.textContent = stick ? "停止摇杆监听" : "监听摇杆";
    desktop?.setStickActive(Boolean(stick || g3Pose));
  }

  function disconnected() {
    if (g3Pose) {
      g3Pose.abort();
      g3Pose = undefined;
      clearPoseReference();
      poseStatus.textContent = "G3 已断开，眼镜头追已停止。";
    }
    stick?.abort();
    stick = undefined;
    stickStatus.textContent = "连接眼镜后可读取按键。";
    stickStatus.removeAttribute("data-error");
    stickValue.textContent = "—";
    sync();
  }

  async function watchInput(adb: Adb, path: string, size: 16 | 24, signal: AbortSignal, onRecord: (record: InputRecord) => void) {
    const process = await adb.subprocess.noneProtocol.spawn(`exec cat ${path} 2>/dev/null`);
    const reader = process.output.getReader();
    const cancel = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener("abort", cancel, { once: true });

    try {
      signal.throwIfAborted();
      let pending = new Uint8Array(0);
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done || signal.aborted) break;
        const data = new Uint8Array(pending.length + chunk.value.length);
        data.set(pending);
        data.set(chunk.value, pending.length);
        pending = readInputRecords(data, size, onRecord);
      }
      if (!signal.aborted) throw new Error(`${path} 的输入流已结束。请检查当前 ADB 会话的读取权限。`);
    } finally {
      signal.removeEventListener("abort", cancel);
      reader.releaseLock();
      await Promise.resolve().then(() => process.kill()).catch(() => {});
    }
  }

  async function watchStick(adb: Adb, signal: AbortSignal) {
    const [listing, abi] = await Promise.all([
      run(adb, "getevent -lp 2>/dev/null"),
      run(adb, 'od -An -t u1 -j 4 -N 1 "$(command -v cat)" 2>/dev/null || uname -m'),
    ]);
    signal.throwIfAborted();
    const nodes = gogglesInputNodes(listing);
    if (!nodes.size) throw new Error("眼镜没有报告 omc_keys 或 gpio_keys 输入节点。");
    const architecture = abi.trim();
    const size = ["2", "aarch64", "x86_64"].includes(architecture) ? 24 :
      ["1", "armv7l", "i686"].includes(architecture) ? 16 : undefined;
    if (!size) throw new Error("无法识别眼镜的原始输入记录格式。");
    const names = [...nodes].map(([name, path]) => `${name}（${path.split("/").pop()}）`).join("、");
    stickStatus.textContent = `正在只读监听 ${names}，收到 0 条原始记录。`;
    let records = 0;
    const idle = setTimeout(() => {
      if (!records) stickStatus.textContent = `${names}。8 秒内收到 0 条原始记录。`;
    }, 8000);
    try {
      await Promise.all([...nodes].map(([name, path]) => watchInput(adb, path, size, signal, record => {
        records++;
        clearTimeout(idle);
        const event = joystickEvent(record);
        if (event) {
          stickValue.textContent = `${event} · ${new Date().toLocaleTimeString("zh-CN")}`;
          stickStatus.textContent = `${name}：已收到按键或方向事件。`;
          desktop?.sendStickEvent?.(event);
        } else if (record.type === 1 || record.type === 3) {
          stickStatus.textContent = `${name}：已收到输入代码 0x${record.code.toString(16)}，尚未映射。`;
        } else if (records === 1) {
          stickStatus.textContent = `${name}：已收到原始记录，等待按键或方向事件。`;
        }
      })));
    } finally { clearTimeout(idle); }
  }

  stickToggle.addEventListener("click", async () => {
    if (stick) {
      stick.abort();
      stickStatus.textContent = "已停止摇杆监听。";
      stickValue.textContent = "—";
      stickToggle.disabled = true;
      return;
    }
    const adb = getAdb();
    if (!adb) return;
    const controller = new AbortController();
    stick = controller;
    stickStatus.removeAttribute("data-error");
    stickStatus.textContent = "正在查找眼镜摇杆…";
    sync();
    try {
      await watchStick(adb, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) {
        stickStatus.textContent = error instanceof Error ? error.message : "无法读取眼镜摇杆。";
        stickStatus.setAttribute("data-error", "");
        controller.abort();
      }
    } finally {
      if (stick === controller) {
        stick = undefined;
        sync();
      }
    }
  });

  return { sync, disconnected };
}
