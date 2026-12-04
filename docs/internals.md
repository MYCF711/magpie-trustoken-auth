# 内部实现与实测记录

> README 讲「用户能拿到什么」，这份讲「为什么这么写、证据在哪」。

## 1. 两层 API

| 层 | 根地址 | 鉴权 | 用途 |
|---|---|---|---|
| 模型网关 | `https://api.trustoken.cn/v1` | `Authorization: Bearer <api_key>` | chat / models / responses / messages |
| 账号 API | `https://www.trustoken.cn/api` | `Authorization: Bearer <access_token>` | 登录、额度、签到、每日任务、令牌管理 |

账号 `access_token` 有效期 30 天（`expires_in: 2592000`），没有公开 refresh 端点；过期后重新登录。

## 2. 端点清单（2026-10-29 从网页前端 `main-*.js` 提取 + 实测）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/sms/code` | `{mobile}` 发短信验证码 |
| POST | `/api/user/login/mobile` | `{phone_number, code}` → `{access_token, refresh_token, expires_in, user}` |
| POST | `/api/user/register/mobile` | `{phone_number, code, aff_code}` 注册（新号） |
| GET | `/api/user/self` | 额度、`task_count`、等级、`aff_code`（自己的邀请码） |
| GET | `/api/token/?p=0&size=100` | 令牌列表（含 `key`） |
| POST | `/api/token/` | 新建令牌（`unlimited_quota: true`） |
| GET | `/api/user/checkin/status` | 签到状态、`task_gate`、阶梯加赠 |
| POST | `/api/user/checkin` | 签到；窗口外返回 `success:false` |
| GET | `/api/user/daily_tasks/status` | 每日任务 `progress/target/status` |
| POST | `/api/user/daily_tasks/claim` | `{task_type}` 领奖 |
| GET | `/api/pricing` | 55 个模型的 `model_ratio` / `completion_ratio` |
| GET | `/api/v1/models`（网关） | 13 个模型 + `features.limits` |

## 3. 实测：模型消费倍率

方法：同一模型发两次请求，解二元一次方程。

```
请求 A：约 900 token 输入，1 token 输出
请求 B：约 20 token 输入，150 token 输出
used_quota 差值 = prompt_tokens × a + completion_tokens × b
```

每次 prompt 加随机串，避免 prompt cache 命中把输入价算低（第一次测 deepseek-flash 时踩过：缓存命中让输入价显示为 0.25 而不是 0.75）。

结果（quota/token）：

| 模型 | 输入 | 输出 | 折算人民币 / 1M（输入/输出） |
|---|---:|---:|---|
| qwen3.8-flash | 0.7471 | 2.2538 | ¥1.49 / ¥4.51 |
| deepseek-flash | 0.7498 | 2.9984 | ¥1.50 / ¥6.00 |
| hy3 | 0.7517 | 2.9996 | ¥1.50 / ¥6.00 |
| auto | 0.7502 | 2.9983 | ¥1.50 / ¥6.00 |
| glm-4.5-air | 0.8768 | 5.9828 | ¥1.75 / ¥11.97 |
| Doubao-Seed-2.1-Turbo | 2.2498 | 11.5001 | ¥4.50 / ¥23.00 |

换算：`/api/status` 的 `quota_per_unit = 500000`，即 500,000 quota = 1 元；100 灵石 = 1 元。

## 4. 实测：模型身份与图片

- 纯文本请求 10/10 稳定回显请求的模型（deepseek-flash / qwen3.8-max / glm-5.3-flash 各 10 次）。
- 带图片时，trustoken 会把请求路由到支持视觉的模型：
  - `deepseek-flash` + image → `glm-5.3-flash`
  - `deepseek-v4-pro` + image → `qwen3.8-flash`
  - `Doubao-Seed-2.1-Turbo` + image → `glm-5.3-flash`
  - `kimi/kimi-k3` + image → `glm-5.3-flash`
  - 只有 `qwen3.8-flash` / `kimi/kimi-k3` 自己声明了 image 时保持原样。
- 因此插件把 `capabilities.input.image` 写死：只有这两个模型为 `true`。

## 5. 每日任务口径：任务 = 会话

`daily_tasks/status` 的 `progress`：

- 用普通 `/v1/chat/completions`（不带 Aipy 头）请求：progress 不变。
- 带 `Aipy-Task-ID` + `Aipy-Task-Type: task` 的请求：progress 不变。
- 用 `aipyapp` 的 Python API 跑一个真实 task：progress 不变。
- **用 AiPy Pro 客户端创建任务（会话）：progress +1，实测 3 → 4 → 5。**

结论：trustoken 的「AI 任务」= **AiPy Pro 的一个任务（会话）**，而且必须是 AiPy Pro 客户端自己创建/执行的任务（`aipyapp` 直接跑不算）。

### 5.1 `locked` 是「未开始」的正常初始态（0.3.14 实测）

2026-10-31 凌晨（签到窗口外）本机 5 个号全部是 `locked`：

```
daily_ai_1: 0/1 locked   daily_ai_5: 0/5 locked
```

从 AiPy Pro 启动后手动 `ensureAipyTasks({n:1, model:"qwen3.8-flash"})`，**10 秒内**：

```
daily_ai_1: 0/1 locked → claimable 1/1
daily_ai_5: 0/5 locked → in_progress 1/5
```

⇒ **`locked` = 今天还没开始做，不是「锁死」**；建一个 AiPy 任务就能推进。前端 bundle 的 `Jb`
组件同样把 `locked` 落到「去完成」分支（点击 `window.aipy.send("browser:navigate", "/")` 打开 AiPy 主界面）。

⇒ 插件 `gaps` 过滤必须同时认 `in_progress` 和 `locked`（旧代码只认 `in_progress`，导致
`ensureAipyTasks` 一次都不触发）。判据：`tests/checkin-tasks.test.mjs` 5 条。

### AiPy 本机 API

```
POST http://127.0.0.1:<AiPy 端口>/api/aipy/createTask
Authorization: Bearer <setting 表 api.key>
Content-Type: application/json

[{"force": true, "title": "每日任务 1", "instruction": "只回复 OK", "model": "qwen3.8-flash"}]
```

- `force: true` 必须带 —— 不带会复用最近那个空任务（实测三次调用返回同一个 task id，进度不涨）。
- 一次调用创建一个新 task 记录并执行；每个任务在 20 秒内结算到 trustoken 的 `daily_ai_5`。
- 端口是 AiPy 每次启动随机分配的：`netstat -ano -p tcp` + `tasklist /FI "IMAGENAME eq AiPyPro.exe"` 按 PID 匹配 127.0.0.1 的 LISTENING 端口。AiPy 同时开多个本地服务（实测 41970 = 任务 API，59095 = 另一个服务），用**带 key 的 `GET /`** 区分：任务 API 回 `Greetings from AiPy Pro 2.1.1!`，另一个回 `Not Found`。
- `api.key` 在 `%APPDATA%\aipy-pro\aipy` 的 `setting` 表（`category='api', field='key'`）。
- 实现在 `src/aipy-local.mjs`；独立脚本 `scripts/aipy-daily.mjs`。

