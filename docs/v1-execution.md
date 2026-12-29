# v1.0 系列发布门槛与产品边界

全部通过后才合并发布改动，公开源码、一个 Windows x64 安装程序及校验值。若验收缺证、指标超过发布上限或硬上限，或播出、资料、声音存在重大问题，须保留候选版。私有历史、运营数据、录制、日志和密钥留在本机。v1.0.1 发布时的超标和未验项见[更新记录](../CHANGELOG.md)。

禁止强制手填比分、自动切播、实时抓分和云依赖。更新须人工确认，比赛期间不自动升级。备份、回退和卸载均须保留资料，回退前另存新版增量。

## 安装包与实机验收

- 仅在获准后向官方仓库的 `release/windows` 分支推送候选提交。托管 Windows x64 CI 检查全新安装、从 RC5 升级和卸载。需要留存安装包时，提交消息只放一个 `[v<版本>-windows-package]` 标记，版本与 `package.json` 的正式版本号一致。验证成功后只留存该安装包 7 天，发布另须授权。
- 在独立的 Windows 10 22H2 和 Windows 11 实机环境核查安装、升级与[回退](operator/QUICK_START.md#收工更新和回退)。隔离工作库和端口，使用单独的便携 OBS 场景。
- 按[现场手册](operator/QUICK_START.md)演练一日多场导入、对阵、BP、音频、游戏、中场、换场、恢复、PNG 与结束。核对原资料未变。用真实 OBS 对照 1080p60 基线试录，检查尺寸、动画和音频录制轨道。
- 独立审查公开文件的隐私、安装包清单的可复现性，记录实测值、偏差、问题和未测项。

## 性能与稳定性

[日常检查](../scripts/perf-baseline.mjs)超目标告警，超硬上限失败。[发布检查](../scripts/check-release.mjs)按最大样本判定，桌面六项都须采样，连续运行另查启动、输出确认和进程组常驻内存。启动、操作反馈、输出确认、空闲 CPU 超过对应发布上限时拦截。

常驻 250 MB 和托盘 150 MB 是优化目标。桌面和连续运行中，内存超过优化目标时保留实测峰值和 WARN，可继续发布。任一内存样本超过 1024 MB 硬上限仍失败。缺样、无效样本或原始验收状态与复算不一致均须重验。

| 字段 | 指标 | 数值 | 发布判定 |
| --- | --- | --- | --- |
| `startupMs` | 冷启动至可操作 | 3000 ms | 发布上限 |
| `feedbackMs` | 可见主台点击上屏至确认框首个可见帧 | 100 ms | 发布上限 |
| `receiptMs` | 信号发出至输出页首次回执 | 200 ms | 发布上限 |
| `residentMB` | 三窗等场景的进程组工作集 | 250 MB | 优化目标 |
| `trayMB` | 收起至托盘后的进程组工作集 | 150 MB | 优化目标 |
| `idleCpu` | 空闲 CPU | 1 % | 发布上限 |

- [上屏反馈](../scripts/verify-desktop.mjs)要求主台可见、未最小化且正常节流。另核对目标场次、动作前后的信号和版本递增，以及对应输出回执。确认框计时不含人工确认耗时。
- [内存采样](../scripts/desktop-harness.mjs)合计 Electron `app.getAppMetrics()` 返回的各进程工作集。收起设置窗前后仍有编辑窗，计入常驻。后台上传或 PNG 导出成功后，待全部窗口释放再计入托盘。导出失败或用户已重开主台时须保留原窗口。CPU 仅取静置样本。
- [桌面记录](../scripts/desktop-evidence.mjs)合并 9 个工作库，按场景、目录名和原始行号复算，包含故障模拟前的正常启动和动作回执。缺库、重复采样、原始记录与汇总冲突均须重验。旧汇总或仅集成场景不能替代完整验收。
- 暂缓首个上传请求，确认两次关窗期间主台仍保留，放行后核对两首曲目均已保存。暂缓期间、故意缺图及中断服务的记录只用于排障，保留原因。损坏配置和旧库的拒绝启动测试无可操作时刻，不生成启动样本。

在与安装验收**同一提交**的 Windows x64 源码目录中，将 `CSPL_TEST_EXECUTABLE` 指向已安装的 `CSPL-Director.exe`，依次运行 `npm run test:e2e` 和 `npm run test:soak`。即使文件内容相同，合并提交也不能替代打包提交。`node senn check` 会清除该变量，仅验证源码版。

连续运行 8 小时，每轮在动作后和约一分钟后各[核对一次回执](../scripts/output-receipt.mjs)，记录轮末内存。两次都须恰有一个输出连接，回执匹配当时的信号与版本、无画面错误且距采样不足 5 秒。BP 推进的新信号单独计时，同一信号的心跳只计一次。同一信号的首次确认时延变化、漏测、间隔达到两分钟或缺少配对信息均须重验，在线验收和离线复核均检查回执。两次采样无法证明其间始终正常，自动化输出页不能替代真实 OBS 试录。

## 本地核验

1. 在仓库外建验收目录，放入原名安装包。将成功的 NSIS 步骤末行 JSON 原样保存为 `nsis-evidence.json`，不含日志时间戳。
2. 按两次命令末行的 `root` 找到各自的 `evidence.jsonl`，分别复制到以下清单的 `desktop` 和 `soak` 路径。
3. 将清单保存为 `release-evidence.json`，保留实测记录。逐项核实后才能将对应的 `passed` 改为 `true`。

```json
{
  "nsis": "nsis-evidence.json",
  "desktop": "desktop/evidence.jsonl",
  "soak": "soak/evidence.jsonl",
  "manual": {
    "windows10": {"passed": false, "record": "review.md"},
    "windows11": {"passed": false, "record": "review.md"},
    "obs1080p60": {"passed": false, "record": "review.md"},
    "rehearsal": {"passed": false, "record": "review.md"},
    "review": {"passed": false, "record": "review.md"}
  }
}
```

运行 `npm run check:release -- <验收目录>`。命令只读核对版本、当前提交、安装包与应用哈希、性能、连续采样、人工结论和记录文件。记录内容由验收人负责。命令不上传或发布。
