# CSPL 约定

- 接手、版本与状态见 [维护入口](SOURCE_OF_TRUTH.md)，操作见 [README](README.md)，隔离开发与提交前检查见 [贡献指南](CONTRIBUTING.md)。
- OBS 播出模板/CSPL 赛事包装前完整读 docs/design/CSPL_VISUAL_SYSTEM.md 并在进度说明中确认；桌面控制台两套外观（暗黑默认、浅白）统一继承简洁圆角左轨排版，在「设置 → 外观与包装」切换，独立维护于 src/director/appearance.css。
- 单机 OBS Browser Source+本机 JSON 架构；仅公开源码和单一 Windows x64 安装程序，不生成双分享包。
- 历史交接/迁移/本地验收不作功能或状态依据；版本以 package.json、Git 标签、Releases 为准。
- data/、exports/、本机备份、私有配置、密钥、录制、验收资料留本地，不入 Git。
- 开发验收隔离：优先 node senn dev/node senn check；自定义库须设独立绝对路径 CSPL_INSTALL_ROOT 和非 3190 PORT。
- 已有资料电脑更新前停服备份；源码更新后完整构建、核对 data/、exports/ 不变；迁移先独立目录验证。
- 验收后清理临时环境并保留产物。

## Codex 与 GitHub 协作

- 一个可独立验收的目标开一个会话。同一目标的开发、修复和验收沿用原会话与分支。新会话先查本地差异、相关 [Issue](https://github.com/SENN-AI/senn-studio/issues)、[PR](https://github.com/SENN-AI/senn-studio/pulls) 和检查结果，缺信息时再查相关历史。无需常驻主会话或人工同步进度。
- 默认串行。新功能先执行 `git fetch origin`，核对远端主线和本地改动，直接从最新 `origin/master` 创建 `feature/<主题>` 或 `fix/<主题>`。无法确认最新版本时说明原因。保护未提交工作，依赖前一项的开发等其合并后再开始。
- Issue 记录目标和验收条件，PR 关联 Issue、改动与实测结果。合并前复核最新主线、冲突和当前提交的 CI。GitHub 写入、合并及发布分别核对授权。合并后重新执行 `git fetch origin` 核实结果。确认工作区干净后切回 `master`，用 `git merge --ff-only origin/master` 快进。若已分叉，保留双方提交并报告。
- 结束时在会话或已授权的 PR 中说明分支、提交、验证结果和剩余工作。按需更新现有文档，无需逐次另写交接报告。大版本交接或文档明显失同步时，按用户明确要求运行 `$neat-freak`。
- 日常在同一工作树切换分支，每个工作树同一时间只设一名写入者。仅为独立并行任务或隔离验收增加工作树，各自使用独立资料库和端口。分开报告本机验证、Windows 和 Ubuntu CI、真实 OBS 验收及正式发布状态。