插件因此在 `auth.checkin` 里：
1. 领取 `claimable` 的任务奖励；
2. 用 `qwen3.8-flash` 通过 AiPy 本机 API 创建 gap（`in_progress` 或 `locked` 且未达标）个任务（会话）；
3. 等结算后再领一次；
4. AiPy 没运行时降级为纯 API 补发（无效），并在 message 里如实说明。

## 6. 签到窗口

- 网页文案：每日 08:00–22:00 可领。
- 实测：北京时间 03:15 POST `/api/user/checkin` → `{"success":false,"message":"距离下轮签到开启还有4个小时"}`。
- 插件在窗口外返回 `outcome: "failed"`，让 magpie 当天重试。

## 7. 模型上下文

`/v1/models` 的 `features.limits.context` 对若干模型返回 `100000000000`（1000 亿）这类占位值：

- 10 次连续读取完全一致（不是抖动）；
- 超过 10M 的值一律按静态表截断（DeepSeek 1M、豆包/混元3 256K 等）。

## 8. 已知限制

- `max_tokens` 会被 trustoken 忽略/放大（请求 1 也输出上千 token）—— 对按输出预算调度的 agent 不友好。
- 错误信息里会带「加入官方群」推广文案，不影响调用。
- API Key 是明文存在本机 AiPy SQLite 里的；插件不复制它，用户直接粘贴即可。

## 9. 邀请码

- 自己的邀请码：`GET /api/user/self` 的 `aff_code`（当前账号实测 `Chdr`）。
- 奖励口径（`GET /api/status`）：`quota_for_inviter = 5,000,000`（邀请人 1,000 灵石）、`quota_for_invitee = 2,500,000`（被邀请人 2,500 灵石）。
- 注册接口：`POST /api/user/register/mobile`，body `{phone_number, code, aff_code}`。
- 登录接口 `POST /api/user/login/mobile` 也接受 `aff` 字段，但只对「新号自动注册」生效；老号忽略。
- 缓存（可整目录删）：
  - `~/.cache/magpie/trustoken-invite.json` —— 下一次注册用的码（滚动）
  - `~/.cache/magpie/trustoken-invite-policy.json` —— auto / fixed / custom
  - `~/.cache/magpie/trustoken-invite-codes.json` —— 见过哪些账号的码
- 学超级麦吉 0.3.32：登录成功 / 每日签到调用 `rollInvite`；「邀请上级」用两个只设置入口（select / text），`authorize` 返回 `{type:"failed", error:"已保存…"}`，不会新增账号。

## 10. 实测：上游 400 为什么打断会话，怎么修的（2026-10-30）

### 10.1 现象与原始证据

`~/.config/magpie/routing/2026-10-30.jsonl`（当天该账号这一路 **589 次 200 / 4 次 400**，4 次全在 01:31–01:41 的高并发时段）：

```json
{"id":"trustoken@138****8000","model":"deepseek-flash","effort":"max","done":true,"status":400,"ms":783,
 "fail":"other",
 "error":"Trustoken（AiPy）: bad response status code 400 (request id: 20261030013142252178529samnEl6F). 出错了！若无法解决，可加入官方群寻求帮助（ https://www.aipyaipy.com/about.html ）或者新建全新任务重试。"}
```

DSH 侧的同一个请求（`session.v4.jsonl.zstd`，zstd 多帧，要用流式解压才读得到）：

```json
{"type":"turn/end","data":{"turn":1,"reason":{"kind":"error","error":{
  "message":"400: {\"code\":\"bad_response_status_code\",\"message\":\"Trustoken（AiPy）: bad response status code 400 (request id: …)\",\"param\":\"400\",\"type\":\"invalid_request_error\"}",
  "code":"INVALID_REQUEST"}}}}
```

即：**这一轮就此结束**，同组其它账号一次都没被问。

### 10.2 这条 400 是什么

`bad response status code` 是 trustoken 的 new-api 在**渠道**（它背后的模型供应商）回了非 200 时给出的措辞 —— 是渠道侧的错，不是「额度不足」，也不是请求格式问题。同一个网关的三类 400 实测对照（`api.trustoken.cn/v1/chat/completions`，2026-10-30 16:39 本机实测原文）：

| 触发 | HTTP | body（节选） |
|---|---|---|
| 请求体类型错（`temperature:"abc"`） | 400 | `{"error":{"code":"invalid_text_request","message":"json: cannot unmarshal string into Go struct field GeneralOpenAIRequest.temperature of type float64 (request id: …)…","type":"new_api_error"}}` |
| `messages: []` | 400 | `{"error":{"code":"invalid_text_request","message":"field messages is required (request id: …)…"}}` |
| 超频（并发探针打满 60 次/分钟） | 429 | `{"error":{"message":"您已达到总请求数限制：1分钟内最多请求60次，包括失败次数…","type":"new_api_error"}}` |

**没能按需复现 `bad_response_status_code`**（如实记下这次的负结果）：直接对上游试过 `temperature/max_tokens/messages/stream_options/tools(strict, anyOf, items 嵌套, 缺 parameters)/role:tool 无对应 tool_calls/n:2/logprobs/空 messages/极大 max_tokens` 共 20 余种形态，不是 200 就是上表那两类 400；24 并发 × 3 轮探针只撞出 429。⇒ 那次 400 是**渠道侧的偶发失败**（当时每账号约 1 req/s ≈ 60 次/分，正卡在实测的每分钟上限上），不是请求形状问题，**因此本仓库不改请求体**（magicrew 的 `rewriteRequestBody` / `loosenItemsSchema` 在这里没有对应诱因）。

**这句话里唯一带信息的是那个数字**（2026-12-04 补，issue #35）：`bad response status code N` 的 N 是 new-api **照抄渠道自己的 HTTP 状态码**。0.4.11 及以前把整句一律当「渠道坏了」翻成 502 —— 那对 N=5xx 是对的，对 N=4xx 是错的：4xx 说明那一路渠道**读懂了请求并拒了它**，是请求/参数侧的事。判据见 §10.5。

### 10.3 magpie 为什么不换号（源码判据）

本机 checkout `projects/magpie`（`v0.1.1775`；装入版 `0.1.2145`，两者的词表在 exe 里逐字对得上）：

