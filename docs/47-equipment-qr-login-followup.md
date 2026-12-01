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
