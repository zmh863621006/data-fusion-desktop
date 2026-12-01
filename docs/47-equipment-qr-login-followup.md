# 特种设备扫码后授权错误复查

2026-12-01 用户反馈安装本地测试版后扫码仍报错。本次只检查已有错误页面、缓存资源与公开登录入口，没有重新扫码、提交凭据、清理 Cookie、重启应用或调用业务查询接口。

## 现场证据

- 当前实际运行的是业务版本 `1.1.18`，已从主窗口加载的业务路径与启动日志交叉确认。因此，本次错误不能解释为仍运行旧 `1.1.17`。
- 页面停在 `https://xtbg.gdzwfw.gov.cn/zwrz/rz/sso//oauth/authorize`，包含扫码后的一次性 `store_code`，响应正文为 `status=-1`、服务器内部错误。原始 URL 仅保存在私有诊断目录，不进入 Git。
- `1.1.18` 的错误识别只匹配 `sso/oauth` 单斜杠地址，未覆盖这次实际的 `sso//oauth` 地址，因此未显示预期的固定错误说明。此处属于已证实的客户端识别遗漏。
- 原站业务前端的 `app.69a69feb.js` 明确以 `/zwrz/rz/sso/oauth/authorize?client_id=zwrz_gdtzsb&response_type=code&scope=all&redirect_uri=...` 发起登录。助手此前直接打开最终 `/zwrz/login` 页面。
- 使用无 Cookie 的独立 HTTP 客户端低频检查公开入口：官方 authorization 入口先返回 `302` 并设置 `USERCENTER_SESSION`，再跳到带 `appid`、`agentid` 等参数的 login 页面；直接 login 返回 `200`，设置的是 `zwsid`。这说明两种入口初始化的统一认证上下文不同。

单双斜杠 authorize 地址在无票据时均能返回登录重定向，不能仅凭路径多一个斜杠断定服务器内部错误的唯一原因。本次也未读取或解密当前浏览器的 Cookie 值，不能声称现场 `USERCENTER_SESSION` 一定缺失。可证实的差异是助手跳过了官方 authorization 初始化步骤。

## 修复

1. 特种设备入口改为原站业务前端采用的 authorization 入口，保持相同业务 client ID、scope、回调地址；由源站重定向提供实际登录参数。
2. 固定错误识别兼容已观察的 `sso//oauth/authorize`。识别不改写 URL，不重放旧 `store_code`；点击刷新仍从干净入口重新发起。
3. 不更改全局 TLS、授权范围、业务接口、登录 Cookie 或原有回流数据。

## 验证与边界

5 个相关测试文件、44 项回归通过，覆盖特种设备会话、入口元数据、错误识别、现代与旧版标签页及新窗口 POST 转发。

私有证据保存在 `private/equipment-login-followup-20261201/`。本次没有安装、发布或修改正在运行的应用，尚未用修复入口完成真实扫码登录；最终结果需要新构建版本中的真实扫码验收。

本地 Windows `1.1.19` 兼容通用测试包已包含本修复，产物及验证见 `docs/46-one-window-rental-intake.md`。尚未安装或发布自动更新，扫码需从新入口重新发起，不能重放旧失败页中的一次性票据。

## 1.1.19 再次复查发现的实际原因

用户随后安装并运行 `1.1.19`，即使打开新的官方 authorization 入口，也立即返回相同 JSON 错误。最新缓存记录确认：失败的 canonical URL 已经不包含 `store_code`；响应要求 `must-revalidate` 并带 `Pragma: no-cache`，因此不能继续解释为旧扫码票据被恢复或失败页面单纯命中缓存。

本次进一步使用实际 Electron `44.3.0`、全新资料目录、独立 Cookie 分区和真实公开 HTTPS 登录入口进行对照，未扫码、未发送账号或密码，拦截所有业务 API 请求：

| 对照条件 | 结果 |
| --- | --- |
| 普通测试脚本的 ASCII 产品名，默认 Electron UA | authorization `302`，login `200`，正常登录页 |
| 同一浏览器移除产品名和 Electron 标识的 Chrome UA | 同样正常，说明无需伪造旧浏览器版本 |
| 与安装包相同的 `name`、中文 `productName`、`version=1.1.19`，干净默认分区 | 无任何旧 Cookie 也立即复现 authorization `200`、`status=-1`，没有进入登录页 |
| 同一真实安装元数据，仅通过现有兼容函数把 UA 产品项 `数据融合助手/1.1.19` 改为 `DataFusion/1.1.19` | authorization `302`，login `200`，正常登录页 |
| 同一兼容 UA 从官方业务首页开始 | 首页 `200` → authorization `302` → login `200`，正常登录页 |

由此确认，本轮可重复的故障来自统一认证网关对 **User-Agent 中中文产品名称** 的处理。此前普通开发脚本没有复现，是因为开发脚本默认使用 ASCII 产品名；仅验证内核版本没有覆盖真实安装包的产品元数据。本次证据不支持清空现场 Cookie 或认定其失效，也不需要取消证书校验、更改代理或改变 Chromium/Electron 的实际版本。

新增 `prepareEquipmentBrowserSession()`，复用现有 `businessRequestUserAgent()`，在特种设备分区加载页面或恢复会话前规范化 UA 产品项。操作只调用该分区的 `setUserAgent`，不读取或清理 Cookie、存储、其他系统分区，不修改业务数据库或授权。运行时接线应在 `plugins.initialize()`、会话恢复和任何原系统标签页打开之前完成。

新增与相关 4 个测试文件、19 项单元回归通过，覆盖 Windows 现代内核、Win7 旧内核和 Linux ARM64 的真实版本保留，以及不清理 Cookie/存储/代理/证书设置。真实 HTTPS 对照证据位于私有目录 `private/equipment-login-1.1.19-20261201/ua-verification.json`。当前已验证的是授权入口正常显示登录页；最终扫码登录业务首页仍需修复包中的真实账号验收，不能把匿名登录页测试表述为完整登录成功。

完整产品元数据对照、修复接线与最终证据索引见 `docs/48-equipment-unicode-user-agent.md`。