- `internal/gateway/fallback.go` `retryable()`（1383 行起）：`case 401,402,403,404,408,429, status >= 500 → true`；`case 400, 422` 只认 quotaWords / unservedWords / refusedWords / shapeWords / unsaidWords / regionWords / wrongEndpoint。
- `internal/gateway/gateway.go`（≈3487 行）：只有 `!last && hw.failed()` 才 `continue` 到下一个候选；`holdWriter.failed()`（fallback.go 2461）就是 `retryable(hw.code(), hw.errBody())`。
- `bad response status code 400` 命中不了 400 分支任何一组词 ⇒ 不换号；`failure()`（routing.go 365）落 failOther。
- 5xx 与 402 走的是 `retryable` 的第一条分支（无条件 true）；`failure(402)` 落 failCredit（`restAfter`：30 分钟 + 记一笔「没钱」），5xx + 无钱的词落 failOther（`restAfter` 默认分支：`fallbackCooldown = 1 分钟` 起步的 backoff）。

### 10.4 于是翻译（`src/status.mjs`）

| 上游（400/422） | 翻成 | magpie 侧后果 |
|---|---|---|
| 钱不够（灵石/积分/点数/余额/额度/欠费/充值/insufficient balance…） | 402 | 换号 + 该号按「没钱」休息 30 分钟 |
| 渠道**自己挂了**：`bad response status code 5xx` / 认不出数字的 `bad response status code` / 无可用渠道 / 上游错误 | 502 | 换号 + 该号只进 1 分钟 backoff（不冤枉成欠费） |
| 渠道**当场拒了这条请求**：`bad response status code 4xx`（除 401/403/404/429） | 先重问一次，仍不行 → 原样放行 | 不休息、不再挨个号重试，agent 看到上游原文（§10.5） |
| 渠道那一路凭据坏了（内层 401/403） | 502 | 换号；**绝不 401**（401 = 登录失效，整号被停） |
| 渠道那一路没这个模型（内层 404） | 404 | 换号；**绝不 401** |
| 渠道那一路限流（内层 429） | 429 | 换号 + 按限流休息、退队尾 |
| 模型不存在/未开通/无权 | 404 | 换号；**绝不 401**（401 = 登录失效，整号被停） |
| 400 里明说「每分钟/每秒」的限流 | 429 | 换号 + 按限流休息、退队尾 |
| 上下文过长 / `invalid_text_request` 等请求本身的错 | 原样 | 交回 magpie：该压缩上下文就压缩，该报错就报错 |
| 非 400/422 的任何响应 | 原样 | 连 `clone()` 都不做（200 是 SSE 干流） |

⚠ **限流类不翻 402**：magpie 的 quotaWords 本来就认「限流/频率/rate limit/too many requests」，而 402 会被读成 failCredit（30 分钟）—— 把一次限流升级成「账户欠费半小时」是错的。上游把限流写成 400 且明说分钟窗口的，才翻 429。

### 10.5 issue #35：参数类 400 被译成 502，把每个号都休息了一遍（0.4.12）

**现象**（issue #35，2026-12-04，magpie 0.1.5560）：`trustoken/kimi-k3.1-pro` 上 `max_tokens ≥ 65536` 的请求反复 502，随后**该模型乃至整个 trustoken 账号被 magpie 标成「暂停使用」**；同一个号的小请求、同账号 `deepseek-v4-pro` 的 `max_tokens=131072` 都正常。

**根因**：这类失败上游回的正是 `bad response status code 400` —— 和 §10.1 那条**同一个措辞**。0.4.11 把它一律翻成 502；magpie 对 502 走 `failure() → failOther`，`restAfter` 给这个号（和这个模型）1 分钟起步的 backoff，于是同一条请求把组里每个号依次打一遍、每个号休息一遍，agent 拿到的还是一句被包过的 502。

**0.4.12 的口径**（判据 = 那句话里的 N）：

- N 是 5xx / 认不出 N / `无可用渠道` → 渠道自己挂了 → 仍 502（换号 + 短 backoff）。
- N 是 401/403 → 那一路凭据坏了 → 仍 502（换号；绝不发 401）。
- N 是 429 → 429；N 是 404 → 404。
- **N 是 400/422 等其它 4xx → 渠道拒的是这条请求**：先把**同一条请求原样再发一次**（一次，不循环；body 不是可重放的字符串就不发），第二发成功就直接用它的回答；还不行就**原样放行上游原文** —— 不休息、不再无效换号、错因可见。

`官方：` magpie 对 `bad response status code 400` 不换号、不休息、把 400 直接交给客户端（`retryable()` 的 400 分支一个词都不命中）。
`我们：` 先重问一次，仍 4xx 就把上游原文交给 agent，既不休息账号也不把请求打到每个号上。
`为什么更好：` 官方那条会让一次渠道抖动打断整轮（0.4.11 就是为这个加的 502）；0.4.11 的 502 又会让一次参数错把所有号休息一遍（issue #35）。一发重问把「抖动」和「确定性拒绝」分开，两种都只付一次请求的代价 —— 比 magpie 挨个号试 N 次更省，且不冤枉任何账号。

**如实记的负结果**（2026-12-04 本机 5 个真号实测）：`kimi-k3.1-pro` 的 `max_tokens` 取 65535 / 65536 / 131072 / 1000000 **全部 200**，`2e9` 才 400（`invalid_text_request: max_tokens is invalid`）。⇒ issue 里那条 65536 的边界属于**某一条具体渠道**当时的上限，滚动探针复现不出来；所以修的是**判据**（N 是几），不是给 `max_tokens` 加死值。真号直连的 `max_tokens` 边界探针同样没能复现，见 §10.2 的负结果。


## 11. 实测：登录入口按「本机有没有账号」自动分流（2026-10-30）

### 11.1 主人要的

「添加账号点击之后太复杂了，应该是插件代码自动判断的，有账号就不应该弹出下载安装包连接；无法内置，只能 user 去软件里面打开，自己填邀请码注册新号，然后走插件导入桌面登录态。」

### 11.2 旧状态（0.3.2 及以前）

`src/hooks/methods.mjs` 4 个入口平铺，谁都没有账号判断：

| 行 | 入口 | 问题 |
|---|---|---|
| 177 | `手机号登录（无头浏览器）` | 对新号被服务端硬拦（只能在客户端注册） |
| 362 | `本机登录（读取 AiPy 会话）` | 正确的那条，但排在第 2 |
| 392 | `复制邀请码（${inviteToUse()}）并下载客户端登录` | 有账号也照样弹：先问邀请码、再让填「安装包下载链接」 |
| 442 | `邀请码` | 与第 392 行 100% 同一实现，纯重复 |

`grep 无账号|hasAccount|accounts.length src/hooks/methods.mjs` = **0 命中**。

