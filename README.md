# G3 中文控制台（iOS 极简白 · 穿越摇杆 3 VR 手柄 · Via 浏览器 · 手机投屏）

## 0.1.0 安全更新

[下载 Windows 桌面版和 Android 安装包](https://github.com/lingxin14520/g3-console/releases/tag/v0.1.0)。Windows 版请解压整个便携 ZIP，再运行目录内的 EXE。局域网投屏需使用新版桌面端与 Android 1.1 客户端。在桌面开启接收，将完整配对链接私下复制到手机应用。链接包含临时密钥，停止接收后作废。旧版浏览器发送页和未配对 JPEG 已停用。USB 抓取仍可用。

连接和启动只读取设备现有 SELinux 状态。受保护设备可查看状态，不能启动要求开发设备策略的模组。软件不会修改内核内存。应用管理器不包含在 Tinkerglass 正式安装包中。恢复发布前仍需通过实机安装、更新、卸载和启动验证。

面向 **DJI Goggles 3** 的中文 WebUSB / Electron 桌面控制台与独立 Android 原生 App。采用 iOS 极简白视觉体系与细腻动效（遵循 `emilkowalski/skills` 动效与交互标准），支持电脑投屏、手机投屏、内置 Via 极简浏览器、**穿越摇杆 3（RC Motion 3）200Hz AR 光标当 VR 体感手柄**、头追校准、一键开启 ADB 与启动 Natartos。

## 核心亮点

- **iOS 极简白界面与动效**：毛玻璃吸顶顶栏、分段滑动指示器、Sonner 风格悬浮轻提示、按键微压反馈（`scale(0.97)`）、实时穿越摇杆 3 激光坐标画板，全面支持 `prefers-reduced-motion`。
- **穿越摇杆 3（RC Motion 3）VR 体感手柄**：直接读取眼镜端 `/dev/input/event1`（`ext_touch` 1920×1080 200Hz 绝对坐标 + 扳机）以及 `wheel_keys` / `ext_key`，戴着眼镜空中指哪点哪操作 Windows 电脑或 Android 手机。
- **内置 Via 极简浏览器**：桌面端内置极简白风格 Via 浏览器窗口，免选屏弹窗一键直投到 G3 眼镜，并支持摇杆翻页与后退；Android 手机端可一键拉起本机真 Via 浏览器或内置极简 Via。
- **手机投屏到眼镜（三种方式）**：
  1. **Android 原生 App（`android-app/`）**：双头 Type-C 直连 G3 眼镜（免 Root、内置 DUML 一键开 ADB + USB ADB 客户端 + Natartos 启动 + 后台录屏推流 + 无障碍虚拟光标操控手机）。
  2. **局域网无线投屏中转**：电脑桌面端开启 HTTP 接收端，手机浏览器或 Android App 无线推流到电脑再转推眼镜。
  3. **Android USB ADB 抓取**：电脑同时连接 Android 手机与 G3 眼镜，直接抓取手机画面并支持眼镜操控手机。
- **USB 直连头追与 OpenTrack 接收**：支持零点校准、五向摇杆监听与桌面托盘后台保活。

## 快速运行（电脑桌面端）

```bash
npm ci
npm run build
npx electron .
```

Windows 可直接双击根目录的 `启动G3控制台.bat`，或打包绿色便携版：

```bash
npm run build:desktop
```

网页开发预览（`http://127.0.0.1:8770/`）：

```bash
npm run dev
```

> Windows 首次使用需用 Zadig 给眼镜 DUML 接口（`VID 2CA3 / PID 0020`、`MI_04`、端点 `0x04/0x85`）安装 **WinUSB** 驱动。

## Android 原生 App（`android-app/`）

- 用 Android Studio 打开 `android-app/` 即可编译安装；
- 仓库已内置 GitHub Actions（`.github/workflows/build-android-apk.yml`），推送后可在 Actions 页面自动下载构建好的 `G3-Mobile-Console-debug-apk`。

## 许可与致谢

基于 `toolya`（https://toolya.dev）、`Natartos` 与 `Eyepiece` 头追组件构建，采用 **AGPL-3.0** 开源协议。详见 `LICENSE`、`NOTICE` 与 `THIRD-PARTY-NOTICES`。
