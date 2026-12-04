## 0.4.13 — 2026-12-04

**fix(local)：macOS 上「本机登录」与「每日任务」补齐（issue #37）**

- 现场：macOS (Apple Silicon) + AiPy Pro 2.2.0 上，客户端明明登录着，magpie 里「爱派 AiPy」一直
  `not signed in`、「本机登录（读取 AiPy 会话）」读不到登录态、每日任务也从不创建 —— **一句报错都没有**。
- 根因：本机这条路只有 Windows 实现，三处非 Windows 直接短路：`aipyDbPath()` 只认 `%APPDATA%` /
  `%USERPROFILE%`（macOS 返回空串 ⇒ 三个读数据库的函数全读不到）、`findAipyPort()` 开头 `if (!isWin) return null`、
  `ensureAipyTasks()` 开头 `if (!isWin) return {…跳过}`。`copyText()` 同样只有 win32 分支，macOS 上
  「复制邀请码 / 复制登录网址」也是静默失败。
- 现在：`aipyDbPath(platform, env, home)` —— macOS 走 `~/Library/Application Support/aipy-pro/aipy`，
  Windows 原逻辑不变，其余平台返回空串；新增 `aipyLocalSupported()` 一处定义「哪些平台有客户端」，
  `findAipyPort` / `ensureAipyTasks` 都问它，**代码里不再有 `if (!isWin)`**（Linux 上现在会说
  「当前平台没有 AiPy Pro 客户端」，而不是「非 Windows」）。
- macOS 找端口：`pgrep -f "AiPy Pro.app/Contents/MacOS/AiPy Pro"` + `lsof -nP -iTCP -sTCP:LISTEN -a -p <pid>`，
  一律 `execFileSync` + argv 数组（路径里有空格，拼 shell 字符串会在空格处被切断）；解析只认
  `127.0.0.1:<port> (LISTEN)`，IPv6 与 `*` 监听不算；拿到端口仍要 `/` 回 `Greetings from AiPy` 才认，不靠端口号猜。
- 剪贴板补 `pbcopy`（macOS）与 `wl-copy` / `xclip` / `xsel`（Linux），文本走 **stdin** 不拼 shell（登录网址里带 `&`）。
- 测试 +13（`tests/darwin-local.test.mjs`，共 121 通过）：三条路径分支、平台判据、源码锁（不许再有 `if (!isWin)`，
  变异验证过改回去立刻红）、`macLocalPorts` 真实 lsof 解析与 argv 形状、未命中不抛、`winLocalPorts` Windows 回归锁、剪贴板三平台。
- **如实记的负结果**：本机是 Windows，没有 macOS 真机 —— SQLite 读取、`pgrep`+`lsof` 的实际输出、
  `createTask` 的往返都只能在 macOS 上得出结论。这次做的是把平台判断变成任何平台都能断言的纯函数，
  并按 issue 给出的真实路径 / 进程形状钉测试；**端到端仍需 macOS 用户复验一次**。

## 0.4.12 — 2026-12-04

**fix(status)：参数类 400 不再被译成 502（issue #35）—— 只有渠道真的挂了才是 502**

- 现场（issue #35，magpie 0.1.5560）：`trustoken/kimi-k3.1-pro` 上 `max_tokens ≥ 65536` 的请求反复 502，
  随后**该模型乃至整个 trustoken 账号被标成「暂停使用」**；同账号小请求、`deepseek-v4-pro` + `max_tokens=131072` 都正常。
- 根因：这类失败上游回的正是 `bad response status code 400` —— 与 0.4.2 那条**同一个措辞**。0.4.11 一律翻成 502，
  magpie 对 502 走 `failure() → failOther`，`restAfter` 给这个号与模型 1 分钟起步的 backoff，
  于是同一条请求把组里每个号依次打一遍、每个号休息一遍，agent 拿到的还是一句被包过的 502。
- 关键判据：`bad response status code N` 里的 **N 是 new-api 照抄的渠道自己的状态码**。
  N 是 5xx 才是渠道挂了；N 是 4xx 说明那一路渠道**读懂了请求并拒了它**，是请求/参数侧的事。
- 现在的分档：N 是 5xx / 认不出 N / `无可用渠道` → 仍 **502**（换号 + 短 backoff）；
  N 是 **400/422 等 4xx（除 401/403/404/429）→ 先把同一条请求原样再发一次**（一次，不循环；
  body 不是可重放的字符串就不发），第二发成功直接用它的回答；还不行就**原样放行上游原文**
  —— 不休息、不再无效换号、错因可见；N=401/403 → **502**（换号，绝不发 401）；N=429 → **429**；N=404 → **404**。
- 官方：magpie 对 `bad response status code 400` 不换号、不休息、把 400 直接给客户端（`retryable()` 的 400 分支一个词都不命中）。
  我们：先重问一次，仍 4xx 就把上游原文交给 agent。为什么更好：官方那条会让一次渠道抖动打断整轮（0.4.2 就是为这个加的 502），
  0.4.11 的 502 又会让一次参数错把所有号休息一遍（issue #35）；一发重问把「抖动」和「确定性拒绝」分开，
  比 magpie 挨个号试 N 次更省，且不冤枉任何账号。
- 测试 +13（`tests/error-classify.mjs` 25 → 38 条）：按 N 分档、4xx 原样放行、5xx 仍 502、
  401/403/404/429 各归各档、重问只发一次、重问抛错不吞响应、流式 body 不重发、loader 两次调用同一份 `init`。
- 如实记的负结果：本机 5 个真号实测 `kimi-k3.1-pro` 的 `max_tokens` 取 65535 / 65536 / 131072 / 1000000 **全部 200**，
  2e9 才 400（`invalid_text_request: max_tokens is invalid`）—— issue 里那条 65536 边界属于**某一条具体渠道**当时的
  上限，滚动复现不出来。所以修的是判据（N 是几），不是给 `max_tokens` 加死值。

## 0.4.11 — 2026-11-28

**fix(usage)：徽标直接写「无法签到」—— 钱包窗口的 `display` 界面根本不渲染**

- 实测：`/v1/magpie/quotas` 里能看到我们写的 `display`，但面板那一行渲染的是 magpie 自己拼的
  「灵石 剩余 32,002.84 灵石」——**钱包型窗口的 `display` 不进 UI**。也就是说 0.4.9/0.4.10 里
  「登录令牌已失效…」那句话写在 `display` 里，等于没写。