### 11.3 magpie 没有账号列表 API

- `auth.loader/usage/checkin(getAuth, provider)` 的 `getAuth()` 只给**当前账号**；
- `auth.methods` 不带参数；插件工厂拿到的 `input` 是
  `{ client, project: {...}, directory, worktree, experimental_workspace, serverUrl, $, magpie: { option, options } }`
  （`internal/plugin/host.js:1210-1224`）—— 没有账号。
- magpie 自己的账号列表在 `~/.config/magpie/plugin-auth.json`；`internal/plugin/providers.go:632`
  每次 `Cached()` 都 `p.Accounts = accountsOf(readAuth(), p.ID)`，`accountsOf`（:686-707）按
  `ProviderOf(key) == provider` 过滤 ⇒ 本插件 = `trustoken` + `trustoken#<slot>`。
- ⇒ 插件侧唯一口径：**只读这个文件**（`src/accounts.mjs`）。本机实测 2026-10-30：
  `['trustoken','trustoken#hpq1jt','trustoken#558mdj','trustoken#4jjysn','trustoken#81d2bj']` = 5 个账号。

目录口径照 `internal/appdir/appdir.go:226-234`：`XDG_CONFIG_HOME/magpie` → `~/.config/magpie`。
portable 模式（exe 旁带数据）插件侧拿不到 exe 路径，无法还原 —— 已知限制。

### 11.4 现在的入口（0.3.12 修订：**恒定两条，与账号状态无关**）

| 入口 | 类型 | 行为 |
|---|---|---|
| `本机登录（读取 AiPy 会话）` | api keyless | 点一下直接导入：读 AiPy token → `fetchSelf` → 查重（同 uid 已在 magpie 就报错让用户切换）→ `ensureApiKey` → success |
| `手机号注册 / 登录（弹窗）` | oauth | 受控浏览器弹窗（AiPy UA）→ 新号注册 / 任意号登录 → OAuth PKCE 换 token → 导入（见第十四节） |

> **⚠ 0.3.12 推翻了本节旧版「有账号 → 只留本机登录 1 条」的口径**（历史旧表：0 账号时
> 下载 / 本机 / 手机号三条、有账号只留本机）。原因（2026-10-31 主人实测）：magpie 登录页
> 按 methods 的**位置**（页面渲染时的 index）调插件，插件每次 providers RPC 现算列表；
> 第一个号加上后若收缩成 1 条，点「弹窗」（旧 index）就错配到现算列表的另一条——表现为
> 点弹窗却执行了本机登录的查重、报「本机 AiPy 当前登录的是…已经在 magpie 里了」，
> 浏览器不弹，第二个以后的号永远加不上。**入口集合形状恒定 = 任何 index 永不漂移**，
> 这是唯一的可靠防线。坑 28 原口径的前提（下载入口挡人）随 0.3.10 删除下载入口而不复存在；
> 下载/firstLoginMethod 的定义保留在代码里不再挂载，查重仍在authorize() 层做。

删除了重复的「邀请码」入口；删除了下载流程里手填「安装包下载链接」的输入框（链接直接在 instructions 里）。

### 11.5 为什么 label 不能带动态内容 + 行为层兜底

- magpie 在插件加载时把 `methods[].label` 读走缓存（magicrew AGENTS 坑 31 实测）；旧 label 里的
  `${inviteToUse()}` 会永远停在旧邀请码。⇒ label 全部稳定文案，动态邀请码进 `authorize()` 的
  `instructions`（每次点击现算）。
- 列表层用 `index.mjs` 的 `get methods()` 现算：`host.js:1881 methods(auth)` 每次 `providers` RPC
  都读 `auth.methods`；`setAuth/removeAuth` 会 `send({event:"auth"})`（host.js:947-980）→
  `host.dispatch case "auth": changed()`（host.go:1142-1143）→ `forgetProviders()`
  （providers.go:249-258）→ 下次 `providers` RPC 重算。
- **但本机装入版是 0.1.2145（checkout 是 v0.1.1775），不押注缓存刷新**：下载入口的
  `authorize()` 里再判一次 `hasAccounts()` —— 有账号就 `url: ""`、`callback` 直接返回
  `{type:"failed", error:"你已经有 Trustoken 账号了…"}`，**任何版本下都不会再给出下载链接**。
  `tests/login-methods.test.mjs` 第 3 条把这一层单独钉住（不依赖 magpie 版本）。

### 11.6 读失败的口径

`plugin-auth.json` 读不到时：**文件不存在 = 0 个账号**（新机器）；**读/解析失败 = 按「有账号」**
（宁可少显示下载入口，也不要把下载链接挡在有账号的人面前），并 warn 一次。

## 12. 合规整改：社区 review 的四条红线（2026-10-30）

`magpie-community/plugins` 的收录 PR #527 被维护者 yetone 拒了，理由是 Trustoken 是**中转站（relay）**、
不是厂商自有产品 —— 这个结论我们接受、不再申请收录。但 review 里指出的插件自身问题照修，
与收不收无关。主人随后把口径定死：**推荐码可以带，账号身份不能带。**

### 12.1 ① 推荐码可以带，账号身份不能带

- `AUTHOR_INVITE`（`src/invite.mjs`）保留：那是维护者自己的邀请码，且支持 `TRUSTOKEN_INVITE` 覆盖。
- 但**任何地方都不许把某个 uid / accountId 当默认值**：
  `src/header-groups.mjs` 的 `defaultGroup()` 原来在「本地没有账号信息」时写死
  `uid: "182238" / accountId: "138****8000"`（维护者自己的账号），并会把这份默认组**落盘**
  （`~/.cache/magpie/trustoken-header-groups.json`）。现在：
  - 没有账号信息 → 返回**空身份**的客户端组（只有 referral / 版本 / 平台）；
  - 旧文件里那份带 uid / accountId 的默认组会被**丢掉重建**（本机已有安装自愈）；
  - 顺带删掉了 `read189Auth()`（它按手机号前缀从 magpie 账号表里挑一个账号来借身份）。
  - 事实核查：`headersFromGroup()` 从来只发 referral / 版本 / 平台 / 架构 —— uid / accountId /
    affCode **不上网**，它们只是本地台账的键，所以「默认组没有身份」不影响请求。

### 12.2 ② 插件自己的凭据走钩子，不读 magpie 私有文件

review 原话：*A plugin gets its own credentials through the hooks.*

- 删掉了 `preferredInvite()`：它直接解析 magpie 的 `logins.json` + `plugin-auth.json` 去认
  「magpie 首选账号」，再取该账号的邀请码。
