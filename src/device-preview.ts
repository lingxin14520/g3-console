import type { Adb } from "@yume-chan/adb";
import { pullFile, run } from "./device-io";
import { bgraToCanvas, SCREEN_H, SCREEN_W } from "./image";

const framePath = "/data/local/tmp/screencap.bin";
const frameBytes = SCREEN_W * SCREEN_H * 4;

export async function captureGoggles(adb: Adb, canvas: HTMLCanvasElement, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const result = await run(adb, [
    'p=$(pidof dji_glasses | cut -d " " -f1)',
    `test -n "$p" && grep -q /vendor/natartos/mods/hook_overlay.so "/proc/$p/maps" && rm -f ${framePath} && kill -WINCH "$p" && echo requested`,
  ].join("; "));
  if (result.trim() !== "requested") throw new Error("请先在眼镜当前会话加载 Natartos 显示模块。");

  for (let attempt = 0; attempt < 10; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 300));
    signal?.throwIfAborted();
    if ((await run(adb, `stat -c %s ${framePath} 2>/dev/null`)).trim() !== String(frameBytes)) continue;
    const bytes = await pullFile(adb, framePath);
    signal?.throwIfAborted();
    if (bytes.byteLength !== frameBytes) continue;
    bgraToCanvas(bytes, canvas);
    return;
  }
  throw new Error("等待眼镜画面超时。");
}
