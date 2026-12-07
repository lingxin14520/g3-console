import type { Adb } from "@yume-chan/adb";
import { pushFile, run } from "./device-io";
import { headtrackSha256 } from "./headtrack-binary";

type Angles = [number, number, number];
const port = 42420;
const headerLength = 8;
const maxTelemetryLength = 64 * 1024;
const poseType = 0x81;
const infoType = 0x85;

// Eyepiece v1: a transport over the existing authenticated ADB session.
export function readEyepieceFrames(
  data: Uint8Array,
  onFrame: (type: number, payload: DataView) => void,
): Uint8Array<ArrayBuffer> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let start = 0;
  while (start + headerLength <= data.length) {
    if (data[start] !== 0x45 || data[start + 1] !== 0x50) {
      throw new Error("眼镜端返回的不是 Eyepiece 协议。");
    }
    const length = view.getUint32(start + 4, true);
    if (length > maxTelemetryLength) throw new Error("Eyepiece 遥测帧超过接收上限。");
    const payload = start + headerLength;
    if (payload + length > data.length) break;
    onFrame(data[start + 2], new DataView(data.buffer, data.byteOffset + payload, length));
    start = payload + length;
  }
  return data.slice(start);
}

export function readEyepieceAngles(payload: DataView): Angles | undefined {
  if (payload.byteLength !== 24 || payload.getUint8(20) !== 1 || payload.getUint8(21) !== 3) return;
  const angles: Angles = [8, 12, 16].map(offset => payload.getFloat32(offset, true)) as Angles;
  if (angles.every(Number.isFinite)) return angles;
}

export async function inspectEyepiece(adb: Adb) {
  const report = await run(adb, [
    'if [ -r /proc/net/tcp ]; then',
    '  echo socket-table',
    '  awk \'$2 ~ /:A5B4$/ && $4 == "0A" {print "listening"} $2 ~ /:A5B4$/ && $4 == "01" {print "busy"}\' /proc/net/tcp',
    'fi',
  ].join("\n"));
  const values = new Set(report.trim().split(/\s+/));
  return {
    known: values.has("socket-table"),
    busy: values.has("busy"),
    listening: values.has("listening"),
  };
}

export async function watchEyepiecePose(adb: Adb, signal: AbortSignal, onPose: (angles: Angles) => void) {
  const receiver = await inspectEyepiece(adb);
  signal.throwIfAborted();
  if (receiver.busy) throw new Error("Eyepiece 正被其他投屏或头追会话使用。");
  if (receiver.known && !receiver.listening) {
    await watchTemporaryBridge(adb, signal, onPose);
    return;
  }

  const connection = await adb.createSocket(`tcp:${port}`).catch(() => {
    throw new Error("无法连接眼镜上的 Eyepiece 接收端。");
  });
  await watchPoseStream(connection.readable, connection.writable, () => connection.close(), signal, onPose);
}

async function watchTemporaryBridge(adb: Adb, signal: AbortSignal, onPose: (angles: Angles) => void) {
  const [architecture, response] = await Promise.all([
    run(adb, "uname -m"),
    fetch(new URL("./eyepiece-headtrack-arm64", document.baseURI), { signal }),
  ]);
  if (architecture.trim() !== "aarch64") throw new Error("当前设备的架构与 G3 头追组件不兼容。");
  if (!response.ok) throw new Error("网页缺少 G3 头追组件，请刷新控制台后重试。");
  const binary = await response.arrayBuffer();
  if (binary.byteLength < 64 || binary.byteLength > 256 * 1024) throw new Error("G3 头追组件文件大小异常。");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", binary));
  const sha256 = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  if (sha256 !== headtrackSha256) throw new Error("G3 头追组件校验失败，请刷新控制台后重试。");
  signal.throwIfAborted();

  const directory = (await run(adb, "mktemp -d /data/local/tmp/g3-headtrack.XXXXXXXX")).trim();
  if (!/^\/data\/local\/tmp\/g3-headtrack\.[a-zA-Z0-9]{8}$/.test(directory)) {
    throw new Error("无法在 G3 建立头追会话目录，请检查眼镜的 ADB 权限。");
  }
  const cleanup = `rm -f -- '${directory}/bridge' '${directory}/log'; rmdir -- '${directory}'`;
  try {
    signal.throwIfAborted();
    await pushFile(adb, `${directory}/bridge`, new Uint8Array(binary), 0o700);
    signal.throwIfAborted();
    const child = await adb.subprocess.noneProtocol.spawn(
      `chmod 700 '${directory}/bridge' 2>'${directory}/log' && exec '${directory}/bridge' 2>>'${directory}/log'`,
    );
    void child.exited.catch(() => {});
    await watchPoseStream(child.output, child.stdin, () => child.kill(), signal, onPose);
  } catch (error) {
    if (signal.aborted) return;
    const diagnostic = await run(adb, `tail -c 768 '${directory}/log' 2>/dev/null`).catch(() => "");
    if (diagnostic.trim()) console.info("G3 头追接收程序", diagnostic.trim());
    if (diagnostic.includes("Permission denied")) {
      throw new Error("眼镜拒绝执行头追组件。当前 ADB 会话需要可运行的 Eyepiece 接收端。");
    }
    if (diagnostic.includes("test:3 unavailable")) {
      throw new Error("眼镜的头追通道已被占用，或当前固件无法提供该通道。");
    }
    throw error;
  } finally {
    await run(adb, cleanup).catch(() => {});
  }
}

type AdbSocket = Awaited<ReturnType<Adb["createSocket"]>>;
async function watchPoseStream(
  readable: AdbSocket["readable"],
  writable: AdbSocket["writable"],
  closeStream: AdbSocket["close"],
  signal: AbortSignal,
  onPose: (angles: Angles) => void,
) {
  const reader = readable.getReader();
  const writer = writable.getWriter();
  const close = () => { void Promise.resolve().then(closeStream).catch(() => {}); };
  signal.addEventListener("abort", close, { once: true });
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function expectFrame() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      close();
    }, 5000);
  }

  try {
    signal.throwIfAborted();
    expectFrame();
    let handshake = false;
    let pending = new Uint8Array(0);
    for (;;) {
      const { done, value } = await reader.read();
      if (done || signal.aborted) break;
      const data = new Uint8Array(pending.length + value.length);
      data.set(pending);
      data.set(value, pending.length);
      let requestTracking = false;
      pending = readEyepieceFrames(data, (type, payload) => {
        if (type === infoType && !handshake) {
          if (payload.byteLength !== 12 || payload.getUint32(0, true) !== 1) {
            throw new Error("眼镜端 Eyepiece 版本与当前头追协议不兼容。");
          }
          handshake = true;
          requestTracking = true;
        } else if (type === poseType && handshake) {
          const angles = readEyepieceAngles(payload);
          if (angles) {
            expectFrame();
            onPose(angles);
          }
        }
      });
      if (requestTracking) {
        // EP_CTRL, HEADTRACK, on. Eyepiece stops the stream on disconnect.
        await writer.write(new Uint8Array([0x45, 0x50, 0x03, 0, 2, 0, 0, 0, 3, 1]));
      }
    }
    if (!signal.aborted && !timedOut) throw new Error("眼镜端 Eyepiece 已断开。");
  } catch (error) {
    if (!signal.aborted && !timedOut) throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", close);
    reader.releaseLock();
    writer.releaseLock();
    await Promise.resolve().then(closeStream).catch(() => {});
  }
  if (timedOut && !signal.aborted) throw new Error("已连接 Eyepiece，但 5 秒内未收到可用的头追姿态。");
}
