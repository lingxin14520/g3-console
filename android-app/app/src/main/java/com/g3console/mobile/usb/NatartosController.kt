package com.g3console.mobile.usb

/**
 * Starts Natartos on DJI Goggles 3 over USB ADB.
 * 1:1 port of g3-console/src/natartos-session.ts.
 */
object NatartosController {
    private const val RUNNING_PROBE =
        "p=\$(pidof dji_glasses | cut -d \" \" -f1); if [ -n \"\$p\" ] && grep -q /vendor/natartos/natartos_loader.so \"/proc/\$p/maps\"; then echo running; fi"

    fun startSession(adb: UsbAdbClient, log: (String) -> Unit): Boolean {
        val installed = adb.shell("[ -f /vendor/natartos/inject.sh ] && [ -f /vendor/natartos/natartos_loader.so ] && echo yes")
        if (!installed.contains("yes")) {
            throw IllegalStateException("眼镜上未检测到 Natartos，请先在眼镜安装 Natartos。")
        }

        log("正在准备运行环境…")
        val mode = adb.shell("getenforce 2>/dev/null || cat /sys/fs/selinux/enforce").trim()
        check(mode.equals("Permissive", true) || mode == "0") { "当前设备策略不允许启动模组，已保留原厂界面。" }

        log("清理上次会话残留…")
        adb.shell("rm -f /data/local/tmp/fb_stop /data/local/tmp/fb_override /data/local/tmp/natartos_restart /data/local/tmp/natartos_inject.pid /data/local/tmp/natartos.log")

        log("正在使用 Natartos 加载器重启眼镜界面…")
        try {
            adb.shell("setsid sh /vendor/natartos/inject.sh </dev/null >/dev/null 2>&1 & sleep 2", 4000)
        } catch (_: Exception) {}

        for (i in 0 until 8) {
            Thread.sleep(1500)
            val txt = try { adb.shell("cat /data/local/tmp/natartos.log 2>/dev/null") } catch (_: Exception) { "" }
            if (Regex("mods loaded:\\s*[1-9]").containsMatchIn(txt)) {
                log("Natartos 已加载！长按眼镜 BACK 可打开菜单。")
                return true
            }
            val probe = try { adb.shell(RUNNING_PROBE).trim() } catch (_: Exception) { "" }
            if (probe == "running") {
                log("Natartos 已加载！")
                return true
            }
        }
        log("已发送启动指令，如 USB 重新枚举请重新点击「连接 G3」。")
        return false
    }
}
