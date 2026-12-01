# 特种设备统一认证中文产品名兼容修复

2026-12-01，用户安装本地 `1.1.19` 后，特种设备登录仍返回 `status=-1`、服务器内部错误。复查确认当前版本及新 authorization 入口均已生效，前一轮只修正入口初始化和错误提示仍不足以解决问题。

## 可重复的实际原因

安装包 `package.json` 的 `productName` 是“数据融合助手”。Electron 默认把它加入 User-Agent，形成 `数据融合助手/1.1.19` 产品项。统一认证网关收到该中文产品项时，即使来自完全干净的浏览器资料目录，也在 authorization 阶段直接返回错误；正常开发脚本默认产品名为 ASCII，因此之前单纯验证 Electron 内核未覆盖这一差异。

最新现机缓存中的失败 URL 为 canonical authorization 地址，不包含一次性 `store_code`；响应使用 `Cache-Control: private, must-revalidate`、`Pragma: no-cache`。这不支持旧失败票据被重放、或页面仅从缓存恢复的解释。此前进一步考虑的“现有 SSO Cookie 上下文异常”也被干净的真实产品包复现推翻，本修复不清理 Cookie。

## 真实公开入口对照

测试只使用全新本地资料目录和独立分区，正常 TLS 校验始终开启，未扫码或输入任何凭据，未发送业务 API 请求。

| 对照 | 产品和浏览器条件 | 结果 |
| --- | --- | --- |
| 基线一 | 开发脚本 ASCII 产品名，真实默认 Electron 44 UA | canonical authorization `302` → login `200` |
| 基线二 | 去掉附加产品项的真实 Chrome 152 UA | canonical authorization `302` → login `200` |
| 基线三 | ASCII 产品名，从原站业务首页进入 | 首页 `200` → authorization `302` → login `200` |
| 实际产品复现 | 与安装包相同 `name=data-fusion-desktop`、`productName=数据融合助手`、`version=1.1.19`，未设置自定义 UA | authorization `200`、JSON `status=-1`；Cookie 初始为空 |
| 修复对照一 | 相同实际产品包，调用真实 `prepareEquipmentBrowserSession()` | UA 产品项变为 `DataFusion/1.1.19`，authorization `302` → login `200` |
| 修复对照二 | 相同修复产品包，从原站业务首页进入 | 首页 `200` → authorization `302` → login `200` |

所有对照保留实际 Chrome `152.0.7977.78` 和 Electron `44.3.0`。修复对照只规范化产品项，不伪造浏览器版本。

私有证据目录为 `private/equipment-login-1.1.19-20261201/`：

- `public-native-results.json`：三个普通基线场景。
- `public-exact-package-result.json`：中文产品名的实际包复现。
- `public-exact-compatible-results.json`：真实兼容函数的两个修复对照。
- `ua-verification.json`：基线错误与修复结果的汇总断言。
- `authorize-cache-summary.json`、`cache-authorization-headers.json`：现机失败入口与缓存控制摘要。

## 实现与验证

`src/main/equipment-browser-session.ts` 复用 `businessRequestUserAgent()`，只为 `persist:guangdong-special-equipment` 调用 `setUserAgent()`。运行时在插件初始化、会话恢复和原系统标签页打开前完成准备；因此页面请求和该分区的接口请求采用一致的兼容产品项。

本次不读取或清空 Cookie，不改其他系统分区、代理、证书校验、会话 token、授权、业务库或源站权限。对应单元测试覆盖现代 Windows、Win7 旧内核、Linux ARM64 和重复初始化；通过 spy 明确验证没有清理存储、操作 Cookie、更改代理或证书。

新增与相关 4 个文件、19 项单元回归通过。主线程接线后，8 个相关文件、71 项集成回归通过。真实 HTTPS 对照已确认能正常进入登录页，未将匿名页面结果表述为真实账号扫码登录成功；完整扫码及业务首页需要修复包继续验收。