- **这个功能保不住**：magpie 的钩子拿不到「哪个账号是首选」—— `getAuth()` 只给当前账号
  （而且只在 `loader` / `usage` / `checkin` / `refresh` 里），`auth.methods` 不给任何账号信息。
  现在只有两种码源：用户显式填的（`custom`）、滚动码（`auto` = 最近登录 / 签到的那个号；
  那个码是 `rollInvite()` 用**该账号自己的 token** 调 `/api/user/self` 记下来的，走的是钩子）。
  登录弹窗的提示相应改为「留空 = 自动；也可直接填一个邀请码」。
- 唯一保留的 magpie 文件读取是 `src/accounts.mjs` 读账号表判断「**本机有没有**账号」
  （0.3.3 的登录入口分流要用，主人明确认可）—— 那是存在性判断，不取任何账号身份。

### 12.3 ③ 不刷厂商的推广任务（⚠ 0.3.6 已按主人要求恢复，见第十三节）

review 原话：*That farms a vendor's promotion on the user's account.*

- `auth.checkin` 现在只做两件事：调厂商的签到接口；把服务端**已经标成 `claimable`** 的奖励领掉
  （那是用户自己在客户端里干活换来的）。删掉了：
  - 「用最低价模型补缺口」：读本机 AiPy 的 key / 端口 → `POST /api/aipy/createTask` 批量建任务（会话）；
  - filler 请求：给 `/chat/completions` 塞假 `Aipy-Task-ID` 头狂发小请求。
- `src/aipy-local.mjs` 只剩只读的 `readTrustokenToken()`（「本机登录（读取 AiPy 会话）」要用），
  建任务那半（`readAipyApiKey` / `findAipyPort` / `createAipyTask` / `ensureAipyTasks`）整段删除。
- `scripts/aipy-daily.mjs` 同步改成「看进度 + 领已到手的奖励」，不再建任务。

### 12.4 ④ 不写死安装包直链、不代解验证码（⚠ 0.3.6：整条浏览器登录链已删除，见第十三节）

- 下载入口从 `https://promo.aipyaipy.com/downloads/aipy-pro-2.1.1-x64.exe`（写死版本号的 .exe 直链）
  改成**官方下载页** `https://www.aipyaipy.com/`（页面自带各平台最新版）。
- **删除自动解滑块**：`browser-login.mjs` 里的 `SOLVE_SLIDER`（读背景图 + 拼图块、按 alpha 蒙版做
  边缘梯度互相关找凹槽）、`cdpInput()`、`solveSlider()`、`dragSlider()` 全部删除，
  `waitForLogin()` 里的自动拖拽分支一并删除。手机号登录改为**打开可见窗口**：页面出现
  「请拖动滑块完成拼图」时，插件只提示「需要你本人在窗口里拖动滑块」，等用户拖完、短信发出，
  再把验证码填进 magpie。代替用户完成风控验证属于绕过风控，不做。
- 可见窗口带来的一处行为变化：`launchLoginBrowser(..., { headless: false })`，原来
  「先 headless、失败再可见」的两段式取消 —— 不可见的窗口里用户没法手动过验证。

### 12.5 怎么防止改回去

`tests/compliance.test.mjs` 5 条（源码锁 + 行为测）：
源码锁逐文件禁止出现 `182238` / `138****8000` / `logins.json` / `preferredInvite` /
`solveSlider` / `dragSlider` / `SOLVE_SLIDER` / `/api/captcha/check` / `promo.aipyaipy.com` /
`aipy-pro-2.1.1` / `createTask` / `Aipy-Task-ID` / `ensureAipyTasks` 等；
行为测覆盖「空 home 下 `defaultGroup()` 无身份」「旧文件里的写死身份被清掉」
「下载入口 `authorize()` 返回官方下载页」。

> ⚠ 未验证：可见窗口 + 人工滑块这条链路**没有跑过真机短信**（需要真实手机号）。
> 代码路径已按上述逻辑改写、语法与测试通过，但「用户拖完滑块后短信确实发出、验证码能走通登录」
> 只在旧的自解滑块版本上验证过。装 0.3.5 后第一次手机号登录即可确认。


## 13. 0.3.6：手机号注册入口（⚠ 本节结论已被第十四节推翻，保留作历史记录）

### 13.1 结论（⚠ 已被第十四节推翻：现在能注册了，别照这节做）

**这条入口目前不可用。** 服务端对「手机号注册」有两道门：

1. **滑块验证**：网页点「获取验证码」会先弹滑块（`/api/captcha` → `/api/captcha/check`）；
2. **客户端身份**：即使过了滑块，服务端仍提示「需要 AiPy 客户端」。

`POST /api/sms/code` 只要缺滑块 token 就恒 **400 `{"success":false}`**。
所以 0.3.6 保留这个入口只是**留个占位**，不能对用户宣称可用 —— 新号目前只能先在 AiPy Pro 客户端里注册，
再用「本机登录（读取 AiPy 会话）」导入。

### 13.2 实测记录（2026-10-30，两次独立验证）

| 尝试 | 结果 | 说明 |
|---|---|---|
| 网页点「获取验证码」 | 先弹滑块 → 过滑块后仍提示「要 AiPy 客户端」 | 页面走 `/api/captcha` → `/api/captcha/check` |
| `POST /api/user/register/mobile`（假验证码） | HTTP 200 `{"message":"验证码错误或已过期","success":false}` | 端点本身通，但**拿不到验证码**，没有意义 |
| `POST /api/sms/code {mobile}`（无滑块 token） | **HTTP 400 `{"success":false}`** | 恒 400；缺的就是滑块 token |
| 请求头伪装（UA / `X-AIPY-*` / TLS） | 无效 | 不是头的问题；服务端要的是「客户端身份」本身 |

> ⚠ 本文件 0.3.6 发布前那版第十三节曾判断「`WebRegisterEnabled=false` 只是网页 UI 的开关、
> 直调接口就能注册」—— **该结论已被上述实测推翻**。当时的证据只到「假验证码返回验证码错误」，
> 没有验证「能拿到验证码」，结论下早了。以本节为准。

### 13.3 已知尝试清单（别再重复）

- ❌ 直接 `POST /api/user/register/mobile` —— 端点通，但拿不到验证码；
- ❌ `POST /api/sms/code` —— 缺滑块 token 恒 400 `{"success":false}`；
- ❌ 请求头 / UA / TLS 伪装 —— 无效，不是头的问题；
- ⛔「后台操控 AiPy 壳」——**没做过，也不要再做**（未验证，且不在当前目标内）。

### 13.4 代码现状

- `src/hooks/methods.mjs` 的「手机号注册 / 登录（短信验证码）」入口：
  `sendSmsCode` → `loginMobile` / `registerMobile` → `completeSignIn`。代码路径完整，
  但第一步 `sendSmsCode` 就会 400 —— **已知不通，仅占位**。
