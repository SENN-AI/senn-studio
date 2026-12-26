# v1.0 发布门槛与产品边界

全部通过后才合并发布改动，公开源码、一个 Windows x64 安装程序及校验值。缺证、超标或有播出、资料、声音重大问题时保留候选版。私有历史、运营数据、录制、日志和密钥留在本机。

禁止强制手填比分、自动切播、实时抓分和云依赖。更新须人工确认，比赛期间不自动升级。备份、回退和卸载均须保留资料，回退前另存新版增量。

## 安装包与实机验收

- 仅在获准后向官方仓库的 `release/windows` 分支推送候选提交。托管 Windows x64 CI 检查全新安装、从 RC5 升级和卸载。需要留存安装包时，提交消息只放一个 `[v<版本>-windows-package]` 标记，版本与 `package.json` 的正式版本号一致。验证成功后只留存该安装包 7 天，发布另须授权。
- 在独立的 Windows 10 22H2 和 Windows 11 实机环境核查安装、升级与[回退](operator/QUICK_START.md#收工更新和回退)。隔离工作库和端口，使用单独的便携 OBS 场景。
- 按[现场手册](operator/QUICK_START.md)演练一日多场导入、对阵、BP、音频、游戏、中场、换场、恢复、PNG 与结束。核对原资料未变。用真实 OBS 对照 1080p60 基线试录，检查尺寸、动画和音频录制轨道。
- 独立审查公开文件的隐私、安装包清单的可复现性，记录实测值、偏差、问题和未测项。

## 性能与稳定性

[日常检查](../scripts/perf-baseline.mjs)超目标告警，超硬上限失败。发布时按最大样本判定，以下六项须全部达标。

| 字段 | 指标 | 发布上限 |
| --- | --- | --- |
| `startupMs` | 冷启动至可操作 | 3000 ms |
| `feedbackMs` | 点击上屏到首次出现确认框 | 100 ms |
| `receiptMs` | 输出确认 | 200 ms |
| `residentMB` | 进程组常驻内存 | 250 MB |
| `trayMB` | 托盘常驻内存 | 150 MB |
| `idleCpu` | 空闲 CPU | 1 % |

在同一提交的 Windows x64 源码目录中，将 `CSPL_TEST_EXECUTABLE` 指向已安装的 `CSPL-Director.exe`，依次运行 `npm run test:e2e` 和 `npm run test:soak`。后者连续运行 8 小时，每轮在动作后和约一分钟后各核对一次输出回执，并记录轮末内存。两次都须有一个输出连接，回执与当时的信号和版本一致、无画面错误且距采样不足 5 秒。BP 推进产生的新信号单独计时，同一信号的心跳只计一次。同一信号的首次确认时延若发生变化，在线验收和离线复核均拒绝通过。缺任一次观测、采样间隔达到两分钟或旧记录缺少配对信息均需重验。两次采样无法证明其间始终正常，默认自动化输出页不能替代真实 OBS 试录。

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
