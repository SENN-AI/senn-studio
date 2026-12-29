# 本机安装包

日常安装请用[首页的 Windows 下载链接](../README.md)，本机打包成功后才会出现以下产物。

| 平台 | 命令与位置 |
| --- | --- |
| Windows x64 · 本机独立打包 | 在 Windows x64 上运行 `node senn pack`，每次生成 `windows/local-<随机后缀>/`，以终端打印的绝对路径为准 |
| Windows x64 · 原有流程与 CI | `npm run dist:win` 仍输出到 `windows/`。请选择 `CSPL-Director-<版本>-x64.exe`，`win-unpacked/` 供测试使用 |
| macOS | 预留 `macos/`，当前没有独立版或打包命令。请按[源码预览步骤](../README.md#源码与验证)操作 |

以上路径均相对项目的 `releases/`。旧的 `windows-<随机后缀>/` 保持原位。本机产物不外发，正式交付按[发布流程](../docs/v1-execution.md)。