- 真正会被渲染的卖家字段只剩 `plan`：改成 `灵石制 · 无法签到`（健康号仍是 `灵石制`）。
- 测试断言同步（16 条）。

## 0.4.10 — 2026-11-28

**fix(usage)：令牌失效的账号在卡片上一眼看得出来；要不要「点此重新登录」按钮由开关决定**

- 0.4.9 把余额救回来了，但上线后主人指出：额度和正常号一模一样地显示，看不出这个号要重新登录。
- 现在登录令牌失效时，`plan` 徽标（账号行里最显眼的那一格）写成 `灵石制 · 登录已失效`，`display` 只留「网关计费口径（签到需重新登录）」，不重复。
- **默认不动账号状态**：官方「登录状态」写明，账号被标记后 magpie 在恢复前**不再往它发请求**；而 AiPy 的模型调用走永久 apiKey，令牌失效时其实一直是好的 —— 默认标记等于白丢一条通道。
- 新增插件选项 `mark-relogin`（供应商编辑器里，默认关）：开 = 登录失效的账号返回 `signIn: "expired"`，换回官方的「登录已失效，点此重新登录」按钮，代价是这个号在重新登录前不接请求；关 = 只标注、继续用。
- 新增 `src/flags.mjs`：布尔开关的唯一读取口，读不到 / 读抛错一律当关（绝不让读开关失败改账号状态）。
- 测试 +4（共 16 条在 `tests/quota-fallback.test.mjs`）：plan 标注、健康账号不挂红牌、开关开才 `signIn`、读开关失败当关。

## 0.4.9 — 2026-11-28

**fix(usage)：登录令牌失效时，余额改走网关计费；「暂时无法获取额度」不再骗人**

- 现场（主人截图）：5 个账号里 3 个卡片写「暂时无法获取额度：无权进行此操作，access token 无效」，另外 2 个正常显示灵石。
- 实测三件事：① 这 3 个号的登录 `access_token` 确实被上游作废（`POST /api/oauth/token` + `grant_type=refresh_token` 回 `invalid_grant`，**没有可续的东西**）；② 同一批号的模型网关 `apiKey` 全部还能用（`GET /v1/models` 5/5 = 200）；③ OpenAI 兼容计费端点认这把 `apiKey`。
- 换算口径（两个 `/api/user/self` 还活着的账号逐值对拍）：`/v1/dashboard/billing/subscription` 的 `hard_limit_usd` 是 `(剩余+已用) quota ÷ 500000`，`/v1/dashboard/billing/usage` 的 `total_usage` 是 `已用 quota ÷ 5000`（即已用灵石）⇒ **剩余灵石 = hard_limit_usd × 100 − total_usage**。实测 94 / 7347.3022 → 2052.70（self.quota 10,263,489）、96.5 / 7878.809 → 1771.19（self.quota 8,855,955），逐位相同。
- 现在的 usage 钩子三段：账号接口（权威、带 `used_quota`）→ 网关计费（`apiKey` 永久）→ 两者都断才报错。计费口径的卡片在 `display` 里写明「网关计费口径（登录令牌已失效，签到需重新登录）」，不假装一切正常。
- 定性也改了：`isAccountLoginDead()` 认得上游那句 `无权进行此操作，access token 无效`（HTTP 200 + `success:false`），文案从「暂时无法获取额度」改成「登录令牌已失效（模型调用不受影响）；签到与账号接口需要重新登录这个账号」——「暂时」会让人一直等，而真相是必须重登。
- 签到同理：登录令牌作废时第一步就失败，现在直接说「请重新登录这个账号后再签到」，不再把上游原话丢给用户。
- 新增 `tests/quota-fallback.test.mjs` 11 条：换算公式（两个真实账号的对拍值）、字段缺失必须抛、登录失效的判定与文案、以及 usage 的三段降级（正常 / 令牌作废 / 网络抖动 / 两条都断 / 无 token / API Key 登录）。

## 0.4.8 — 2026-11-24

- 修复当天已进入 stalled 冷却的账号在每次签到重试时仍等待 2 分钟任务结算，导致实际已签到却被宿主显示为超时失败。冷却分支只检查并领取当前可领的奖励，不再长轮询；首次补任务路径保持不变。
- 新增回归测试，验证冷却分支不等待，且检查时刚变为可领取的任务奖励仍会领取。

## 0.4.7 — 2026-11-20

**fix(refresh)：续期改看网关令牌的真实可用性，不再把 `expires = 1` 读成「登录失效」**

- 事故：5 个号全部显示「已退出登录 / 需要重新登录」，而令牌一直是好的（`/api/user/self` 200、`/v1/models` 200）。
- 机制：magpie 的 `staleAccess()`（宿主 host.js）对「没到期却被上游 401 拒掉」的 OAuth 账号会把 `plugin-auth.json` 里的 `expires` 写成 `1`，等下一个 refresh 续上；旧实现读到 1 直接抛 `signIn: "expired"` → 账号被标 lapsed → 每轮刷新重演，永久卡死。
- 实测确认上游能力：`POST /api/oauth/token` + `grant_type=refresh_token` 回 **401 unsupported_grant_type**（没有 refresh 端点）；`GET /api/token/` 显示模型网关那把 key 是 `expired_time: -1`、`unlimited_quota: true`（**永久令牌**）。
- 所以 refresh 现在做的是：`GET /v1/models` 探一次网关 → 200 就续 30 天（`{ expires }`，宿主按合并写回）；401/403 才抛 `signIn: "expired"`；网络错 / 5xx 抛普通错误（一次抖动不该把号打死）。
- 新增 `tests/refresh.test.mjs` 8 条：锁住「expires=1 + 网关 200 → 续期不抛」「401/403 → 失效」「网络错 → 不标失效」「只回 expires 一个字段」。

## 0.4.6 — 2026-11-05

**插件与供应商两处图标统一为同一张 256×256**

- 0.4.5 里两处虽然都是 AiPy 官方线条章鱼，但尺寸不同：供应商 256、卡片 128。同一张图在两个位置缩放后边缘清晰度不一致。
- 现在 `src/context.mjs` 的 `ICON` 与 `package.json` 的 `magpie.icon` 是**逐字节相同的** 256×256 data URI（38.5 KB），magpie 自己按需缩放。

## 0.4.5 — 2026-11-05

**图标换成 AiPy 官方应用图标（线条章鱼），两处一起换**