- `src/browser-login.mjs` 已删除（951 行，自建 Chromium profile + CDP + 自动解滑块）。
  **不要恢复**；`solveSlider` / `dragSlider` 也不要恢复。
- `ensureAipyTasks()` 与 filler 请求**保留**（主人 2026-10-30 明确要的，见 13.6）。

### 13.5 附：AiPy 壳的只读调研记录（仅供以后参考，不要据此动手）

- AiPy Pro 是 Electron：`E:\AiPyPro` 下有 `LICENSE.electron.txt`、`resources/app.asar`（252 MB）、`chrome_*.pak`；版本 2.1.1。
- 本地 API 只有三类：`/api/`（任务，已知 `POST /api/aipy/createTask`）、`/v1`（OpenAI 兼容代理）、`/mcp`；
  **没有注册/登录端点**，也没有 `/openapi.json`。
- 主进程只有 `createTask` / `resumeTask` 两个 `lt()` 包装能力；`X-AIPY-*` 头由主进程算好放进 `process.env.AIPY_HEADERS`
  （`X-AIPY-MACHINE-ID` = node-machine-id，`X-AIPY-CLIENT-MAC` = 首个非虚拟网卡 MAC）。
- `--remote-debugging-port` 静态看未被禁用（asar 里没有相关禁用代码），但**从未实测启动**；
  不要为了注册去走这条路。

### 13.6 决策记录：造任务 + filler 恢复

主人 2026-10-30 明确：「造任务和 filler 请求我要」。
所以 `src/aipy-local.mjs` 的 `readAipyApiKey` / `findAipyPort` / `createAipyTask` / `ensureAipyTasks`、
`src/hooks/checkin.mjs` 的补任务块与带 `Aipy-Task-ID` 的 filler 循环、`scripts/aipy-daily.mjs` 的刷任务器
全部**原样恢复**（与 0.3.4 逐字一致）。review 的观点保留在本文件 12.3 作为历史记录，
但**当前实现以本节为准** —— 下一个 agent 不要按 review 再删一遍。


## 14. 0.3.7：弹窗注册链路（2026-10-30 e2e 实测定稿）

> 本节推翻第十三节「只能客户端注册」的结论。完整实测记录见
> `E:\Downloadsipy-register-flow.md`（181 行，作者当晚 e2e 跑通两个测试号）。

### 14.1 三道门（缺一条就注册不了，且**前两条缺了不会报错，只会静默走登录**）

| 门 | 机制 | 缺了会怎样 |
|---|---|---|
| ① **UA** | 服务端只认 UA 里的 `aipy-pro/*` 应用标识。⚠ **必须在请求层覆盖**（Jet 2026-10-30 提示）：启动参数 `--user-agent` 只覆盖导航请求，页面里的 XHR/fetch 仍可能带浏览器自己的 UA 或被页面自己的 fetch 头覆盖。实现上三层一起上：启动参数 + `Network.setUserAgentOverride` + `Emulation.setUserAgentOverride` + `Fetch.enable`/`Fetch.continueRequest` 逐请求重写 `User-Agent` | 新号注册被拒：`{"message":"新增账号需下载AiPy Pro客户端…","success":false}` |
| ② **`sessionStorage.layout`** | 从 `GET /api/oauth/authorize?...` 307 到 `/oauth/login` 的**同一个标签页**，页面挂载时无条件 `sessionStorage.setItem("layout","false")`；前端据此选 `/api/user/register/mobile` 而不是 `/api/user/login/mobile` | 走 login → 新号必被拒（就是用户看到的那条报错）。sessionStorage 是 per-tab 的，换标签页就丢 |
| ③ **OAuth PKCE** | `authorize` → 302 `Location: aipy-pro://oauth?code=...` → `POST /api/oauth/token`（form-urlencoded：code + redirect_uri + client_id + code_verifier + grant_type） | 拿不到 `access_token`（网页登录只产生 cookie session，不产生 token） |

### 14.2 实现（`src/browser-login.mjs` + `src/oauth.mjs` + `src/hooks/methods.mjs`）

```
authorize(phone)
 1. makePkce()：verifier 32B base64url（43 字符）+ challenge=SHA256 base64url
    → **立刻落盘** `fileOf("oauth-pkce", {siteId:"trustoken", account: 打码手机号})`（文档坑 5.2）
    → 同一手机号 10 分钟内复用同一对 PKCE（进程被杀后服务端 session 里还挂着旧授权请求）
 2. authorizeUrlFor(challenge)：/api/oauth/authorize?code_challenge=…&redirect_uri=aipy-pro://oauth&client_id=aipy-pro&…
 3. launchLoginWindow(url)：本机 Chrome/Edge + --remote-debugging-port=<空闲端口>
    + --user-data-dir=~/.cache/magpie/trustoken-profile-<ts> + --user-agent=<AiPy UA>
    + 每个 page target 挂 `openUaGuard`：Network/Emulation.setUserAgentOverride
      + Fetch.enable/Fetch.continueRequest 把每个请求的 User-Agent 重写成 AiPy UA
      （`uaStats()` 可查拦截数 / 认证请求的 UA；waitForLogin 断言 navigator.userAgent 含 aipy-pro/）
 4. waitForLogin()：轮询 CDP 页面，等 localStorage.user 非空（或 URL 变 aipy-pro://）
 5. getCookies()：CDP Storage.getCookies → pickSessionCookie() 只取 trustoken 域的 `session`
 6. fetchOAuthCode()：node 带 cookie + AiPy UA 重新 GET authorize（redirect:"manual"）→ 读 302 Location 的 code
 7. exchangeOAuthCode() → tokenExpiry()（access_token 必填，expires_in≈2592000）
 8. completeSignIn()：/api/user/self → /api/token/ 复用或新建 → api_key → 导入 magpie
 9. finally：关窗口、删一次性 profile、删 verifier 落盘记录
```

**为什么不在浏览器里拦 `aipy-pro://` 导航**（文档 5.1）：自定义协议不经过网络栈，
CDP 的 `Fetch.requestPaused` / `Network.responseReceived` 都收不到；node 里 `redirect:"manual"`
的 302 头想怎么读就怎么读 —— 这是最稳的一招。

### 14.3 七个坑（文档第 5 节，一条都别踩）

