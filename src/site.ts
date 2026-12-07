import type { Adb } from "@yume-chan/adb";
import { connectAdb } from "./webusb-connection";
import { startPcStream, type PcStreamHandle } from "./pc-stream";
import { readUsage, run } from "./device-io";
import { applyBackground, modules, readAppStatus, restartAppInterface, restoreBackground, setAppEnabled } from "./device-apps";
import { captureGoggles } from "./device-preview";
import { previewInto, toScreenJpeg } from "./image";
import { mountTelemetry } from "./telemetry";
import { mountBridgeFeatures } from "./bridge-features";
import { mountIosNavigation, setConnectionPill, showToast } from "./ui-motion";
import { enableAdbOverDuml } from "./device-adb-enable";
import { startNatartosSession } from "./natartos-session";

const connect = document.querySelector<HTMLButtonElement>("#connect")!;
const enableAdbButton = document.querySelector<HTMLButtonElement>("#enable-adb")!;
const startNatartos = document.querySelector<HTMLButtonElement>("#start-natartos")!;
const disconnect = document.querySelector<HTMLButtonElement>("#disconnect")!;
const start = document.querySelector<HTMLButtonElement>("#start")!;
const stop = document.querySelector<HTMLButtonElement>("#stop")!;
const resolution = document.querySelector<HTMLSelectElement>("#resolution")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;
const stats = document.querySelector<HTMLParagraphElement>("#stats")!;
const preview = document.querySelector<HTMLCanvasElement>("#preview")!;
const glassesPreview = document.querySelector<HTMLCanvasElement>("#glasses-preview")!;
const backgroundPreview = document.querySelector<HTMLCanvasElement>("#background-preview")!;
const backgroundFile = document.querySelector<HTMLInputElement>("#background-file")!;
const fit = document.querySelector<HTMLSelectElement>("#background-fit")!;
const appList = document.querySelector<HTMLDivElement>("#app-list")!;
const log = document.querySelector<HTMLPreElement>("#log")!;
const monitorStatus = document.querySelector<HTMLParagraphElement>("#monitor-status")!;
const canConnect = Boolean(navigator.usb);

let adb: Adb | undefined;
let stream: PcStreamHandle | undefined;
let busy = false;
let failed = false;
let appState: Awaited<ReturnType<typeof readAppStatus>> | undefined;
let mirror: AbortController | undefined;
let captured = false;
let backgroundReady = false;
let backgroundRevision = 0;
const telemetry = mountTelemetry(() => adb);
const bridgeFeatures = mountBridgeFeatures(() => adb, appendLog);
mountIosNavigation();

function button(id: string) {
  return document.querySelector<HTMLButtonElement>(`#${id}`)!;
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function show(id: string, value: string) {
  document.getElementById(id)!.textContent = value;
}

function appendLog(message: string) {
  log.append(`[${new Date().toLocaleTimeString("zh-CN")}] ${message}\n`);
  log.scrollTop = log.scrollHeight;
}

function renderApps() {
  appList.replaceChildren();
  for (const [index, module] of modules.entries()) {
    const state = appState?.apps[index].state;
    const card = document.createElement("article");
    card.className = "card";
    const title = document.createElement("h3");
    title.textContent = module.name;
    const description = document.createElement("p");
    description.textContent = state === "enabled" ? "已启用" : state === "disabled" ? "已停用" : state === "missing" ? "未安装" : "等待连接";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "app-toggle";
    toggle.textContent = state === "enabled" ? "停用" : "启用";
    toggle.dataset.available = String(state === "enabled" || state === "disabled");
    toggle.addEventListener("click", () => void deviceAction(async connection => {
      await setAppEnabled(connection, module.id, state === "disabled");
      setStatus(`${module.name}的设置已保存，重载眼镜界面后生效。`);
      await refreshDevice(connection);
    }));
    card.append(title, description, toggle);
    appList.append(card);
  }
}

async function refreshDevice(connection: Adb) {
  const [applications, counters] = await Promise.allSettled([readAppStatus(connection), readUsage(connection)]);
  if (adb !== connection) return;
  if (applications.status === "fulfilled") {
    appState = applications.value;
    show("natartos", appState.running ? "运行中" : appState.installed ? "已安装，未运行" : "未安装");
    renderApps();
  } else appendLog("无法读取 Natartos 应用状态。");
  if (counters.status === "fulfilled") {
    show("power", counters.value.powerOns?.toLocaleString("zh-CN") ?? "—");
    show("motor", counters.value.motorStarts?.toLocaleString("zh-CN") ?? "—");
  }
}

function setStatus(text: string, error = false) {
  status.textContent = text;
  status.toggleAttribute("data-error", error);
}

function updateButtons() {
  telemetry.sync();
  bridgeFeatures.sync();
  const managing = !adb || busy || Boolean(stream?.active) || Boolean(mirror);
  connect.disabled = !canConnect || busy || Boolean(adb);
  enableAdbButton.disabled = !canConnect || busy || Boolean(adb) || Boolean(stream?.active) || Boolean(mirror);
  startNatartos.disabled = busy || !adb || Boolean(stream?.active) || Boolean(mirror);
  disconnect.disabled = busy || !adb;
  start.disabled = managing;
  stop.disabled = busy || !stream?.active;
  resolution.disabled = busy || Boolean(stream?.active);
  for (const id of ["refresh", "snapshot", "device-log", "pose-probe"]) button(id).disabled = managing;
  button("monitor").disabled = !mirror && managing;
  button("monitor").textContent = mirror ? "停止预览" : "连续预览";
  button("save-frame").disabled = !captured;
  button("restart").disabled = managing || !appState?.running;
  button("background-apply").disabled = managing || !backgroundReady;
  button("background-reset").disabled = managing;
  for (const toggle of appList.querySelectorAll<HTMLButtonElement>(".app-toggle")) {
    toggle.disabled = managing || toggle.dataset.available !== "true";
  }
}

async function deviceAction(action: (connection: Adb) => Promise<void>) {
  if (!adb || busy || stream?.active || mirror) return;
  const connection = adb;
  busy = true;
  updateButtons();
  try { await action(connection); }
  catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (adb === connection) setStatus(detail, true);
    appendLog(detail);
  } finally {
    busy = false;
    updateButtons();
  }
}