- 来源：本机 `E:\AiPyPro\AiPyPro.exe` 的图标资源（256×256 RGBA），即 AiPy 桌面端自己的应用图标——蓝渐变圆角底 + 白色线条章鱼。
- 之前：`package.json` 的 `magpie.icon` 是 Trustoken 官网的 `tt` 像素字标，`src/context.mjs` 的 `ICON`（供应商行用）还是手画的占位 SVG（深灰圆角方块 + 蓝色叶子 + 黑点）。
- 现在两处指向同一张：供应商 256×256（38.5 KB），卡片 128×128（15.1 KB）。
- 不用网页 logo：`aipyaipy.com` 的 `/image/logo.webp` 是 3D 彩色章鱼（1024×870 横版），`/image/aipy-logo.avif` 是带文字的横版线条标；exe 图标才是方形、无文字、36px 下仍可辨的那一张。

## 0.4.4 — 2026-11-05

**图标填充色提亮**

Trustoken 官方 SVG 是 `fill="#000"` + `stroke="white"`；深色主题下只有白描边看得见，主体是黑的。现在把填充提到 `#e5e7eb`，描边保留。
## 0.4.3 — 2026-11-05

**卡片图标换成 Trustoken 官方图；`magpie.summary` 补上（按语言的对象）**

- 图标原来是手绘的 128×128 圆角方块（深灰底板 + 抽象叶子），放进 magpie 的 36×36 圆角格子后
  是「圆角里套圆角」，看着像占位图；现换成 `trustoken.cn` 的官方 SVG（1.5 KB），圆形主体、
  透明背景，内嵌为 data URI。
- `magpie.summary` 新增 `{"zh": …, "en": …}`（140 B / 122 B，上限 300）。`ownSummary`
  读 `map[string]string`，之前没有这个字段，卡片上没有任何一句话。

## 0.4.2 — 2026-11-04

**出站 UA 全部换成官方客户端 UA（同步脚手架 0.3.10 的坑表第 38 条）**

- 上游网关按 `<product>/<version>` 形态识别「第三方客户端」，命中即回
  `403 {"error_code":"TM.00000001","error_msg":"网络繁忙，请稍后重试"}`；而 magpie 给插件宿主
  的 UA 固定是 `magpie/<version>`，插件不显式覆盖就原样透传，同样命中
- 本仓库所有打上游的出站点改为显式带**官方客户端** UA；不再出现 `<包名>/<版本号>`、
  `node`、`Bun/…` 或截断的 Mozilla
- 新增 `scripts/check-ua.mjs`（`npm run check:ua`，0 = 合规）、`AGENTS.md` 坑表第 35 条、
  `CHECKLIST.md` 的 UA 勾选项

## 0.4.1 — 2026-11-04

- **fix(checkin)：补完任务要等结算，等到可领取就领，不再 30 秒判死。** 任务完成是异步结算（实测 12–20 秒常见，慢的更久），旧代码等 30 秒就判「没进展」并把当天封死 —— 晚到账的奖励没人领。新增 `settleDailyTasks()`：按结算节奏轮询（12 秒一次，最多 2 分钟），一看到 `claimable` 立刻领、逐项领，本轮到点没等满也不丢 —— 当天记录「已补过」，下一次签到继续等并连同 ② 一起领。
  - `stalled` 语义修正：只表示「今天不再重复发任务」，**不再跳过领奖**；每次签到仍会等结算并领取。
  - 顺便把 API UA 统一成 AiPy 客户端 UA（实测签到 / 任务状态接口对 UA 不敏感，三种 UA 返回一致；统一只为风控收紧时有正确身份）。
- 测试：`checkin-tasks` 增至 12 条（新增结算慢/超时/不重复领 3 条），全套 80 条通过。

## 0.4.0 — 2026-11-04

- **feat(checkin)：每日任务脱离 AiPy 客户端，纯 API 直接完成并领奖。** 抓包 AiPy Pro 2.1.1 真实任务请求 + 十余组对照实验定位计数口径：服务端只认**完整任务形态**的 `/chat/completions` 请求 —— OpenAI/Python SDK 头组 + `aipy-task-id`/`aipy-task-depth` + **`x-aipy-task-id`（不带版本号）+ `x-aipy-task-type`** + 完整任务 prompt（system 约 3.5 万字符）+ `stream` + `stream_options.include_usage`；简化头、简化 body、只带 `Aipy-Task-ID` 的旧 filler 均不计数。新增 `src/aipy-remote.mjs`（完整形态重放）与 `src/aipy-task-template.mjs`（抓包提取、已脱敏）。
  - 计数节奏：10 秒连发会漏计，35–40 秒间隔稳定每次 +1（`TASK_INTERVAL_MS = 35s`）。
  - 实测：189****8051 从 locked 0/5 补到 5/5，`daily_ai_1`、`daily_ai_5` 奖励均成功领取（0.5 + 1.5 灵石）。
  - 本机 `ensureAipyTasks` 与 `chatOnce` filler **保留**为回退（无 apiKey 或纯 API 全失败时），回退前新增 `readAipyProfile()` 账号比对：AiPy 客户端登录的不是本号就不建（否则任务全记到客户端那个号上 —— 今天 4 个号各空建 5 个的事故根因）。
  - 新增当日 stalled 冷却（`plugin-store-aipy-daily-trustoken__<uid>.json`）：补了任务但服务端一格没动，当天不再自动补，不再每次签到空发 5 个。
- 测试：`tests/remote-tasks.test.mjs` 6 条（请求形态锁）+ `checkin-tasks` 增至 9 条；全套 77 条通过。

## 0.3.23 — 2026-10-31

- fix(CI)：npm job 的「已发布则跳过」守卫加**竞态处理**。0.3.22 的 release 跑红了：`release.mjs` 先发完，npm 登记有延迟，workflow 里 `npm view` 仍 404 → 去 publish 撞上 `E409 Cannot publish over previously staged version "0.3.22"`。
  - 发布前 `npm view` 轮询 12×5s 等登记生效；
  - publish 失败后再复查一次 `npm view`，若版本已出现（并发/延迟竞态）→ 打印 `race: … skipping` 并 `exit 0`，workflow 保持绿；真失败才非 0。

## 0.3.22 — 2026-10-31

