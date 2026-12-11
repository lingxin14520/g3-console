import type { Adb } from "@yume-chan/adb";
import { ReadableStream } from "@yume-chan/stream-extra";

// Pull a file from the device into memory (e.g. a raw LiveView BGRA frame).
export async function pullFile(adb: Adb, path: string): Promise<Uint8Array> {
  const sync = await adb.sync();
  try {
    const reader = sync.read(path).getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  } finally {
    await sync.dispose();
  }
}

// Push raw bytes to a file on the device (root — adbd runs as uid 0).
export async function pushFile(adb: Adb, path: string, bytes: Uint8Array, permission = 0o644): Promise<void> {
  const sync = await adb.sync();
  try {
    await sync.write({
      filename: path,
      file: new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes);
          c.close();
        },
      }),
      permission,
    });
  } finally {
    await sync.dispose();
  }
}

// Run a one-shot command and return its stdout as text.
export async function run(adb: Adb, command: string): Promise<string> {
  const out = await adb.subprocess.noneProtocol.spawnWaitText(command);
  return out;
}

// Legacy ADB does not return an exit status separately.
export async function runChecked(adb: Adb, command: string): Promise<string> {
  const marker = "G3_" + crypto.randomUUID().replaceAll("-","");
  const raw = await run(adb, `( ${command} ); rc=$?; printf '\\n${marker}%d\\n' "$rc"`);
  const output = raw.replace(/\r/g,"");
  const match = new RegExp("\\n" + marker + "(\\d+)\\s*$").exec(output);
  if (!match || match[1] !== "0") throw new Error("设备命令未成功完成" + (match ? " ("+match[1]+")" : ""));
  return output.slice(0,match.index);
}
export interface UsageCounters {
  powerOns: number | null;
  motorStarts: number | null;
  raw?: string;
}

// Counters live in /data/glasses_statistics.json:
//   { "glasses_boot_cnt": N, "motor_start_cnt": N }
export async function readUsage(adb: Adb): Promise<UsageCounters> {
  const raw = await run(adb, "cat /data/glasses_statistics.json");
  try {
    const j = JSON.parse(raw);
    return {
      powerOns: typeof j.glasses_boot_cnt === "number" ? j.glasses_boot_cnt : null,
      motorStarts: typeof j.motor_start_cnt === "number" ? j.motor_start_cnt : null,
      raw,
    };
  } catch {
    return { powerOns: null, motorStarts: null, raw };
  }
}