function clearDevice() {
  adb = undefined;
  telemetry.disconnected();
  bridgeFeatures.disconnected();
  setConnectionPill("idle", "未连接");
  appState = undefined;
  mirror?.abort();
  mirror = undefined;
  for (const id of ["device", "natartos", "power", "motor"]) show(id, "—");
  monitorStatus.textContent = "等待连接。";
  document.getElementById("pose-probe-state")!.hidden = true;
  renderApps();
}

async function adopt(connection: Adb) {
  adb = connection;
  void connection.disconnected.then(() => {
    if (adb !== connection) return;
    clearDevice();
    const activeStream = stream;
    stream = undefined;
    stats.hidden = true;
    void activeStream?.stop();
    setStatus("G3 已断开，请重新连接。", true);
    updateButtons();
  }, () => {});
  setStatus("G3 已连接。点击「开始投屏」或「开启穿越摇杆 3 VR 手柄」。");
  setConnectionPill("connected", "G3 已连接");
  showToast("DJI Goggles 3 已通过 USB 连接", "success");
  show("device", "DJI Goggles 3");
  monitorStatus.textContent = "已连接，可以抓取画面。";
  appendLog("G3 已通过 USB 连接。");
  await refreshDevice(connection);
}

async function doConnect() {
  if (busy || adb) return;
  busy = true;
  updateButtons();
  setStatus("请在 USB 设备窗口选择 G3。");
  try {
    await adopt(await connectAdb());
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    setStatus(`连接未完成。请确认 G3 已开机、USB ADB 接口可用，再选择设备。${detail ? `（${detail}）` : ""}`, true);
  } finally {
    busy = false;
    updateButtons();
  }
}

