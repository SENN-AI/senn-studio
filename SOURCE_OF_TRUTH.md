# SENN Studio 维护入口

## 运行态排障核对顺序

1. 在「设置 → 资料与版本」核对程序版本和实际资料目录。检查主台保存状态，再核对该库的 `data/state.json`、`data/assets/` 和 `exports/`。旧交接记录不能证明当前状态。
2. 「输出前确认」等待导播决定。「输出页已接入」只说明有输出页连接。[主台「已确认」](src/director/output-status.ts)要求当前信号和播出版本匹配、回执无画面错误且未满 5 秒。
3. 普通浏览器也会回报。[多页连接时](server/director/air.mjs)，主台取首个连接的回执。关闭多余的测试页，在独立 OBS 场景[核对画面、动画并试录回放音轨](docs/operator/QUICK_START.md#接入-obs)。

[使用与更新](README.md) · [隔离开发与验收](CONTRIBUTING.md) · [发布门槛](docs/v1-execution.md)