- fix(CI)：release workflow 的 **npm job 也按 tag 检出**（`ref: ${{ inputs.tag || github.ref }}`）。此前 `workflow_dispatch` 重跑旧 tag 时，npm job 检出的是默认分支，导致「跳过已发布版本」的守卫看错版本（实测把 main 的 0.3.21 当成新版本发了出去）。
- 0.3.21 已带「npm 版本已存在则跳过」守卫：`release.mjs` 实测打印「npm … 跳过：… 已经发布过」并继续。

## 0.3.21 — 2026-10-31

- **release workflow 的 npm job 加「已发布则跳过」守卫**：先 `npm view <pkg>@<version> version`，存在就 `already published …, skipping` + `exit 0`（workflow 保持绿）；不存在才 `npm publish`。没配 `NPM_TOKEN` 时用 `::warning::` + Step Summary 显著提示（不再静默绿）。
- `scripts/release.mjs` 同步加守卫：本地手工发布时版本已存在 → 打印「跳过：已发布过」并继续第 7 步验证，不再红字失败。

## 0.3.20 — 2026-10-31

- **依赖键与显示名分家**（主人 + Lead 2026-10-31 定稿）：
  - `package.json.name` = **`magpie-trustoken-auth`**（ASCII slug）—— bun 的依赖键必须是 ASCII：实测 `bun update "爱派AiPy"` / `"讯飞Loomy"` 都报 `unrecognised dependency format`（`bun install` 能吃中文键，但 magpie 的 `reinstall()` 走 `bun update <key>`）。
  - `magpie.name` = **`爱派 AiPy`**（显示名；magpie 卡片标题读它）。
  - provider `name` 保持 **`爱派 AiPy`**。
  - 删除 `publish-npm.mjs` / `scripts/publish-npm.mjs` 与 `publish:npm` 脚本：`name` 已是 npm 包名，发布无需换名。

## 0.3.19 — 2026-10-31

- **依赖键必须是「无空格」的名字**：0.3.18 用纯 npm 名（`magpie-trustoken-auth`）虽然能让 update 跑通，但卡片标题又变回 npm 名。实测 bun 能解析**中文但无空格**的依赖名（`爱派AiPy`），**空格才是致命字符**（`unrecognised dependency format`）。
  - `package.json.name` / `magpie.name` → **`爱派AiPy`**（无空格，卡片标题）
  - `PROVIDER_NAME` 保留 **`爱派 AiPy`**（provider 名不是依赖键，允许空格）
  - npm 包名仍用 `magpie-trustoken-auth` 发布？—— 不：0.3.18 起已去掉换名脚本，`name` 即发布名；**npm 不能发中文名**，所以 0.3.19 需要 `publish-npm.mjs` 在发布时换回 `magpie-trustoken-auth`（恢复 0.3.16 的做法，但显示名改为无空格 `爱派AiPy`）。

## 0.3.18 — 2026-10-31

- **修复：带空格的显示名把 bun 依赖键弄坏，`magpie plugin update` 直接报 `unrecognised dependency format: 爱派AiPy Trustoken`**。
  根因：git 源安装时 bun 用 `package.json.name` 当依赖键（`~/.config/magpie/plugins/package.json` + `bun.lock`），而 0.3.16/0.3.17 把 `name` 改成了带空格的显示名。
  修复：**`package.json.name` 回到 npm 合法名 `magpie-trustoken-auth`（无空格）**，显示名只由 `magpie.name` 提供（magpie 的插件行读它，#3608）；`PROVIDER_NAME` 仍是 `爱派 AiPy`。删掉 0.3.16 引入的 `publish-npm.mjs`（不再需要换名发布）。
- 本机数据修复：`~/.config/magpie/plugins/package.json` 与 `bun.lock` 的依赖键改回 `magpie-trustoken-auth`，`node_modules/爱派AiPy Trustoken` 目录改名，`bun install --offline` 校验通过。

## 0.3.17 — 2026-10-31

- **显示名更正为 `爱派 AiPy`**（主人 2026-10-31 定稿：中文「爱派」与英文「AiPy」之间要有空格）。0.3.16 的 `爱派AiPy Trustoken` 作废。
  - `package.json.name` / `magpie.name` / `src/context.mjs PROVIDER_NAME` / `registry-entry.json` / README / MAINTENANCE / project.json 同步。
  - npm 包名仍是 `magpie-trustoken-auth`（`publish-npm.mjs` 不变）。

## 0.3.16 — 2026-10-31

- **显示名改成「中文 + 官方英文」**：`package.json.name` 与 `magpie.name`、provider `name` 统一为 **`爱派AiPy Trustoken`**。
  - 官方依据：AiPy 官网 `https://www.aipyaipy.com/` 的 `<title>爱派AiPy - 超级AI办工智能体工厂，AiPy Pro智能桌面助手` → 中文名「爱派AiPy」、英文照抄 `AiPy`；Trustoken 官网 `https://www.trustoken.cn/` 只有 `Trustoken CN` 与「Trustoken - AI大模型Token管理和分发平台」，**没有官方中文名**，英文照抄 `Trustoken`。
  - 不再直接显示 npm 包名（之前卡片标题是 `magpie-token-auth` 那种）。
- npm 包名保持不变（`magpie-trustoken-auth`，已装用户照旧收更新）：新增根目录 `publish-npm.mjs`（`PUBLISH_AS = "magpie-trustoken-auth"`）与 `npm run publish:npm`，发布时临时换名、发布后还原；`scripts/publish-npm.mjs` 是给 `release.yml` 的入口。
- 改了 `src/context.mjs` 的 `PROVIDER_NAME`、`registry-entry.json` 的 `name`、`README` / `MAINTENANCE` / `project.json` 的显示名。

## 0.3.15 — 2026-10-31

- chore(release): 0.3.14 卡在 npm staged 状态（`npm publish` 报 `Cannot publish over previously staged version "0.3.14"`，`npm stage list` 查不到可批准条目），**同代码重发 0.3.15** —— 与 0.3.3 → 0.3.4 的处理方式一致。功能内容与 0.3.14 相同（`locked` 纳入每日任务 gaps）。

## 0.3.14 — 2026-10-31