// 一键开启 ADB：走 DUML（眼镜未开 ADB 时的 8 接口形态），成功后自动尝试重连。
async function doEnableAdb() {
  if (busy || adb) return;
  busy = true;
  updateButtons();
  setStatus("请在 USB 设备窗口选择 G3。");
  appendLog("开始通过 DUML 开启 ADB。");
  try {
    await enableAdbOverDuml(appendLog);
    setStatus("ADB 已开启，正在等待眼镜重新枚举…");
    await wait(4000);
    let connection: Adb | undefined;
    for (let attempt = 0; attempt < 5 && !connection; attempt++) {
      try {
        connection = await connectAdb();
      } catch {
        await wait(1500);
      }
    }
    if (connection) {
      appendLog("ADB 已连接。");
      await adopt(connection);
    } else {
      setStatus("ADB 已开启。请点一次「连接设备」完成浏览器授权。");
      appendLog("ADB 已开启，等待浏览器授权。");
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (detail.includes("已经开着 ADB")) {
      appendLog("眼镜已处于 ADB 模式，改为直接连接。");
      try {
        await adopt(await connectAdb());
      } catch (connectError) {
        setStatus(`连接未完成。${connectError instanceof Error ? connectError.message : String(connectError)}`, true);
      }
      return;
    }
    setStatus(`未能开启 ADB。${detail}`, true);
    appendLog(`开启 ADB 失败：${detail}`);
  } finally {
    busy = false;
    updateButtons();
  }
}

async function doStart() {
  if (busy || !adb || stream?.active || mirror) return;
  const connection = adb;
  busy = true;
  failed = false;
  updateButtons();
  setStatus("请在浏览器的共享窗口选择画面。");
  stats.hidden = true;
  try {
    const session = await startPcStream({
      adb: connection,
      height: Number(resolution.value),
      quality: 0.6,
      fpsCap: 30,
      preview,
      onStatus: (info) => {
        if (adb !== connection) return;
        setStatus("正在通过 USB 发送画面。");
        stats.textContent = `${info.fps} 帧/秒 · 已发送 ${info.frames} 帧 · ${info.kbps} KB/s`;
        stats.hidden = false;
      },
      onStop: (reason) => {
        if (adb !== connection) return;
        stream = undefined;
        stats.hidden = true;
        if (!failed) setStatus(reason === "receiver exited" ? "眼镜接收程序已退出。" : "投屏已停止。", reason === "receiver exited");
        updateButtons();
      },
      onError: (message) => {
        if (adb !== connection) return;
        failed = true;
        setStatus(message, true);
      },
    });
    if (adb !== connection) await session.stop();
    else if (session.active) {
      stream = session;
      setStatus("正在等待第一帧。");
    }
  } catch (error) {
    if (adb === connection) setStatus(error instanceof Error ? error.message : String(error), true);
  } finally {
    busy = false;
    updateButtons();
  }
}

async function doStop(closeConnection: boolean) {
  if (busy) return;
  busy = true;
  updateButtons();
  const connection = adb;
  try {
    await stream?.stop();
    if (closeConnection && connection) {
      clearDevice();
      await connection.close();
      setStatus("G3 已断开。");
    }
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  } finally {
    busy = false;
    updateButtons();
  }
}

connect.addEventListener("click", () => void doConnect());
enableAdbButton.addEventListener("click", () => void doEnableAdb());
startNatartos.addEventListener("click", () => void deviceAction(async connection => {
  setStatus("正在启动 Natartos（约 15 秒，USB 可能短暂中断）…");
  appendLog("正在启动 Natartos 会话。");
  const result = await startNatartosSession(connection, appendLog);
  if (adb !== connection) return;
  setStatus(result.running ? "Natartos 已启动：长按 BACK 打开菜单。" : `${result.detail}。`, !result.running);
  try {
    await refreshDevice(connection);
  } catch {
    appendLog("读取状态时连接中断（USB 重新枚举很常见），重连后点「刷新状态」即可。");
  }
}));
disconnect.addEventListener("click", () => void doStop(true));
start.addEventListener("click", () => void doStart());
stop.addEventListener("click", () => void doStop(false));
button("refresh").addEventListener("click", () => void deviceAction(async connection => {
  await refreshDevice(connection);
  setStatus("设备和应用状态已读取。");
}));
button("restart").addEventListener("click", () => {
  if (!confirm("重载会短暂中断眼镜画面。请在地面操作。继续重载？")) return;
  void deviceAction(async connection => {
    await restartAppInterface(connection);
    setStatus("已请求重载眼镜界面。");
    appendLog("已请求重载 Natartos 界面。");
  });
});
button("snapshot").addEventListener("click", () => void deviceAction(async connection => {
  await captureGoggles(connection, glassesPreview);
  if (adb !== connection) return;
  captured = true;
  monitorStatus.textContent = "已抓取眼镜画面。";
}));
button("monitor").addEventListener("click", () => {
  if (mirror) { mirror.abort(); return; }
  if (!adb || busy || stream?.active) return;
  const connection = adb;
  const controller = new AbortController();
  mirror = controller;
  monitorStatus.textContent = "正在等待眼镜画面…";
  updateButtons();
  void (async () => {
    try {
      while (!controller.signal.aborted) {
        await captureGoggles(connection, glassesPreview, controller.signal);
        captured = true;
        monitorStatus.textContent = "连续预览中。";
        updateButtons();
      }
    } catch (error) {
      if (!controller.signal.aborted) monitorStatus.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      if (mirror === controller) {
        mirror = undefined;
        if (controller.signal.aborted) monitorStatus.textContent = "预览已停止。";
        updateButtons();
      }
    }
  })();
});
button("save-frame").addEventListener("click", () => {
  const link = document.createElement("a");
  link.href = glassesPreview.toDataURL("image/png");
  link.download = "G3-截图.png";
  link.click();
});

function fitMode() { return fit.value === "contain" ? "contain" : "cover"; }
async function updateBackground() {
  const revision = ++backgroundRevision;
  const file = backgroundFile.files?.[0];
  backgroundReady = false;
  backgroundPreview.hidden = true;
  updateButtons();
  if (!file) return;
  try {
    // Render in a separate canvas so an older, slower image decode cannot overwrite the current selection.
    const frame = document.createElement("canvas");
    frame.width = backgroundPreview.width;
    frame.height = backgroundPreview.height;
    await previewInto(frame, file, fitMode());
    if (revision !== backgroundRevision) return;
    backgroundPreview.getContext("2d")!.drawImage(frame, 0, 0);
    backgroundReady = true;
    backgroundPreview.hidden = false;
  } catch {
    if (revision === backgroundRevision) setStatus("无法读取图片，请选择浏览器支持的 JPG 或 PNG。", true);
  } finally { updateButtons(); }
}
backgroundFile.addEventListener("change", () => void updateBackground());
fit.addEventListener("change", () => void updateBackground());
button("background-apply").addEventListener("click", () => void deviceAction(async connection => {
  const file = backgroundFile.files?.[0];
  if (!file || !backgroundReady) return;
  await applyBackground(connection, await toScreenJpeg(file, fitMode()), appendLog);
  if (adb === connection) setStatus("背景已保存，重新加载眼镜的断连画面后生效。");
}));
button("background-reset").addEventListener("click", () => void deviceAction(async connection => {
  await restoreBackground(connection);
  if (adb === connection) setStatus("已切回原厂背景，重新加载断连画面后生效。");
}));
button("device-log").addEventListener("click", () => void deviceAction(async connection => {
  const output = await run(connection, "tail -n 40 /data/local/tmp/natartos.log /data/local/tmp/fb_receiver.log 2>/dev/null");
  appendLog(output.trim() || "眼镜上暂无这几项诊断日志。");
}));
button("pose-probe").addEventListener("click", () => void deviceAction(async connection => {
  const result = document.getElementById("pose-probe-state")!;
  result.hidden = false;
  result.textContent = "正在检查眼镜的标准传感器和输入接口…";
  const [report, inputListing] = await Promise.all([run(connection, [
    'test -d /sys/bus/iio/devices && echo "iio:present"',
    'for node in /sys/bus/iio/devices/iio:device*; do',
    '  [ -d "$node" ] || continue',
    '  name="$(cat "$node/name" 2>/dev/null)"',
    '  printf "device:%s\\n" "${name:-${node##*/}}"',
    '  for path in "$node"/in_rot_* "$node"/in_incli_* "$node"/in_anglvel_* "$node"/in_accel_* "$node"/in_magn_*; do',
    '    [ -r "$path" ] && [ -f "$path" ] || continue',
    '    case "${path##*/}" in *_raw|*_input|*_quaternion) printf "channel:%s\\n" "${path##*/}" ;; esac',
    '  done',
    'done',
  ].join("\n")), run(connection, "getevent -lp 2>/dev/null")]);
  if (adb !== connection) return;
  const lines = report.trim().split(/\r?\n/);
  const devices = lines.filter(line => line.startsWith("device:")).map(line => line.slice(7));
  const channels = lines.filter(line => line.startsWith("channel:")).map(line => line.slice(8));
  const orientation = channels.filter(channel => /^(in_rot_|in_incli_)/.test(channel));
  const inputs = inputListing.split(/^\s*add device \d+:\s*/m).slice(1).flatMap(block => {
    const name = /^\s*name:\s*"([^"]+)"\s*$/m.exec(block)?.[1];
    if (!name) return [];
    const axes = [
      /(?:EV_REL\b|\bREL\s*\(0002\)|\bREL_[XY]\b)/.test(block) ? "EV_REL" : "",
      /(?:EV_ABS\b|\bABS\s*\(0003\)|\bABS_[XYZ]\b)/.test(block) ? "EV_ABS" : "",
    ].filter(Boolean);
    return [{ name, axes }];
  });
  if (orientation.length) {
    result.textContent = `发现 ${orientation.length} 个可读方向通道。还需确认它们是否随头部动作更新。`;
  } else if (channels.length) {
    result.textContent = `找到 ${channels.length} 个加速度、角速度或磁场通道。标准 IIO 未提供已融合的头追角度。`;
  } else {
    result.textContent = lines.includes("iio:present")
      ? `Linux IIO 中找到 ${devices.length} 个设备，未发现可读的姿态或惯性通道。`
      : "眼镜未提供 Linux IIO 设备目录，未发现标准 IIO 头追输出。";
  }
  appendLog(result.textContent);
  if (devices.length) appendLog(`IIO 设备：${devices.join("、")}`);
  if (channels.length) appendLog(`IIO 通道：${channels.join("、")}`);
  if (inputs.length) {
    appendLog(`标准输入设备：${inputs.map(({name, axes}) => axes.length ? `${name}（${axes.join("、")}）` : name).join("、")}`);
  }
}));
renderApps();
setStatus(canConnect ? "等待连接 G3。" : "当前浏览器无法访问 USB。请在 Windows 的 Chrome 或 Edge 中打开此地址。", !canConnect);
updateButtons();