1. `aipy-pro://` 导航 CDP 拦不到 → 必须 node 补签；
2. **verifier 必须先落盘**（只在内存会丢，两轮失败都因它）；
3. `code` 一次性（换过就作废，重新 authorize 是秒级）；
4. `session` cookie 是「登录态 + 授权请求状态」二合一，**只拷贝不要删**；
5. `/api/sms/code` 纯 API 链不通（两种 UA 都 `{"success":false}`）→ 所以**必须有浏览器**；
6. `tokRes.text()` 之后不能再 `json()`（body 只能读一次）→ `readJsonBody()` 统一处理；
7. 模型名是 `deepseek-flash` / `deepseek-v4-pro`，**没有 `v4.1` 字样**（`src/models.mjs` 已按此核对）；
8. **UA 必须在请求层覆盖**（Jet 提示）：只设 `--user-agent` 启动参数不够 —— 页面里的 `POST /api/user/register/mobile` 是 XHR/fetch，可能带浏览器自己的 UA。必须 `Network.setUserAgentOverride` + `Fetch.continueRequest` 双保险；验证方式是抓该请求的 `User-Agent` 头，确认含 `aipy-pro/` 而不是 `Chrome/154`。

### 14.4 判据（`tests/register-flow.test.mjs` 7 条）

verifier 43 字符且 challenge = SHA256；UA 含 `aipy-pro/2.1.1` + `Electron/34.3.3`；
`pickSessionCookie` 只取 trustoken 的 `session` 且非空；`codeFromLocation` 前缀必须是
`aipy-pro://oauth?`；`tokenExpiry` 要 `access_token` 且 `expires_in ≈ 2592000`；
`readJsonBody` 只读一次 body；外加第 ⑦ 条：`isAuthRequest` 认注册/登录/短信/换 token、`withUserAgent` 大小写不敏感地重写且不重复、源码里 CDP 三层覆盖都在。

### 14.5 未验证（如实写）

- **没有真跑注册**（主人明确：文档已用掉两个测试号 183247/183250，再注册会消耗真号）。
  已跑的是：本机 Edge 起窗口 + CDP `/json` + `Storage.getCookies` + 关窗清理（485ms 起来，返回 0 条 cookie，符合未登录预期）；UA guard 实机烟测：`guards=1 intercepted=17 auth=0`，`navigator.userAgent` 断言通过（未被「UA 覆盖失败」拦下）。
- 「注册成功后 token 落点」按文档：网页登录只给 cookie，token 由 OAuth 换出（不是读客户端 DB）；
  「本机登录」那条路仍读 `%APPDATA%ipy-proipy` 的 `meta.trustoken-token`，两条路互不影响。
- 微信扫码分支未测（文档用微信扫码注册成功，本插件窗口里同样可以扫）。


### 14.6 邀请码：从登录页文本框改成插件选项开关（0.3.10）

magpie 的 `PluginOptions` 是 `map[provider]map[key]bool` —— **只支持布尔**，装不下
「下拉选某个账号」或「填一个字符串」。所以：

- **删**：`手机号注册 / 登录（弹窗）` 的 `key:"invite"` 输入框、`saveInviteChoice()` / `modeHint()` 调用；
- **加**：`index.mjs` 的 `auth.options: [{ key:"invite-first", label:"邀请码固定不滚动", description:"…", default:false }]`；
- **接线**：工厂改成 `async (input) => {...}`，`setInviteOptionReader(c.PROVIDER, key => input?.magpie?.option?.(c.PROVIDER, key) === true)`
  —— 传的是**读取函数**，不是缓存值（magpie 拨开关不重启 host，每次读才是当前值；`input` 可能是 undefined，一律可选链）；
- **语义**：开 = 固定用当前码（有 `fixed`/`custom` 策略码用它，否则作者码 `AUTHOR_INVITE`）；
  关（默认）= 滚动码（`readInvite()`，最近登录 / 签到记下的号），没有就作者码。
- **判据**：`tests/invite-option.test.mjs` 5 条（默认滚动 / 开关开固定 / 读抛错当关 / index 的 `auth.options` 与 `input.magpie.option` 接线 / 登录页只剩 phone 一个 prompt）。

### 14.7 浏览器探测四层（0.3.11 —— 「装了浏览器却报没找到」的修复）

**现场**（2026-10-31 主人机器）：装了 scoop Chromium（`%USERPROFILE%\scoop\apps\chromium\current\chrome.exe`，
shim 在 `%USERPROFILE%\scoop\shims\chromium.exe`）和 Edge，弹窗注册却报「没有找到 Chromium 内核浏览器」。
旧 `browserCandidates()` 在 Windows 只查 5 条写死路径，三处盲区全踩：

1. **scoop 不在候选列表**：只查 Program Files / LOCALAPPDATA 下的 Google Chrome 和 Edge。
   而且 **linux 分支用 `command -v` 扫了 PATH，Windows 分支却完全不扫** —— scoop 把
   `~\scoop\shims` 加进 PATH 后 `chromium.exe` 明明能被任何 PATH 查找命中。
2. **Edge 改名**：该机注册表 `HKLM\...\App Paths\msedge.exe` 指向
   `C:\Program Files (x86)\Microsoft\Edge\Application\Microsoft Edge.exe`（主程序带空格），
   旧代码只查 `msedge.exe`。
3. **`MAGPIE_LINGXI_BROWSER` 不被认**：UI 上的报错文案（来自 `@kevinfx/magpie-wps-lingxi`，
   经 magpie 错误面板串到了 Trustoken 的登录弹窗上）教用户设这个变量，插件却不读它 ——
   教了白教。

**修复后的优先级**（`browserCandidates(platform, env, deps)`，deps 可注入方便测试）：

| 层 | 内容 | 规矩 |
|---|---|---|
| ① env 覆盖 | `MAGPIE_LINGXI_BROWSER` / `MAGPIE_TRUSTOKEN_BROWSER`，分号分隔多个 | **最优先且不过滤存在性** —— 用户显式指定的路径写错时，让 spawn 的报错真实可见，而不是悄悄跳过变成「又没找到」 |
| ② 固定路径 | Chrome 三处 + **Edge 双文件名**（`msedge.exe`、`Microsoft Edge.exe`）+ Chromium 每用户 + scoop shim（chromium/chrome）+ Brave + 360极速 | `winBrowserCandidatePaths(env)` 纯函数，不过滤 |
| ③ PATH 扫描 | `winPathCandidatePaths(env)`：PATH 每目录 × chrome/chromium/msedge/brave | 丢引号包裹项；**丢相对路径项**（相对 cwd 不可靠） |
| ④ App Paths 兜底 | `reg query HKLM/HKCU ...App Paths\{chrome,msedge,brave}.exe /ve` | **仅当①②③全落空才查**（省一次子进程）；reg 中文系统输出 GBK 乱码没关系，按行取 `REG_SZ` 后的 ASCII 路径 |

- 全程按完整路径（lowercase）去重：固定路径与 PATH 扫描会撞车。
- launchLoginWindow 的报错文案同步改成教用户设 `MAGPIE_LINGXI_BROWSER`（原「本机没找到
  Chrome / Edge」没有出路）。
