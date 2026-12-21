# 参与贡献

## 隔离开发

在 Windows x64 或 Mac 安装 Git、Node.js 22.12+（推荐 24）与 npm。两台机器各自克隆同一开发分支，在仓库根目录执行以下命令。Apple 芯片使用 arm64 Node，Intel 使用 x64。用 `node -p "process.platform + ' ' + process.arch"` 核对。

```sh
node senn setup
node senn dev
```

新克隆、更换架构或锁文件变更后重新执行 `node senn setup`。请勿跨设备复制 node_modules、构建目录、个人配置或工作库。

`dev` 使用系统临时目录中的新库和独立端口，不作为长期资料。要保留开发库，同时指定独立的绝对路径 `CSPL_INSTALL_ROOT` 与空闲的非 3190 端口 `PORT` 后运行 `npm run dev`。勿让多个服务写入同一目录。

修改 OBS 播出模板或 CSPL 赛事包装视觉时，先完整阅读[视觉规范](docs/design/CSPL_VISUAL_SYSTEM.md)。桌面控制台提供暗黑（默认，`dark`）与浅白（`light`）两套外观，统一继承简洁圆角左轨排版，在「设置 → 外观与包装」切换，见 `src/director/appearance.css`，不影响 OBS 播出画面与声音。

## 分支与会话

按[协作约定](AGENTS.md#codex-与-github-协作)核对工作区与相关 Issue、PR。新功能先执行 `git fetch origin`，从最新的 `origin/master` 建分支。续做已有功能时沿用原分支。日常在同一工作树串行开发，独立并行时才另建工作树并隔离资料库和端口。

## 提交前检查

```sh
node senn check
```

在登录图形桌面的用户会话执行。命令组成、隔离资料库和验收证据目录以 `senn.js`、`package.json` 和脚本输出为准。

Mac 首次验收时，确认导播台能粘贴赛程、⌘Z 撤销，打开终端给出的输出地址并核对画面。用菜单栏或 Dock 重新打开收起的主台，用「设置 → 退出」退出，确认端口释放，再跑上述检查。涉及密钥的验收需要可用的登录钥匙串。手机遥控默认关闭，[自动证书和专项演练](docs/operator/REMOTE.md)使用 Windows 网络配置与测试工具，不是 Mac 本地开发的前提。

Windows x64 的 `node senn pack` 在 `releases/` 下独立打包，不发布。`npm run dist:win` 保留原输出路径。`npm run test:soak` 运行八小时稳定性测试。涉及真实播出时，用单独的 OBS 场景检查输出尺寸、动画和音频录制轨道。

请勿提交比赛资料、上传素材、导出文件、个人配置、访问令牌、构建产物或本地验收记录。新增素材请说明来源与许可。

## Issue 与 Pull Request

报告问题时提供复现步骤、预期结果、实际结果、系统和 Node.js 版本。安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。每个 PR 尽量聚焦一个主题，说明对控制台、播出画面和已有资料的影响，并补充对应测试和使用说明。
