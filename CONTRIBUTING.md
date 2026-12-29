# 参与贡献

## 隔离开发

按[源码与验证](README.md#源码与验证)在各机克隆同一分支，使用对应架构的 Node.js。可用 `node -p "process.platform + ' ' + process.arch"` 核对。新克隆、更换架构或锁文件变更后运行 `node senn setup`，不要跨设备复制依赖、构建目录、个人配置或工作库。

`node senn dev` 每次分配临时库与独立端口。要保留开发库，设定独立绝对路径 `CSPL_INSTALL_ROOT` 和空闲的非 3190 端口 `PORT` 后运行 `npm run dev`。禁止多服务共写同一库。

修改包装或控制台前参阅[设计与资料约定](AGENTS.md)。

## 分支与会话

- 按[协作约定](AGENTS.md#codex-与-github-协作)串行开发，每个工作树只设一名写入者。仅独立并行或隔离验收时另建工作树，分开资料库和端口。依赖前一项的开发等其合并后开始。
- 新功能先 `git fetch origin`，核对本地改动，从最新 `origin/master` 创建 `feature/<主题>` 或 `fix/<主题>`。无法核实主线时说明原因。
- 合并前复核最新主线、冲突与当前提交的 CI。合并后再次 `git fetch origin` 核实结果。工作区干净才切回 `master`，用 `git merge --ff-only origin/master` 快进。若已分叉，保留双方提交并报告。

## 提交前检查

可先运行 `npm run check:contracts` 核对 Git 跟踪范围、文档链接、命令和源码版本。提交前在图形桌面登录会话运行 `node senn check`，按终端输出保存证据。该命令包含 Playwright 网页测试和源码桌面验收。环境限制浏览器时须注明未跑项。安装版按[发布门槛](docs/v1-execution.md#性能与稳定性)另验，真实播出用独立 OBS 场景核对尺寸、动画和录制音轨。

Mac 首次验收另测赛程粘贴、⌘Z 撤销和输出页，从菜单栏或 Dock 重开收起的主台，退出后确认端口释放。密钥验收需可用的登录钥匙串。

按需查看[手机遥控的 Windows 专项验收](docs/operator/REMOTE.md#隔离验收)、[本机打包](releases/README.md)和[正式发布检查](docs/v1-execution.md#本地核验)。

## Issue 与 Pull Request

Issue 写明目标和验收条件。缺陷按[模板](.github/ISSUE_TEMPLATE/bug_report.yml)提供复现信息，安全问题按[安全政策](SECURITY.md)私下报告。每个 PR 聚焦一个主题，按[模板](.github/pull_request_template.md)关联 Issue，补齐测试和使用说明。