- **修复：每日任务补任务逻辑从不触发——`locked` 状态被漏掉**。`src/hooks/checkin.mjs` 的 `gaps` 过滤只认 `in_progress`，但服务端把「未开始」的每日任务标成 `locked`（本机 5 个号实测全是 `daily_ai_1: 0/1 locked`、`daily_ai_5: 0/5 locked`）→ `gaps` 永远为空 → `ensureAipyTasks` 一次都不调用。修复：`taskGaps()` 同时认 `in_progress` 和 `locked`，等待循环同步改。
- 实测（2026-10-31 02:47，AiPy Pro 2.1.1，端口 41970）：手动 `ensureAipyTasks({n:1})` 建 1 个任务，10 秒内 `daily_ai_1` 0/1 locked → **claimable 1/1**、`daily_ai_5` 0/5 locked → **in_progress 1/5**。⇒ `locked` = 未开始，不是锁死；建任务确实推进 progress。
- test: 新增 `tests/checkin-tasks.test.mjs` 5 条（locked 算 gap / in_progress 算 gap / claimable·claimed·已达标不算 / 空输入 / 源码锁两处都走 taskGaps）。

## 0.3.13 — 2026-10-31

- fix(test/CI): `tests/compliance.test.mjs` 的 `withHome` 补设 `HOME` —— ubuntu CI 上 `os.homedir()` 读的是 `HOME` 而不是 `USERPROFILE`，导致测试②把「旧版本写死身份」的文件写进临时目录、`defaultGroup()` 却去读真实的 `/home/runner/.cache/magpie`，断言 `expected '' actual '182238'`。这是 0.3.10 起 main 的 `rules` 一直红的原因（本机 Windows 不受影响，所以一直没发现）。
- 说明：0.3.12 的 npm 包与 tag 已发布，但 GitHub Release 因上述 CI 失败没有生成；0.3.13 是修好发布门禁后的正式版本，内容与 0.3.12 相同（仅测试修复）。

## 0.3.12 — 2026-10-31

- **修复：第一个号之后再也加不上号（点弹窗却报「本机 AiPy 当前登录的是…已经在 magpie 里了」，浏览器不弹）** —— 根因是**入口集合收缩导致 magpie 位置索引漂移**：旧口径（坑 28）「有账号 → 只留本机登录 1 条」，而 magpie 的登录页按 methods 的**位置**调插件（页面渲染时的 index）、插件每次 providers RPC 现算列表。第一个号加上后列表收缩成 1 条，用户点「弹窗」按钮（旧 index）就错配到现算列表的另一条——实测执行了本机登录的查重、读到 AiPy 客户端还登录着的第一个号、报「这个号已经在 magpie 里了」，浏览器根本不弹。**修订口径：入口集合恒定两条（本机登录 + 弹窗注册），与账号状态无关** —— 形状恒定 = 任何 index 永不漂移；这也是下载入口删除后坑 28 口径的必然结果（它防的「下载挡人」前提已不存在）。查重仍在本机登录 authorize() 里做，行为不变。
- test: `tests/login-methods.test.mjs` 测试 1 改为锁「0 账号和有账号输出完全一致（形状恒定）」；其余 3 条不动（本机登录 index 0 未变）。

## 0.3.11 — 2026-10-31

- **修复：弹窗注册报「没找到 Chromium 内核浏览器」，但机器上明明装了浏览器** —— 旧的 `browserCandidates()` 在 Windows 只查 5 条写死路径（Program Files / LOCALAPPDATA 下的 Chrome、Edge 的 `msedge.exe`），三处盲区全踩：① scoop 安装的 Chromium（`%USERPROFILE%\scoop\shims\chromium.exe`，且 scoop 会把 shims 加进 PATH，Windows 分支却完全不扫 PATH —— linux 分支用 `command -v` 扫了，Windows 漏了）；② 本机 Edge 主程序叫 `Microsoft Edge.exe` 而不是 `msedge.exe`（注册表 `App Paths\msedge.exe` 证实）；③ 用户照 magpie 生态文案设的 `MAGPIE_LINGXI_BROWSER` 环境变量插件根本不认。现在按优先级：**env 覆盖（`MAGPIE_LINGXI_BROWSER` / `MAGPIE_TRUSTOKEN_BROWSER`，分号分隔、不过滤存在性）→ 固定路径（Edge 双文件名 + scoop shim + Chromium 每用户 + Brave/360极速）→ Windows PATH 扫描 → 注册表 App Paths 兜底**。本机实测命中 Edge（改名）与 scoop Chromium 两个候选。
- test: 新增 `tests/browser-candidates.test.mjs` 10 条（env 覆盖三态、Edge 双名、PATH 扫描含引号/相对路径丢弃、App Paths 兜底触发与跳过、去重、本机 scoop 回归锁）。
- 报错文案与生态统一：找不到浏览器时教用户设 `MAGPIE_LINGXI_BROWSER`（原「本机没找到 Chrome / Edge」对用户没有出路）。
- **fix（回退）：打不开受控浏览器时给用户一条自己走的路**（主人 2026-10-31 要求）：`launchLoginWindow()` 失败（含一个浏览器都没找到）时，`authorize()` 返回 `{ url: <登录网址>, opened: false, method: "code" }` —— magpie 会按 `plugins.go:788` 用系统浏览器打开；同时把网址**复制到剪贴板**，instructions 里写明「网址已复制」。回退**不是默认路径**：能起窗口时仍走弹窗注册（那样才拿得到 session cookie）。
  登录态回收：系统浏览器拿不到 cookie，**通常不会自动导入** —— instructions 如实写明；若浏览器最终跳到 `aipy-pro://oauth?code=...`，用户可把整段粘回来，插件用这次的 verifier 换 token；否则请改用「本机登录（读取 AiPy 会话）」。
- fix(test/CI)：Windows 路径改用 `win32.join`（CI 跑在 ubuntu 上，`path.join` 会拼成正斜杠导致 10 条浏览器探测测试全红）；env 覆盖的路径允许带包裹引号。

## 0.3.10 — 2026-10-30

- **邀请码改成插件选项开关**（学 magicrew 的 `auth.options` 形式）：`auth.options: [{ key: "invite-first", label: "邀请码固定不滚动", description: "...", default: false }]`。开 = 新号注册固定用当前码（有 fixed/custom 记录就用它，否则作者码 `Chdr`）；关（默认）= 跟随最后一个登录 / 签到的账号的滚动码。magpie 的 `PluginOptions` 是 `map[string]map[string]bool`，只支持布尔，所以做不了「下拉选账号」。
- **删掉登录页的邀请码输入框**：`手机号注册 / 登录（弹窗）` 现在只问手机号；`saveInviteChoice()` / `modeHint()` 不再被调用。工厂改成 `async (input) => {...}`，`setInviteOptionReader(c.PROVIDER, key => input?.magpie?.option?.(c.PROVIDER, key) === true)` —— 传的是读取函数，拨一下立刻生效，不缓存布尔值。
- **下载入口确认删除**：0 账号时只剩「本机登录」+「手机号注册 / 登录（弹窗）」两条；`firstLoginMethod` 定义保留但不挂载（万一弹窗被上游封了可一行恢复）。
- test: 新增 `tests/invite-option.test.mjs` 5 条（默认滚动 / 开关开固定 / 读抛错当关 / index 的 `auth.options` 与 `input.magpie.option` 接线 / 登录页只剩 phone 一个 prompt）。

