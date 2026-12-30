# SENN Studio

[![CI](https://github.com/SENN-AI/senn-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/SENN-AI/senn-studio/actions/workflows/ci.yml) [![MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

SENN Studio 是一款电竞赛事导播台，通过一个 OBS 浏览器来源播出画面和声音。导播台内的预览始终静音，编辑草稿不会改变正在播出的版本。

**当前源码 v1.1.0** · [最新安装包与 SHA-256](https://github.com/SENN-AI/senn-studio/releases/latest) · [更新记录](CHANGELOG.md) · [发布门槛](docs/v1-execution.md)

[正式版 v1.0.2](https://github.com/SENN-AI/senn-studio/releases/tag/v1.0.2) 于 2026-12-29 发布。S16 单工作台目前为候选版，验收进度见[更新记录](CHANGELOG.md)。

Windows x64 安装包**未签名**，运行前请[核对 SHA-256](docs/operator/QUICK_START.md#赛前准备)。已有工作库请先[停播、备份并从托盘退出](docs/operator/QUICK_START.md#收工更新和回退)。

| 用途 | 从哪里打开 |
| --- | --- |
| 日常打开 · Windows x64 | 从本项目 GitHub Releases 下载 `-x64.exe` 安装包。安装后从开始菜单或桌面打开「SENN Studio」 |
| 临时预览 · Mac | 首次按[源码与验证](#源码与验证)完成安装，再从 Finder 双击根目录的 [预览 SENN Studio（临时库）.command](预览%20SENN%20Studio（临时库）.command)。每次新建临时库，输出地址看终端。请先退出已有导播台 |
| 开发 · Mac / Windows | [安装与预览](#源码与验证) · [提交前检查](CONTRIBUTING.md#提交前检查) · [本机打包](releases/README.md) |

目前 Mac 仅支持源码预览和开发，尚无独立安装包。`build/`、`dist/` 是构建文件，`Electron.app` 是开发运行时。[旧版 RC5](https://github.com/SENN-AI/senn-studio/releases/tag/v1.0.0-rc.5) 和[历史版本 v0.3.0](https://github.com/SENN-AI/senn-studio/releases/tag/v0.3.0) 用户请按原版说明启动，升级前完整保留旧库。

## 第一次使用

1. 将程序与资料分开安装。RC5 的「CSPL 导播台」已更名为「SENN Studio」，程序文件仍为 `CSPL-Director.exe`，默认工作库路径不变。日常导播可离线进行。
2. 点「导入赛程」，粘贴[当天对阵与时间](docs/operator/QUICK_START.md#赛前准备)，检查后合并。只播一场可在直播台左栏点「增加场次」。
3. 在「设置 → 开播连接」点「复制源地址」（默认 `http://127.0.0.1:3190/render/live`），按[接入 OBS](docs/operator/QUICK_START.md#接入-obs)设置 1920 × 1080、60 FPS 和音频。
4. 预览「对阵」，核对左侧预览后点「输出」。遇到确认提示先核对场次与素材，有误就点「取消」。在 OBS 短录并回放检查画面、声音和录制轨道。收工时从托盘退出。

## 日常操作

以下说明适用于当前源码。旧版按钮位置见[正式版 v1.0.2 导播指南](https://github.com/SENN-AI/senn-studio/blob/v1.0.2/docs/operator/QUICK_START.md)、[正式版 v1.0.1 导播指南](https://github.com/SENN-AI/senn-studio/blob/v1.0.1/docs/operator/QUICK_START.md)或[正式版 v1.0.0 导播指南](https://github.com/SENN-AI/senn-studio/blob/v1.0.0/docs/operator/QUICK_START.md)。

点主台右上角的太阳或月亮切换深浅外观。OBS 不受影响。

| 入口 | 用法 |
| --- | --- |
| 直播台 | 每天最多 4 场。左栏点场次、右侧点模板只改变预览。核对双画面后点「输出」。需要让 OBS 显示游戏时点「隐藏画面」，视频声随画面停，音乐与混音设置保留。误播时用「急停」 |
| 直播台左栏 | 选择比赛日和场次，「编辑场次」修改资料。导入赛程和 BP 前先核对日期与对象。当天满 4 场后不可再加，跨日分别计数 |
| 混音 | 下方常驻六路。选歌后点该路「播放」，换视频先看左侧预览，再点「输出」。音量与静音独立控制 |
| 素材 | 维护战队、别名、地图和播放列表。已上传的音乐和视频可跨赛事复用 |
| 设置 | 开播连接（OBS、动作编排与手机遥控）、外观与包装（[切换 S15 / S16 白橙丝印](docs/operator/QUICK_START.md#赛前准备)）、赛事设置、新建赛事、复制配置、开播引导、导出预览图、高级（快捷键与 Stream Deck）、资料与版本（备份、更新与日志） |

## 资料与安全

Windows 默认工作库位于 `%LOCALAPPDATA%\CSPL-Director\Library`，设置页会显示实际目录。`data/` 保存本机 JSON、媒体和按日备份，`exports/` 保存 PNG。「备份数据」只复制工作库，更新或回退前还需[退出并另存配置目录](docs/operator/QUICK_START.md#收工更新和回退)。迁移前停服并保留原件。禁止让两个服务同时写同一资料库。

控制窗口由桌面应用打开。桌面接口和 OBS 输出只监听本机回环地址。OBS 联动、全局快捷键和外部控制默认关闭。本机触发接口需单独启用并携带密钥，请勿将控制接口、地址或凭据转发到公网。软件不会启动推流或录制。

[手机遥控](docs/operator/REMOTE.md)默认关闭。未接入[项目证书服务](provision/README.md)的版本（包括 RC5）需由管理员按「高级方式」配置现场域名、手机信任的 HTTPS 证书和 `CSPL_REMOTE_DIR`。手机与电脑须在同一受信专网，扫码后还需电脑授权。仅遥控入口监听一张局域网网卡，退出即关闭。

## 源码与验证

Windows x64 和 macOS（Apple 芯片或 Intel）均可独立开发。安装 Git 和对应架构的 Node.js 22.12+（推荐 24，含 npm）。在包含 `senn.js` 的仓库根目录运行以下命令。首次安装需联网下载依赖、Electron 和 Chromium。

```sh
node senn setup
node senn dev
```

Mac 可用预览脚本代替第二条命令。预览期间保留终端，用本次打印的输出地址，勿用日常端口 3190。结束时从设置、托盘或 Mac 菜单栏退出。

Windows 源码用户仍可先运行「首次安装.bat」，再用「启动 CSPL OBS.bat」或 `npm start` 打开常规资料库。

详见[维护入口](SOURCE_OF_TRUTH.md)、[贡献指南](CONTRIBUTING.md)、[安全政策](SECURITY.md)及[素材说明](NOTICE.md)。项目代码采用 [MIT 许可](LICENSE)。
