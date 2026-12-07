import type { Adb } from "@yume-chan/adb";
import { pushFile, run } from "./device-io";

/** Save a disconnect background for the already enabled background module. */
export async function applyBackground(adb: Adb, jpeg: Uint8Array, log: (s: string) => void): Promise<void> {
  const enabled = await run(adb, "test -f /vendor/natartos/mods/hook_bitmap.so && test -f /vendor/natartos/enabled/hook_bitmap.so && echo yes");
  if (enabled.trim() !== "yes") throw new Error("请先启用眼镜上的新版自定义背景模块。");

  const image = "/data/local/tmp/natartos-background.jpg";
  const temporary = `${image}.${crypto.randomUUID()}.tmp`;
  log("正在保存背景图片…");
  try {
    await pushFile(adb, temporary, jpeg);
    const result = await run(adb, `mv -f ${temporary} ${image} && touch /data/local/tmp/natartos_background && echo saved`);
    if (result.trim() !== "saved") throw new Error("眼镜未能保存或启用此背景图片。");
  } finally {
    await run(adb, `rm -f ${temporary}`).catch(() => { /* Ignore lost device. */ });
  }
  log("背景已保存，眼镜下次加载断连画面时会显示新图片。");
}

export const modules = [
  { id: "stream", name: "电脑投屏", file: "mod_stream.so" },
  { id: "background", name: "自定义背景", file: "hook_bitmap.so" },
] as const;

export async function readAppStatus(adb: Adb) {
  const checks = modules.map(({ id, file }) =>
    `if [ -f /vendor/natartos/mods/${file} ]; then if [ -f /vendor/natartos/enabled/${file} ]; then echo ${id}=enabled; else echo ${id}=disabled; fi; fi`,
  );
  const output = await run(adb, [
    'p=$(pidof dji_glasses | cut -d " " -f1); if [ -n "$p" ] && grep -q /vendor/natartos/natartos_loader.so "/proc/$p/maps"; then echo running; fi',
    '[ ! -r /vendor/natartos/natartos_loader.so ] || echo installed',
    ...checks,
  ].join("; "));
  const results = new Set(output.trim().split(/\s+/));
  return {
    running: results.has("running"),
    installed: results.has("installed"),
    apps: modules.map(module => ({
      ...module,
      state: results.has(`${module.id}=enabled`) ? "enabled" as const
        : results.has(`${module.id}=disabled`) ? "disabled" as const : "missing" as const,
    })),
  };
}

async function expectDone(adb: Adb, command: string, message: string) {
  if ((await run(adb, `${command} && echo done`)).trim() !== "done") throw new Error(message);
}

export async function setAppEnabled(adb: Adb, id: string, enabled: boolean) {
  const module = modules.find(item => item.id === id);
  if (!module) throw new Error("未知的应用。");
  const flag = `/vendor/natartos/enabled/${module.file}`;
  await expectDone(adb, `test -f /vendor/natartos/mods/${module.file} && ${enabled ? "touch" : "rm -f"} ${flag}`, "应用未安装，或当前连接无法写入应用设置。");
}

export async function restartAppInterface(adb: Adb) {
  await expectDone(adb, [
    'p=$(pidof dji_glasses | cut -d " " -f1)',
    'guard=$(cat /data/local/tmp/natartos_inject.pid 2>/dev/null)',
    'parent=$(sed -n "s/^PPid:[[:space:]]*//p" "/proc/$p/status" 2>/dev/null)',
    'test -n "$p" && test -n "$guard" && test "$parent" = "$guard" && touch /data/local/tmp/natartos_restart && kill -TERM "$p"',
  ].join("; "), "眼镜当前没有可重载的 Natartos 会话。");
}

export async function restoreBackground(adb: Adb) {
  await expectDone(adb, "rm -f /data/local/tmp/natartos_background", "无法切回原厂背景。");
}

