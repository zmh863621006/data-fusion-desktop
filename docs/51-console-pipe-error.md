# 测试进程残留与 EPIPE 修复

2026-12-01 用户截图指向 `.tmp/smoke-source-tabs.cjs` 的 `SessionRecoveryService.verificationWarning`：`console.warn` 写入已关闭的日志管道，出现 `EPIPE: broken pipe, write`。核对进程确认，前次直接从 PowerShell 启动的 Electron22 测试程序仍在运行，原启动命令已退出；该残留进程及其八个子进程已按路径、命令和父子关系核实后结束，没有关闭其他 Electron 应用。

测试入口统一经 `scripts/run-ui-smoke.mjs` 启动，父进程等待测试退出，并负责其独立资料目录的清理。Chromium 的资料路径在启动参数中明确指定；测试本体不再另建资料目录，也不在 Electron 退出前尝试删除占用文件。绕开入口直接运行该测试会立即退出，不创建测试页面。

主程序与源页面测试增加局部控制台管道保护：只处理 stdout／stderr 的 EPIPE，停止向已断开的控制台继续写入；应用文件日志照常保存，其他运行异常继续交给原错误处理，不做全局忽略。测试丢失输出通道时直接失败退出，避免留下无人管理的测试页面。

验证：15 项日志及保护单元测试、类型检查、现代及 Win7 构建通过；Electron44／22 分别真实断开 stdout 和 stderr，四次 EPIPE 均被安全处理，文件日志保留。两套内核均验证直接测试入口被拒绝，并经统一入口完成源标签／会话保留测试及退出清理。没有查询真实业务或修改已安装应用资料，尚未发布安装包。
