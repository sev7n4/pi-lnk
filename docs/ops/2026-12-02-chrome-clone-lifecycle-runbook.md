# Chrome code_sign_clone 生命周期治理（2026-12-02）

## 现象

本机 2026-11 起反复出现 `/private/var/folders/<u>/<g>/X/com.google.Chrome.code_sign_clone`
暴涨至 10~35G，`df -h /System/Volumes/Data` 可用空间跌至 62Mi（100%），
重启 Chrome 后目录整体消失、df 回升约 10GiB。

## 根因（四层叠加）

1. **业务触发**：生产 CDP 取证脚本反复启动 headless 真 Chrome（pc + mobile 双实例）。
2. **启动方式**：每次新建 `user-data-dir`，且 `detached: true` + `child.unref()` 让实例成为无主孤儿。
3. **退出失效（主因）**：`closeChrome()` 用 `PUT /json/close-browser` —— 该 HTTP 端点在 CDP 中**不存在**
   （标准只有 `/json/close/{targetId}` 关闭单个 target，以及 WebSocket `Browser.close` 关闭整个浏览器）。
   因此脚本从未真正关闭过 Chrome。
4. **系统机制**：Chromium `code_sign_clone_manager`（feature `MacAppCodeSignClone`）每实例启动即 clone
   App Bundle；清理 helper 仅在优雅退出时运行；`X` 目录只在开机时清理、不周期性回收。

注：`du` 看到的 10~35G 是 APFS clonefile 共享块重复计数，**真实释放量以 `df -k` Available 差值为准**。

## 修复（单一出处）

所有 Chrome 启动/关闭逻辑收敛到 `scripts/lib/chrome-lifecycle.mjs`：

- `resolveChromeBinary` —— 优先 Chrome for Testing；显式指定真 Chrome 需
  `LNKPI_ALLOW_REGULAR_CHROME=1`，否则 fail-closed。
- `buildChromeArgs` —— 始终带 `--disable-features=MacAppCodeSignClone`，从源头关掉 clone 机制。
- `waitForCdp` —— 冷启动等待窗口 60s（本机实测 headless Chrome 可 >15s）。
- `closeChromeGracefully` —— 通过 `/json/version` 的 `webSocketDebuggerUrl` 发 `Browser.close`，
  **等待进程自然退出后才返回**；绝不追加 SIGTERM/SIGKILL（社区实测会制造 clone 泄漏）。
  仅超时后逐级升级 SIGTERM → SIGKILL，并打印 `non-graceful exit` 告警。

`prod-cdp-mcp-e2e.mjs` 与 `pc-visual-regression.mjs` 已改为复用该模块，不再硬编码 Chrome 路径。

## 不可回退的纪律（CI 守卫）

`pnpm test:chrome-lifecycle`（ci.yml verify job）静态断言顶层 `scripts/*.mjs`：

- 不得出现 `/json/close-browser`
- 不得硬编码 `/Applications/Google Chrome.app`
- 不得使用 `child.unref()`

并单测覆盖：安全二进制解析、feature flag、优雅退出不补发信号、超时升级、冷启动等待。

## 运维建议

1. **安装 Chrome for Testing**（本机当前未安装）：有它则彻底不产生 clone；
   没有时脚本会告警并回退真 Chrome（仍靠 feature flag 抑制 clone）。
2. 只读审计：`node scripts/lib/chrome-clone-audit.mjs` —— 打印 clone 数、估算体积、df 可用空间。
   该脚本**绝不删除**任何目录；删除需人工确认后单独执行。
3. 若发现 clone 数 > 0 且持续增长，先查是否有脚本绕过共享模块启动 Chrome（CI 守卫应已拦住），
   再按 `df -k` 计量清理效果，不要用 `du` 判断。
4. 生产 CDP 取证脚本必须走 `try/finally`，启动失败路径也要 `child.kill()` 回收。

## 实证记录

- 2026-12-02 17:12 重启 Chrome：可用 62Mi → 11Gi，clone 目录整体消失。
- 2026-12-02 17:44 共享模块真实烟测（本机真 Chrome + feature flag）：
  `CDP_UP=true`、`CLONES_DURING=0`、`NEW_CLONES=0`、`CLOSE_RESULT=browser.close`、`CHILD_EXITED=true`。