## 1.1.21 统一移除所有应用浏览器标识

用户随后要求全部内置浏览器请求都不再带“数据融合助手”、英文应用名或 Electron 附加产品项。最终实现从单个特种设备分区策略改为全局标准浏览器策略：`installBrowserUserAgentPolicy()` 在主进程业务初始化之前规范化 `app.userAgentFallback`，并监听后续 `session-created`；`prepareBusinessBrowserSessions()` 同时准备固定启动壳已创建的默认分区，以及所有现有业务系统和公示平台分区。

`businessRequestUserAgent()` 保留标准浏览器产品项及实际操作系统、架构、Chrome 版本，去除中文和英文应用产品项、Electron 项及非 HTTP 字符。旧的特种设备专用准备函数已被该全局策略取代。策略只修改 UA，不读取或清理 Cookie、业务数据、会话存储，不调整代理、TLS 或授权。

新增全局策略 7 项单元测试通过：现代 Windows、Win7 旧内核和 Linux ARM64 的平台/Chrome 版本保留；默认 fallback；全部后续会话；已存在默认、业务和公示分区；去重与重复初始化。测试同时确认 Cookie、存储、代理、证书 API 均未调用。整合后的全量桌面回归共 163 个文件、1506 项通过。

另以与最终 `1.1.21` 包相同的中文产品元数据，在独立资料目录中直接加载真实新全局策略，再次匿名访问公开 HTTPS 入口。两场均正常：

- canonical authorization：`302` → login `200`。
- 官方业务首页：`200` → authorization `302` → login `200`。

两场实际 UA 均为 `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.78 Safari/537.36`，不含中文产品名、任何 DataFusion 项或 Electron 项。未扫码、未输入凭据、未发出业务 API 请求，未修改正在运行应用的 Cookie。新证据单独保存在同一私有目录的 `public-global-standard-results.json` 和 `global-ua-verification.json`，此前的全部对照证据保留。完整真实账号登录仍由修复包中的扫码验收确认。

## 本机 1.1.21 安装验收

Windows 兼容通用测试安装包已构建，源码提交为 `7eedad057ca823eea00618eb60479b9b51b1817c`。文件为 `release/1.1.21/final/windows/数据融合助手-兼容通用安装包-1.1.21-x64.exe`，大小 192,836,486 字节，SHA-256 为 `e65ae8a44d1999a09fcd0e39e97f0a8948498fb95383596ce893c8733320cbc2`。包内现代及 Win7 两内核、业务包版本与源码、ASAR 完整性、官方图形组件、数据库辅助组件、Fuses、私有资料排除及 `/CHECKOS` 检查通过；这些构建检查与实际安装记录分别保留。

2026-12-01 在本电脑正常退出旧版后，完成用户资料和旧安装目录的冷备份，再运行已校验的正式安装器静默安装，退出码为 0。启动前核对 12 张业务表内容摘要完全一致，共保留 5809 条本地记录；授权、凭据、会话、设备身份和 Local State 文件哈希均与冷备份一致。启动后业务表仍完全一致，凭据、设备身份及 Local State 未变；授权与会话文件在启动校验和保存后发生更新，授权激活时间未变。私有备份及核对记录位于 `private/deploy/local-ua-1.1.21-20261201/`。

重新打开本机原安装路径，文件版本和启动日志均为 `1.1.21`，主文档加载 `1.1.21-71b0d24fd28e4bad` 业务目录；已有原系统标签页恢复。通过助手的“登录系统”入口进入特种设备，真实原有分区已正常显示官方扫码登录页和二维码，未再返回 `status=-1` JSON 错误。未清理 Cookie，未扫码或提交凭据，尚未验证实际账号扫码后的业务首页。页面已保留供用户手动扫码测试。

本次只更新本机测试应用，未上传 OSS、未发布自动更新、未部署后台。中间的 `1.1.20` 产物已被最终全局策略的 `1.1.21` 取代，不交付或安装。
