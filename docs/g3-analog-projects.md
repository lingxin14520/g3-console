# DJI Goggles 3 模拟图传与模拟器项目更新

核对日期 2026 年 12 月 9 日。

## 内置射频接收 5.8 GHz 模拟图传

| 项目 | G3 固件 | 已公开的实测进展 |
| --- | --- | --- |
| [OpenDJI 上游](https://github.com/LAP87/OpenDJI) · [更新日志](https://github.com/LAP87/OpenDJI/blob/main/CHANGELOG.md) · [我的 fork](https://github.com/lingxin14520/OpenDJI) | `01.00.1400`，构建 32055 | 上游 Unreleased 记录了内置 Sparrow2 接收 5805 MHz（A4）真实模拟图传并在 G3 上解码 NTSC 视频。还加入了按频段选择天线路径的逻辑。 |
| [free-visor](https://github.com/mojavemesa-lgtm/fuck-visor) · [12 月 8 日实测记录](https://github.com/mojavemesa-lgtm/fuck-visor/commit/54ba3a0becc89851123b4777cca0b72f806f6ed4) | `01.00.1600`，构建 38460 | 基于 OpenDJI，在近距离收到 ESP32-S3 发出的模拟彩条。日志仍有周期性接收中断和运行中停滞，尚缺持续飞行验证。 |
| [Shramko Analog FPV Link](https://github.com/AndriiShramko/shramko-analog-fpv-link) | 以项目后续实测记录为准 | 开源研究项目。Windows 投屏工具 v1.6.6 新增了它的入口，入口展示项目资料。 |

12 月 9 日有[社区帖子](https://www.reddit.com/r/fpv/comments/1yggiop/persistent_root_persistent_analog_one_click/)声称提供面向 01.00.1600 的一键方案。评论里已有用户反馈扫频、手动选频和菜单覆盖问题。原仓库及独立飞行实测尚待核对。

商用方案可参考 [Oscar Liang 的 Visor Analog 实测](https://oscarliang.com/dji-goggles-3-visor-analog-review/)。他在 G3 上实际飞行时记录了约 20 ms 的平均延迟和弱信号下的延迟波动。该结果对应评测时的 Visor Beta。

## PC 模拟器 USB 投屏

[Shramko Goggles Link 上游](https://github.com/AndriiShramko/shramko-goggles-link) · [v1.6.6 更新记录](https://github.com/AndriiShramko/shramko-goggles-link/blob/main/docs/releases/1.6.6.md) · [Windows 下载页](https://drony-bydgoszcz.flyreelstudio.eu/en/dji-goggles/) · [我的 fork](https://github.com/lingxin14520/shramko-goggles-link) · [简体中文语言包](https://github.com/lingxin14520/shramko-goggles-link-zh-cn)

- Windows 10/11 可以通过 USB 把电脑画面送入 G3，项目支持 1080p 和 50／100 fps 模式，实际显示帧率随捕获负载变化。
- G3 自带头追可以通过 OpenTrack 回传到电脑。自带的 ShramkoGSFPV 从 v1.6.3 开始可以直接使用这一数据控制模拟器视角。
- v1.6.6 增加了界面语言相关更新和模拟图传研究入口，改善了部分高刷新率电脑播放 360° 视频时的卡顿表现。