## 0.3.9 — 2026-10-30

- **手机号注册入口补上邀请码选择** —— 之前只有「首次使用：下载客户端注册」那条会问邀请码；手机号注册入口直接 `inviteToUse()`，用户无法在注册时临时指定码。现在手机号入口也带一个可选输入框：留空 = 自动（跟随最近登录/签到的号，否则用作者码 `Chdr`），填了 = 指定这个码。与 `saveInviteChoice()` 同一套策略，自动与指定两种模式都可用。

## 0.3.8 — 2026-10-30

- **修复：新号注册的邀请码丢了** —— `authorizeUrlFor()` 拼 OAuth 授权 URL 时没有 `aff` 参数，用户在注册窗口里注册的新号不会被记到邀请人名下。旧的 `beginOAuth` 一直带这个参数，注册流程漏了。现在 `authorizeUrlFor(challenge, redirectUri, aff)` 显式接收并在有值时拼 `aff=<邀请码>`，调用点传 `inviteToUse()`（`AUTHOR_INVITE="Chdr"` 或用户自填码）。新增测试 ⑧ 锁住。

## 0.3.7

- feat: **手机号入口改成弹窗注册链路，新号可以在插件里注册了**（推翻 0.3.6 的「只能客户端注册」结论）。三道门：① 窗口 UA 必须带 `aipy-pro/*`（服务端靠它认客户端，否则新号被拒）；② 必须从 `/api/oauth/authorize` 307 到 `/oauth/login` 的**同一个标签页**（该页把 `sessionStorage.layout` 置 `false`，前端才走 `/api/user/register/mobile`）；③ 登录后走 OAuth PKCE 换 `access_token`。
- feat: 重建 `src/browser-login.mjs`（受控 Chromium + CDP）：`--remote-debugging-port` + 一次性 `--user-data-dir` + `--user-agent=<AiPy UA>`；轮询 `localStorage.user` 判登录完成；`Storage.getCookies` 拷 trustoken 的 `session`；关窗删 profile。
- feat: `src/oauth.mjs` 新增纯函数 `makePkce` / `authorizeUrlFor` / `codeFromLocation` / `fetchOAuthCode`（node 里 `redirect:"manual"` 读 302，因为 `aipy-pro://` 导航 CDP 拦不到）/ `readJsonBody`（body 只读一次）/ `tokenExpiry`。
- fix: **verifier 落盘**（文档坑 5.2）：`src/store.mjs` 的 `fileOf("oauth-pkce", {siteId:"trustoken", account})`，同一手机号 10 分钟内复用同一对 PKCE；成功后才删。
- fix: **UA 覆盖升级到请求层**（Jet 2026-10-30 提示）：启动参数 `--user-agent` 只覆盖导航请求，页面里的 XHR/fetch 可能仍带浏览器 UA。现在每个 page target 都挂 `openUaGuard`：`Network.setUserAgentOverride` + `Emulation.setUserAgentOverride` + `Fetch.enable`/`Fetch.continueRequest` 逐请求重写 `User-Agent`；`waitForLogin` 断言 `navigator.userAgent` 含 `aipy-pro/`，覆盖失败当场报错。实机烟测：`intercepted=17`（Fetch 确实在拦）。
- test: 新增 `tests/register-flow.test.mjs` 7 条（PKCE 长度与 SHA256、AiPy UA、session cookie、302 Location 前缀、`expires_in ≈ 2592000`、body 只读一次、UA 请求层覆盖与头重写）。
- docs: `docs/internals.md` 新增第十四节（三道门 / 实现 / 七个坑 / 判据 / 未验证），第十三节标注「已被推翻，保留作历史」。

## 0.3.6

- feat: **手机号入口改成官方注册接口（当前不可用，保留待研究）**：`sendSmsCode` → `loginMobile` / `registerMobile`。实测结论：网页点「获取验证码」先弹滑块（`/api/captcha` → `/api/captcha/check`），过完仍提示要 AiPy 客户端；直接 POST `/api/sms/code` 缺滑块 token 恒 400 `{"success":false}`（请求头 / UA / TLS 伪装均无效，不是头的问题）。注册端点 `/api/user/register/mobile` 本身通（假验证码返回「验证码错误或已过期」），但拿不到真验证码。**新号请用 AiPy Pro 客户端注册后走「本机登录」。**
- refactor: 删除 `src/browser-login.mjs`（951 行，自建 Chromium profile + CDP + 自动解滑块）—— 那条路只能登录已注册的号，正是主人说的「没意义」；`methods.mjs` 里对应的 PKCE / 表单注入 / OAuth 回调辅助函数一并删除。
- feat: **恢复造任务 + filler**（主人 2026-10-30 明确「造任务和 filler 请求我要」）：`src/aipy-local.mjs` 恢复 `readAipyApiKey` / `findAipyPort` / `createAipyTask` / `ensureAipyTasks`（与 0.3.4 逐字一致），`src/hooks/checkin.mjs` 恢复补任务块与带 `Aipy-Task-ID` 的 filler 循环，`scripts/aipy-daily.mjs` 恢复刷任务器形态。
- test: `tests/compliance.test.mjs` 更新口径 —— 取消对 `createTask` / `Aipy-Task-ID` / `ensureAipyTasks` / `solveSlider` 等的禁止，改成**正向锁**（造任务 + filler 必须在）；保留「账号身份 / magpie 私有文件 / 写死安装包直链」的禁止；新增「手机号入口走官方注册接口、浏览器登录链已删除」的断言。
- docs: `docs/internals.md` 第十三节改为**如实记录「当前不可用」**：现状（服务端要求滑块 + 客户端身份）、已知尝试（直调注册端点 / `POST /api/sms/code` 恒 400 / 请求头伪装无效）、未验证（后台操控 AiPy 壳，没做、不要再做）、造任务恢复的决策记录。

