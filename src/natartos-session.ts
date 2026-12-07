import type { Adb } from "@yume-chan/adb";
import { run } from "./device-io";

// `setenforce 0` is neverallow-blocked on the G3, so the enforce byte of
// selinux_state is written through busybox devmem. Session-only, resets on reboot.
const SELINUX_PERMISSIVE = [
  "for A in 0x17b6648 0x17e6888; do",
  "V=$(busybox devmem $A 32 2>/dev/null) || continue;",
  'case "$V" in 0x01000100|0x01000000) busybox devmem $(printf 0x%X $((A+1))) 8 0x00; break;; esac;',
  "done;",
  "cat /sys/fs/selinux/enforce 2>/dev/null",
].join(" ");

// dji_glasses counts as "running" only when the natartos loader is mapped into it.
export const NATARTOS_RUNNING_PROBE =
  'p=$(pidof dji_glasses | cut -d " " -f1); if [ -n "$p" ] && grep -q /vendor/natartos/natartos_loader.so "/proc/$p/maps"; then echo running; fi';

const LOADER_LOG = "/data/local/tmp/natartos.log";

export interface NatartosSession {
  running: boolean;
  detail: string;
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// inject.sh stops dji_glasses, which re-enumerates USB and tears this shell down.
// A run() that throws mid-sequence is therefore expected, not fatal.
async function tryRun(adb: Adb, command: string): Promise<string> {
  try {
    return await run(adb, command);
  } catch {
    return "";
  }
}

/** Start (or restart) the natartos session: inject.sh relaunches dji_glasses with the loader. */
export async function startNatartosSession(adb: Adb, log: (message: string) => void): Promise<NatartosSession> {
  const installed = await tryRun(adb, "[ -f /vendor/natartos/inject.sh ] && [ -f /vendor/natartos/natartos_loader.so ] && echo yes");
  if (!installed.includes("yes")) throw new Error("眼镜上没有安装 Natartos，请先安装后再启动。");

  log("正在准备运行环境…");
  await tryRun(adb, "mkdir -p /data/local/tmp; chown shell:shell /data/local/tmp 2>/dev/null; chmod 0771 /data/local/tmp");

  const mode = (await tryRun(adb, SELINUX_PERMISSIVE)).trim();
  if (mode === "0") log("SELinux 已放开（本次开机内有效）。");
  else log("SELinux 状态未能确认，继续尝试启动。");

  // A stale fb_stop / pid from the previous session makes the overlay loop
  // cleanup→restart, so the UI never settles with the mods up.
  log("正在清理上次会话的运行时状态…");
  await tryRun(adb, "rm -f /data/local/tmp/fb_stop /data/local/tmp/fb_override /data/local/tmp/natartos_restart /data/local/tmp/natartos_inject.pid");
  await tryRun(adb, `rm -f ${LOADER_LOG}`);
  await tryRun(adb, "sync && echo 3 > /proc/sys/vm/drop_caches");

  log("正在用 Natartos 加载器重启界面…");
  // The trailing `sleep 2` matters: without it the shell exits the instant it
  // forks, adbd tears the exec down, and inject.sh dies before setsid detaches it
  // into its own session — the mods then never start (same handling as toolya's
  // natartos start).
  await tryRun(adb, "setsid sh /vendor/natartos/inject.sh </dev/null >/dev/null 2>&1 & sleep 2");

  log("等待界面重新拉起（USB 可能短暂中断）…");
  let loaded = false;
  for (let i = 0; i < 10 && !loaded; i++) {
    await sleep(1500);
    const text = await tryRun(adb, `cat ${LOADER_LOG} 2>/dev/null`);
    if (/mods loaded:\s*[1-9]/.test(text)) loaded = true;
    else if ((await tryRun(adb, NATARTOS_RUNNING_PROBE)).trim() === "running") loaded = true;
  }

  const tail = (await tryRun(adb, `tail -n 8 ${LOADER_LOG} 2>/dev/null`)).trim();
  if (tail) log(tail.replace(/\s*\n\s*/g, " | "));

  if (loaded) {
    log("Natartos 已加载：长按 BACK 可打开菜单。");
    return { running: true, detail: "运行中" };
  }
  return { running: false, detail: "已发送启动指令，但没有检测到加载器（USB 可能中断，重连后再点一次）" };
}
