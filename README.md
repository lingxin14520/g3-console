# G3 中文控制台

用于连接已提供 USB ADB 接口的 DJI Goggles 3。包含应用管理、画面预览、电脑投屏、自定义背景和操作日志。

在本项目目录运行：

    npm ci
    npm run dev

本机预览地址为 http://127.0.0.1:8770/ 。生产构建可运行 npm run build，输出至 dist/site。

网页访问设备需要支持 WebUSB 的浏览器和可信来源。本机开发地址可直接使用，远程部署请使用可信 HTTPS。

## 一键开启 ADB

眼镜开机后默认没有 ADB（处于 8 接口的 DUML 形态）。点「一键开启 ADB」，页面直接用 WebUSB 跑 toolya 的 DUML 流程：定位带 bulk `0x04`/`0x85` 的接口 → 28 包握手等 `</dji>` → 发 `cmd_set 0x07 / cmd_id 0x64`，未生效则扫 `0x60–0x6F`；眼镜重新枚举即视为成功，随后自动尝试连接。帧格式自检对照 toolya 的验证向量，自带 CRC 表，不依赖 WASM（`src/device-adb-enable.ts`、`src/duml-tables.ts`）。

Windows 需先用 Zadig 给眼镜 DUML 接口（`VID 2CA3 / PID 0020`、`MI_04`、端点 `0x04/0x85`）安装 **WinUSB** 驱动。

## 启动 Natartos

连接后点「启动 Natartos」等价于 `toolya natartos start`（`src/natartos-session.ts`）：校验 `/vendor/natartos/inject.sh` → 建 `/data/local/tmp` → SELinux 转 permissive（`busybox devmem` 写 `selinux_state` 的 enforce 字节）→ 清掉上次会话残留 → `setsid sh inject.sh … & sleep 2`（末尾的 sleep 让 adb shell 多活两秒，否则 setsid 还没脱壳就被 adb 一起收掉）→ 用 `mods loaded: N` 与 `/proc/<pid>/maps` 双重确认。成功后长按 BACK 打开 Natartos 菜单。

MOD 只在本次开机有效，重启后重新点一次即可。

## 通过 USB 读取 G3 头追

连接眼镜后，在「数据回传」点击「连接眼镜头追」。页面显示偏航、俯仰与横滚角度。控制台优先连接眼镜已运行的 Eyepiece v1 接收端。眼镜未运行接收端时，控制台使用现有 ADB 会话临时启动仅采集姿态的组件，需要设备允许执行会话临时目录中的文件。

此方式不依赖 OpenTrack。点击「停止眼镜头追」或断开 USB 会结束会话。穿越摇杆 3 的姿态和眼镜五向摇杆的按键是不同数据来源。

有实时读数后，戴好眼镜，保持平视并点击「设为正前方」。偏航、俯仰和横滚会同时归零，随后显示相对该姿态的角度。该零点仅用于本次监听，可随时重新设定。

独立接收器的源码在 `native/`，基于 [Eyepiece 头追实现](https://github.com/zuim/natartos/tree/d16ea32e77805e0b204788a1df2a8d8750b151f2/mods/eyepiece/bridge)，按 AGPL-3.0-or-later 授权。使用 Windows Android NDK 执行 `pwsh -File native/build.ps1 -NdkRoot <NDK 路径>` 可重建二进制和校验文件。

## 接收 OpenTrack 数据

在另一个终端运行 `node tools/pose-ws-relay.mjs 4242 http://127.0.0.1:8770`。把 OpenTrack 的 UDP 输出指向 `127.0.0.1:4242`，然后在网页的「数据回传」中点击「监听 OpenTrack」。页面地址不同则将最后一个参数改为实际来源，包含协议和端口。

桌面版自带 UDP 接收端。使用桌面监听时，可停止网页中继或改用另一个 UDP 端口。

基于 toolya — https://toolya.dev。许可及署名见 LICENSE、NOTICE 和 THIRD-PARTY-NOTICES。