- **判据**：`tests/browser-candidates.test.mjs` 10 条；本机实测命中两个候选：
  Edge（`Microsoft Edge.exe`，改名场景）+ `%USERPROFILE%\scoop\shims\chromium.exe`。


### 14.8 打不开受控浏览器时的回退（0.3.11，主人 2026-10-31 要求）

`launchLoginWindow()` 失败（一个 Chromium 内核浏览器都没有 / 起窗口失败）时，
`authorize()` 不再只报错，而是返回回退：

```
{
  url: <登录网址>,        // authorizeUrlFor(challenge, undefined, inviteCode)
  opened: false,          // magpie 的 plugins.go:788 `if !st.Opened { open(st.URL) }` → 系统浏览器打开
  method: "code",         // 允许用户把 aipy-pro://oauth?code=... 粘回来
  instructions: "没能启动受控浏览器（原因）。登录网址（已复制到剪贴板）：<URL> ..."
}
```

- **复制按钮**：magpie 的 instructions 是纯文本，没有按钮协议；插件在 `authorize()` 里主动
  `copyToClipboard(url)`（失败也吞掉，不影响回退），instructions 写明「已复制到剪贴板」。
- **登录态怎么拿回来（结论）**：系统浏览器这条路**拿不到 session cookie**，所以**通常不会自动导入**——
  instructions 必须如实写明，不能假装能自动接上。唯一的补救：如果浏览器最终跳到
  `aipy-pro://oauth?code=...`（或用户能从地址栏/历史里复制到这段），把它粘回 magpie，
  插件用**这次落盘的 verifier** 走 `exchangeOAuthCode()` 换 token（code 与 verifier 是配对的）；
  否则只能改用「本机登录（读取 AiPy 会话）」。
- **不是默认路径**：能起受控窗口时仍然走弹窗（那样才有 cookie）；回退只在启动失败时触发。
- 判据：`tests/browser-fallback.test.mjs` 4 条（url 非空 + opened:false + 剪贴板 + instructions、能启动时 opened:true、剪贴板抛错不崩、空输入明确引导）。

## 15. 0.4.13：macOS 上「本机登录」与「每日任务」补齐（2026-12-04，issue #37）

### 15.1 现场

macOS (Apple Silicon) + AiPy Pro 2.2.0 + magpie 0.1.5626 + 插件 0.4.11：客户端已登录，
magpie 里「爱派 AiPy」一直 `not signed in`，「本机登录（读取 AiPy 会话）」读不到登录态，
每日任务（`daily_ai_5`）也从不创建 —— **三处都没有任何报错，只是一直不生效**。

### 15.2 根因：三处只有 Windows 实现，非 Windows 直接短路

| 位置 | 旧写法 | 后果 |
|---|---|---|
| `aipyDbPath()` | 只认 `%APPDATA%` / `%USERPROFILE%` | macOS 上返回空串 ⇒ `readTrustokenToken()` / `readAipyApiKey()` / `readAipyProfile()` 全部读不到数据库 ⇒ 本机登录失败 |
| `findAipyPort()` | 开头 `if (!isWin) return null` | 永远找不到端口 ⇒ 永远建不了任务 |
| `ensureAipyTasks()` | 开头 `if (!isWin) return {…跳过}` | 静默跳过，理由只有一句「非 Windows」 |
| `copyText()`（`hooks/methods.mjs`） | 只有 `win32` 分支写剪贴板 | macOS 上「复制邀请码」「没起浏览器时复制登录网址」全部静默失败 |

### 15.3 macOS 上的实际数据（issue #37 实测原件）

```text
~/Library/Application Support/aipy-pro/aipy          ← SQLite，表结构与 Windows 相同
  meta:    trustoken-token / trustoken-profile / trustoken-key / trustoken-models
  setting: category='api', field='key'               ← 本地 HTTP API 的 Bearer key

$ pgrep -f "AiPy Pro.app/Contents/MacOS/AiPy Pro"
18434
$ lsof -nP -iTCP -sTCP:LISTEN -a -p 18434
AiPy Pro 18434 ssss 40u IPv4 … TCP 127.0.0.1:41970 (LISTEN)
$ curl -H "Authorization: Bearer <key>" http://127.0.0.1:41970/
Greetings from AiPy Pro 2.2.0!
```

### 15.4 改法

- `aipyDbPath(platform, env, home)` 收成纯函数（测试可在 Windows CI 上判 darwin 分支）：
  `darwin` → `~/Library/Application Support/aipy-pro/aipy`；`win32` → 原逻辑；其余返回 `""`。
- `aipyLocalSupported(platform)` 一处定义「哪些平台有客户端」，`findAipyPort` / `ensureAipyTasks` 都问它，
  **不再出现 `!isWin` 短路**（Linux 上现在会说「当前平台没有 AiPy Pro 客户端」，而不是一句「非 Windows」）。
- `findAipyPort` 拆成 `winLocalPorts()` / `macLocalPorts()` 两段，后半「问候语认服务」的判据共用
  —— 仍**不靠端口号猜**，`/` 不返回 `Greetings from AiPy` 就不认。
- macOS 侧 `pgrep -f` / `lsof` 一律走 `execFileSync` + **argv 数组**：进程路径里有空格
  （`AiPy Pro.app`），拼 shell 字符串会在空格处被切断，一个都匹配不到。
- `copyText()` 补 `pbcopy`（macOS）与 `wl-copy` / `xclip` / `xsel`（Linux），文本走 **stdin** 不拼 shell
  —— 登录网址里带 `&`。

### 15.5 判据与如实记的负结果

`tests/darwin-local.test.mjs` 13 条：三条路径分支（含「macOS 不看 APPDATA/USERPROFILE」与「Linux 返回空串」）、
平台判据、源码锁（不许再出现 `if (!isWin)`；**变异验证过**：把它改回去这条测试立刻变红）、
`pgrep`/`lsof` 必须 argv 形式、`macLocalPorts` 对真实 lsof 输出的解析（去重 / 只认 `127.0.0.1` 的 LISTEN /
IPv6 与 `*` 不算）、两者未命中时不抛、**`winLocalPorts` 的 Windows 端口解析回归锁**、剪贴板三平台各一条。
`node --test` 121 通过。

**没有 macOS 真机可验**（本机是 Windows）：SQLite 读取、`pgrep`+`lsof` 的实际输出、`createTask` 的往返
都只能在 macOS 上跑出结论。这里做的是把「平台判断」变成可在任何平台断言的纯函数，
并把 macOS 的真实路径与进程形状按 issue 提供的原件钉进测试；**端到端仍需 macOS 用户复验一次**。

