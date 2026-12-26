# CSPL 约定

[运行排障](SOURCE_OF_TRUTH.md) · [使用说明](README.md) · [隔离开发与验收](CONTRIBUTING.md) · [产品与发布边界](docs/v1-execution.md)

- 保持单机 OBS Browser Source 与本机 JSON 架构。只交付一个 Windows x64 安装程序，不另打分享包。版本核对 `package.json`、Git 标签和 Releases。
- 制作或修改 OBS 播出模板、CSPL 赛事包装前，完整阅读[视觉规范](docs/design/CSPL_VISUAL_SYSTEM.md)，在进度中说明本次适用的要求。
- 桌面控制台外观由 [appearance.css](src/director/appearance.css) 独立维护。两套外观沿用简洁圆角左轨排版，不影响播出画面与声音。
- 赛事资料、备份、私有配置、密钥、录制与验收证据只留本地，不入 Git。已有资料的电脑更新前[停服备份](docs/operator/QUICK_START.md#收工更新和回退)，源码更新后完整构建并核对 `data/`、`exports/` 不变。迁移先在独立目录验证。

## Codex 与 GitHub 协作

- 一目标一会话，同一目标沿用原会话和分支。新会话先查本地差异、相关 [Issue](https://github.com/SENN-AI/senn-studio/issues)、[PR](https://github.com/SENN-AI/senn-studio/pulls) 和检查结果，缺信息再查历史。
- 按[分支与会话](CONTRIBUTING.md#分支与会话)保护未提交工作。GitHub 写入、合并、发布分别核对授权。
- 验收后仅清理本次临时环境，保留产物。在会话或已授权的 PR 中说明分支、提交、验证和剩余工作，分开报告本机、Windows 与 Ubuntu CI、真实 OBS 和发布状态。
- 按需更新原文档，无需另写交接报告或手工同步进度。大版本交接或文档明显失同步时，仅按明确要求运行 `$neat-freak`。
