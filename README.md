# Stillroom · SC-01 环境声调音台

[在线试听](https://miraphase.github.io/stillroom/) · [下载扩展](https://github.com/MiraPhase/stillroom/releases/latest/download/stillroom-extension.zip) · [English](README.en.md) · [测试与贡献](TESTING.md) · [素材说明](ASSETS.md)

把雨留在窗外，把壁炉搬到桌边。五根推子分别控制细雨、山风、壁炉、褐噪和房间底噪。声音由浏览器实时合成，白猫的呼噜声还得自备。

![深色 SC-01 网页版正在播放雨声，示波器、五路推子、主音量与预设按钮](media/console.jpg)

## 先听听山间小屋

下载源码并解压，双击 `docs/index.html` 即可试用。先调低设备音量，再按 **P2**。把 **WIND** 拉到 20%，把 **FIRE** 留在 72%，听听风停了一半的山间小屋。

- **STORE → P1 / P2 / P3** 会覆盖所选槽位。以后短按对应按钮即可调回。
- **TIMER** 依次切换 15、30、60 分钟和关闭定时。**MUTE** 静音，**PWR** 开关电源。网页版需要保留标签页。
- 网页通过 `localStorage` 记住设置。直接打开文件时，浏览器可能限制保存，见[本地运行指南](TESTING.md)。

## 想关掉面板继续听？

下载扩展 ZIP 并解压。用 Chrome 116+ 打开 `chrome://extensions`，开启开发者模式，点「加载已解压的扩展程序」，选中含 `manifest.json` 的解压目录（源码中为 `extension/`）。点工具栏图标打开调音台。关掉弹窗后仍可播放，停止请按 **PWR**。

![扩展弹窗正在播放 P2 山间小屋，定时 15 分钟](media/popup.jpg)

扩展用 `storage` 保存本机设置和预设，`offscreen` 在弹窗关闭后合成声音，`alarms` 处理定时。无需麦克风或网站访问权限。网页和扩展的预设各自保存，无法互相同步。可在扩展管理页停用或移除，清除站点数据或移除扩展前请记下常用配方。

喜欢这台小机器，欢迎点颗 Star。也欢迎在 Issues 留下五个百分比和一个配方名。报错请注明网页或扩展、浏览器版本与复现步骤。


[MIT](LICENSE) · [Mira](https://github.com/MiraPhase)
