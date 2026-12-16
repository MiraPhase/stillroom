# 本地验证 · Local checks

在全新源码根目录运行，建议 Node.js 22.12+，无需安装包。From a fresh checkout, use Node.js 22.12+ with no packages.

```sh
node --test tests/console.test.mjs
```

当前 9 项覆盖 MV3、图标、入口资源、脚本解析及扩展的预设、静音、定时和异常数据恢复。The nine checks cover packaged resources and extension state. They do not play sound or test browser lifecycle events.

## 网页 · Web

可直接打开 `docs/index.html`。要在固定来源验证保存，请用 Python 3 运行以下命令。For a stable origin, start a server with Python 3.

```sh
python -m http.server 8765 --bind 127.0.0.1 --directory docs
```

打开 [本机调音台](http://127.0.0.1:8765/)，在空白配置中调低设备音量。按 P2，调整 WIND，再按 STORE、P3。刷新后切到 P1 再按 P3，核对 WIND。按 PWR 停止，终端按 Ctrl+C 退出。

Open the local page in a clean profile at low volume. Press P2, adjust WIND, then STORE and P3. Reload, select P1 and recall P3. Check WIND, stop playback with PWR and stop the server with Ctrl+C.

## 扩展 · Extension

按 [README](README.md) 加载扩展。按 P2、TIMER，确认显示 15 分钟。关闭弹窗，核对声音持续，重开后检查剩余时间，等到期确认停止。检查扩展管理页有无报错。

Load the unpacked extension in a clean profile. Select P2, press TIMER once and check the 15-minute display. Close the popup, listen for continuity, reopen it and check the remaining time. Verify playback stops at expiry and inspect the extension page for errors.

提交 PR 时标明改动影响网页、扩展或两者，并附测试结果。In a PR, identify the affected edition and include test results.