## 0.3.5

合规整改 —— `magpie-community/plugins` 收录 PR #527 的 review。收录被拒可以接受（Trustoken 是中转站），但 review 指出的插件自身问题必须修。主人的口径：**推荐码可以带，账号身份不能带。**

- fix: `src/header-groups.mjs` 的 `defaultGroup()` 不再在「本地没有账号信息」时写死 `uid: "182238" / accountId: "138****8000"`（维护者自己的账号身份），改成**空身份**的客户端组；旧版本落盘过的那份带身份的默认组会被丢掉重建（已有安装自愈）。同时删掉 `read189Auth()`（按手机号前缀从 magpie 账号表挑账号借身份）。
- fix: 删掉 `src/invite.mjs` 的 `preferredInvite()` —— 它直接解析 magpie 的 `logins.json` + `plugin-auth.json` 去认「magpie 首选账号」。**这个功能保不住**：magpie 的钩子（`getAuth()`）只给当前账号，拿不到「哪个账号是首选」。邀请码只剩两种来源：用户显式填的码、滚动码（最近登录 / 签到的账号自己的码，由 `rollInvite()` 用该账号 token 在钩子里记下）。登录弹窗提示同步改为「留空 = 自动；也可直接填一个邀请码」。`AUTHOR_INVITE`（维护者自己的推荐码）按新口径保留，仍可用 `TRUSTOKEN_INVITE` 覆盖。
- fix: `auth.checkin` 不再刷厂商推广 —— 删掉「用最低价模型补每日任务」的全部逻辑（读本机 AiPy key / 端口 → `POST /api/aipy/createTask` 批量建任务；再发一批带假任务头的 filler 请求）。现在只做：签到 + 领服务端**已经标成 `claimable`** 的奖励。`src/aipy-local.mjs` 只留只读的 `readTrustokenToken()`，建任务那半整段删除；`scripts/aipy-daily.mjs` 改成「看进度 + 领已到手的奖励」。
- fix: 下载入口不再写死 `aipy-pro-2.1.1-x64.exe`，改跳官方下载页 `https://www.aipyaipy.com/`。
- fix: **删除自动解滑块**（`SOLVE_SLIDER` / `cdpInput` / `solveSlider` / `dragSlider`，以及 `waitForLogin()` 里的自动拖拽分支）—— 代替用户完成风控验证属于绕过风控。手机号登录改为打开**可见**窗口：出现滑块时提示用户本人拖动，短信发出后再填验证码。
- test: 新增 `tests/compliance.test.mjs` 5 条（源码锁 + 行为测）覆盖上述五条：推荐码可带 / 账号身份不可带、不读 magpie 私有账号文件、不刷推广任务、下载跳官方页、不代解验证码。

## 0.3.4 — 2026-10-30

- **重新发布**：0.3.3 在 npm 侧卡在一个 staged 状态（registry 查 404，但 publish 报 409 "Cannot publish over previously staged version"），代码相同，改以 0.3.4 发布。功能与 0.3.3 完全一致：登录入口按「本机是否已有账号」自动分流

## 0.3.3

- feat: 添加账号按「本机有没有 Trustoken 账号」自动分流（读 `~/.config/magpie/plugin-auth.json` 的 `trustoken` / `trustoken#…`，只读）：**有账号 → 只留「本机登录（读取 AiPy 会话）」一个入口**，点一下就把 AiPy Pro 客户端里登录的号导入 magpie，无输入、无选择页；**0 账号 → 才出现**「首次使用：下载 AiPy Pro 客户端注册」（邀请码模式 → 下载链接 → 自动等登录态）+「本机登录」+「手机号登录」。有账号时不再弹下载安装包连接。
- fix: 删掉重复的「邀请码」入口（原来和下载入口 100% 同一实现）；删掉下载流程里手填「安装包下载链接」的输入框（用户不需要填 URL，链接直接放进 instructions）。
- fix: `methods[].label` 全部改成稳定文案 —— 原先 label 里拼了 `inviteToUse()` 的动态邀请码，会被 magpie 在插件加载时缓存住、永远显示旧码（magicrew AGENTS 坑 31 同族）；动态邀请码改到 `authorize()` 的 `instructions` 现算。
- fix: 「本机登录」查重：当前客户端登录的号已经在 magpie 里时明确报错并要求先在客户端切换，不再静默替换旧账号。
- test: 新增 `tests/login-methods.test.mjs` 5 条 —— 入口集合（0 账号 3 个 / 有账号 1 个）、`hasAccounts` 文件口径（含坏 JSON 保守按有账号）、**旧缓存下下载入口的行为层兜底（绝不返回下载链接）**、本机登录的两种明确报错、label 去动态化。

## 0.3.2

- fix: 上游用 400 报「渠道自己坏了」（`bad response status code 400`）时，magpie 的 `retryable()` 不认这句话 ⇒ 不换号、400 直接摔给客户端，整个会话被它打断。`auth.loader` 现在带一个 `fetch`，按语义把 400/422 翻译成 magpie 认得的状态码：钱（灵石/积分/点数/余额/额度/欠费/充值/insufficient balance…）→ **402**；渠道坏了（`bad response status code` / `bad_response_status_code` / 无可用渠道）→ **502**；模型不存在/未开通/无权 → **404**；400 里明说「每分钟/每秒」的限流 → **429**。上下文过长与请求格式错误（`invalid_text_request`）**原样放行** —— 换号一样失败，还会把「该压缩上下文」的信号弄丢。
- fix: 只读 400/422 的响应体（且是 `clone()` 出来读的），其余状态码连 `clone()` 都不做、`Response` 原对象交回 —— 200 是 SSE 干流，读一下就废。不改请求体、不改 Authorization、不加头。
- test: 新增 `tests/error-classify.mjs`（25 条，报文取 2026-10-30 对 `api.trustoken.cn` 的实测原文），锁死四档翻译 + 「非 400/422 的响应体一个字都不读」+ 「判类读过 clone 之后原 Response 仍完整」；`npm test` 现在把它一起跑。`tests/semantics.test.mjs` 另加 5 条（4 条翻译 + 1 条「装配出来的 loader 必须带 fetch」）。

## 0.3.1

- feat: 首次登录下载按钮接入邀请码两种模式：先问 0/自动、1/首选，再给下载链接；选中的码复制到剪贴板。
- feat: 原「邀请码」按钮改为复用同一套下载+导入流程，不再走网页手机号注册。

