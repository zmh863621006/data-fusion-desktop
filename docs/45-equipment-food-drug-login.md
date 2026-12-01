# 特种设备与食药监登录排查

2026-12-01 用户反馈：特种设备在省统一认证 `/zwrz/rz/sso/oauth/authorize` 返回 `status=-1`、服务器内部错误；食药监业务首页出现 CAS `TicketValidationException`，签发的 service 为 `main.jsp`，校验地址多了 URL 会话参数。同一电脑普通浏览器均可正常登录。

## 已核实的差异与修复

1. **食药监入口顺序**。原抓包先请求业务首页再跳转 CAS。助手此前直接打开 `/sso/login?service=...`，跳过业务会话初始化。本次低频匿名请求确认，先访问业务首页会设置 `JSESSIONDSXK`，再 302 到登录页。改为从固定业务首页进入，由源站完成跳转；不修改源站 ticket、service、Cookie 值或证书校验。
2. **新窗口表单被降为 GET**。原标签页复用只执行 `loadURL(url)`，丢弃 Electron `HandlerDetails.postBody`。现在保留原始 POST 数据、表单 Content-Type、multipart boundary 和浏览器 referrer；仍仅允许已声明的源站地址，保留沙箱和隔离分区。
3. **授权阶段探测**。过去仅按配置入口的单一路径识别登录页，特种设备后续授权地址和回调未覆盖。两套系统现在分别识别 SSO/回调路径，主文档跳转、错误检查和会话恢复完成前暂停业务验证请求。iframe 加载不创建新的主文档检查代次，避免二维码子框架让检查永久暂停。
4. **认证失败被当作普通页面**。为两张截图的错误增加固定、无凭据的提示。错误页不会启动业务探测或覆盖正常页面存储；业务接口收到 CAS 错误文档时不重复请求。点击刷新回到配置入口重新发起登录，不重放旧 callback ticket。
5. **状态与诊断**。新主文档使旧检测结果失效。日志只包含系统 ID、目标 origin、阶段、HTTP 状态及新窗口 GET/POST 方法，不记录查询参数、票据、Cookie、POST 字段或原始错误正文；显示地址同时隐藏路径中的会话参数。

特种设备旧 HAR 是业务查询记录，未包含这次失败的完整授权请求。因此，不能将原站的通用 `status=-1` 直接认定为已证实的 POST 丢失故障；本次修复的是明确存在且可复现的客户端缺陷，并补充后续定位所需的诊断。源站真实账号、CA/扫码后的完整登录仍需修复版现场验收。

## 验证

- 10 个相关测试文件、102 项回归通过，覆盖原系统标签页、Electron22 兼容 API、SSO 表单转发、授权页识别、已观察错误、插件会话验证及会话恢复；随后补充 Chromium JSON 美观输出文本的定向测试通过。
- `scripts/test-source-login-native.mjs` 在实际 Electron44.3.0 和 Electron22.3.27 各执行三个隔离场景：复现未初始化业务 Cookie 的模拟 CAS service mismatch；从业务首页开始后 Cookie 与 CAS 校验成功；`target=_blank` 表单实际 POST 的字段、编码、Cookie、Referer 和 Content-Type 完整到达本地服务。
- 原生测试只连接本机模拟服务，独立临时用户目录，不读取真实用户资料、不提交真实账号、不调用业务或企业接口。Electron22 在当前 Windows 主机运行，不等于重新进行 Win7 操作系统实机验收。
- 类型检查、现代和 Win7 编译通过。匿名源站探测仅访问公开入口及静态登录资源；未关闭 TLS 校验、清空用户 Cookie 或重启正在使用的应用。

匿名诊断记录保存在忽略的 `private/login-diagnostics-20261201/`；原生测试记录在忽略的 `.tmp/source-login-native-*/`。本轮不包含生产发布。