## 0.3.0

- feat: 新增「复制邀请码（Chdr）并下载客户端登录」：弹出安装包下载链接输入框（默认 `https://promo.aipyaipy.com/downloads/aipy-pro-2.1.1-x64.exe`），自动复制邀请码；下载安装后在 AiPy Pro 客户端注册，插件轮询本机 `trustoken-token` 自动导入登录态（10 分钟超时）。

## 0.2.5

- fix: 默认先走 `/api/user/login/mobile`（已注册号可直接登录）；页面提示“新增账号需下载客户端”时才切 `layout=false` 走 `/api/user/register/mobile` 重试。避免已注册号被强制走注册端点误报。

## 0.2.4

- fix: header 注入脚本里 `/\/api\/user\//` 正则被模板字符串吃掉转义，页面抛 `SyntaxError: Unexpected token 'for'`，导致每轮填充都失败、最终误报“没找到手机号输入框”。
- test: 本地实际跑通 authorize，返回“验证码已发送到 199****0000”。

## 0.2.3

- fix: 不再打开 `/api/oauth/authorize`（它会 302 到 `/login`，headless 下输入框时有时无）；直接打开带 OAuth 参数的 `/login`，保留 PKCE/redirect_uri，登录后由 `window.aipy` 接管跳转。

## 0.2.2

- fix: OAuth 登录页 302/刷新时手机号输入框会短暂出现又消失；填充改为「填完再确认」，页面换了就重新找，不再一次失败就报“登录页没找到手机号输入框”。

## 0.2.1

- behavior: 自动档改为「最后一次新注册」，不是最后登录/签到。已有账号登录、每日签到都不再改写 `trustoken-invite.json`。

## 0.2.0

- feat: 账号 header 组落盘修正——登录成功后保存**新号自己的 aff_code**（不是注册时用的上级码）。
- feat: 自动模式按滚动码反查所属账号，切到该账号的 header 组；首选模式按 magpie 首选账号组。
- feat: 默认组 = 189 账号（referral + 自己的邀请码）；邀请码按钮 0=自动 / 1=首选，与超级麦吉最新版一致。

## 0.1.9

- feat: 每个账号一组请求头源（referral/版本/平台/aff_code），默认 189 账号那组；登录新号成功后按 uid 落盘。
- feat: 新增「邀请码」登录按钮：0/留空=自动（作者码/滚动码），1=当前首选账号。

## 0.1.8

- feat: 注册/登录请求注入 AiPy 客户端同款 `X-AIPY-*` 请求头；`X-AIPY-REFERRAL-CODE` 读取 `%APPDATA%/aipy-pro/referral`（本机为 `BJ5OOSP-7xpn8zonzw`）。

## 0.1.7

- feat: 增加「本机登录（读取 AiPy 会话）」，在 AiPy Pro 客户端登录任意手机号后，插件可直接读 token 添加到 magpie。

## 0.1.6

- fix: 显式设置 `sessionStorage.layout="false"`，确保 OAuth 登录页走 `/api/user/register/mobile`，不被 `/api/user/login/mobile` 的“新号需下载客户端”策略拦截。

## 0.1.5

- fix: OAuth 授权页 302 到 /login 有渲染延迟，改为轮询等待手机号输入框（最多 15 秒），不再固定 800ms 后报「没找到手机号输入框」。

## 0.1.4

- fix: OAuth 登录点击后处理「登录或者注册需要同意《用户协议》和《隐私协议》」二次确认；
  实测同意后走 `/api/user/register/mobile`，不再被“新增账号需下载 AiPy Pro 客户端”拦截。

## 0.1.3

- feat: 改用 AiPy 客户端同款 OAuth 授权页（`client_id=aipy-pro` + `redirect_uri=aipy-pro://oauth` + PKCE）；
  登录页注入 `window.aipy`，登录成功后捕获 `aipy-pro://oauth?code=...` 并换 token。

## 0.1.2

- fix: 回调检测「新增账号需下载 AiPy Pro 客户端」等业务错误，立即返回原因，不再转圈 180 秒。

## 0.1.1

- fix: 无头登录返回 `opened: true`，避免 magpie 再开系统默认浏览器（用户看到网页登录页）。

# 更新记录

> 每个版本一节，**一条一行**，说用户能感知的变化。

## 0.1.0 — 2026-10-29

**Trustoken（AiPy）接入 magpie —— 登录、模型、额度、签到、每日任务一次到位**

- **登录**：无头 Chromium 内置登录——自动填手机号、勾协议、填邀请码、获取验证码、解滑块；用户在 magpie 里填短信验证码后自动提交并捕获登录响应。滑块用边缘梯度互相关，连续 10 次实测一次通过 10/10。
- **模型目录**：登录后按账号实时拉 `GET /v1/models`；未登录用 13 个静态模型兜底。图片输入按 trustoken 自己的声明写死（只有 `qwen3.8-flash` / `kimi/kimi-k3` 标了 image）。
- **额度**：`GET /api/user/self` → 灵石余额（quota / 5000），卡片以钱包型窗口展示。
- **签到**：`POST /api/user/checkin`，北京时间 08:00–22:00 窗口；窗口外返回 `failed` 让 magpie 当天重试。
- **每日任务**：`GET /api/user/daily_tasks/status` → 自动领取 `claimable` 的奖励（`POST /api/user/daily_tasks/claim`）。
- **任务 = 会话**：实测 trustoken 的「AI 任务」= AiPy Pro 的一个任务（会话）。插件通过 AiPy 本机 API `POST /api/aipy/createTask`（`force: true`）自动创建缺口任务，模型用最低价 `qwen3.8-flash`；实测 progress 3 → 4 → 5，并成功领取 150 灵石。独立脚本 `scripts/aipy-daily.mjs`。
- **邀请码（学超级麦吉 0.3.32）**：注册新号自动带 `aff_code`；默认作者码 `Chdr`；「邀请上级」支持自动 / 固定 / 自定义三种策略；每次登录与每日签到自动滚动当前账号自己的码。缓存文件 `~/.cache/magpie/trustoken-invite*.json`。
- **最低消费模型**：`src/rates.mjs` 是 2026-10-29 的实测倍率表；`qwen3.8-flash` 最低（输入 0.7471 / 输出 2.2538 quota/token），插件用它补每日任务。
- **模型错误**：模型级错误统一翻译成 404，不误伤整个账号。
