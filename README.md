# WorkBuddy 每日签到领取 token

每天定时把你自己的 WorkBuddy **签到**请求重放一次，领当天的 token/积分，并把结果记到本地、推到手机。

- 纯 Node.js + TypeScript，不依赖浏览器，也不破解验证码/签名
- 接口地址、请求头、请求体、结果判定规则全部写在 `config.yaml`，接口一变只改配置
- 抓一次 cURL，粘进去就自动生成配置，不用手写 JSON
- 支持 GitHub Actions 定时（每天 09:30 北京时间）或本机计划任务
- 支持企业微信 / Server酱 / Bark / Telegram 推送

> 姊妹项目 `923149572/traesignup` 是 TraeCode 版的同类工具；本仓库是独立实现，没有照抄它的代码，取数方式也不一样（那里是 Cookie 换 JWT，这里是重放你自己的签到请求）。另外：**签到接口是 WorkBuddy 的内部接口，本项目不能凭空知道它**，所以第一步的抓包是必须的——文档里把步骤写到了可以直接照做的程度。

---

## ⚠️ 先确认：签到入口在客户端，不在网页

网页版 `www.workbuddy.cn` **没有**签到按钮，所以在网页里找是找不到的。签到在**桌面客户端**：

> 客户端**左下角头像** → **「领取今日礼包」**（即「Buddy 加油站」，每天约 100 通用积分，连签满 7 天另有档期奖励）

同一层级的其它积分入口（都不在「成长计划」任务页里）：

| 入口 | 位置 | 频率 |
| --- | --- | --- |
| Buddy 加油站签到 | 客户端左下角头像 → 领取今日礼包 | 每天 ~100 积分 |
| 连登活动 | 成长计划里的活跃打卡 | 每天一次对话 |
| 派猫猫旅行 | 个人中心 → Buddy 形象页 → 派猫猫去旅行 | 每天可派 |
| 每月免费额度 | 套餐用量页，每月 1 号自动到账 | 每月 500 积分 |
| 新人礼包 / 邀请 / 社区发文 | 个人中心、活动页 | 一次性 / 按人头 / 按篇 |

**签到是活动制**，可能随时改规则或下线，以客户端当期显示为准。

### 接口长什么样（已从桌面端确认）

```
POST {endpoint}/v2/billing/meter/checkin-activity-status   查询签到状态
POST {endpoint}/v2/billing/meter/daily-checkin             领取今日积分
```

- `endpoint` 默认 `https://copilot.tencent.com`，写在凭据文件的 `auth.endpoint` 里
- 鉴权：`Authorization: Bearer <accessToken>` + `X-User-Id: <uid>`，`User-Agent: WorkBuddy`
- 成功返回含 `credit`（如 `{"credit":100}`）；已签过返回 `null` 或 `HTTP 400 {"code":10001,"msg":"今天已签到，请明天再来"}`；登录失效是 `HTTP 401`

**但 token 不是明文**：它存在 `%LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\workbuddy-desktop.info` 里，形如 `{"$wbEncrypted":1,"envelope":"..."}`，是 AES-GCM 信封，解密要调用客户端自己的 Electron 绑定。所以「只靠浏览器抓包」是拿不到可长期复用的凭据的——抓包只适合重放一次。

### 如果你只想每天自动领，别自己写

现成的 MIT 项目 [88lin/workbuddy-auto-signin](https://github.com/88lin/workbuddy-auto-signin) 已经把这件事做完了：Python 单文件、直接读本机客户端登录态、幂等（先查状态未签才领）、覆盖签到 + 成长中心（旅行礼物、任务奖励、补登、兑换、抽奖），Windows 下一条命令装系统计划任务（`pythonw.exe` 静默、零 Token）。

> GitHub 打不开时可以从 CDN 取：
> `https://cdn.jsdelivr.net/gh/88lin/workbuddy-auto-signin@main/signin.py`
> 用法：`python signin.py auto`（签到+成长中心）、`python signin.py doctor`（离线自检）。

本仓库的定位因此调整为：**当你要把签到跑在 GitHub Actions / 服务器上，或者接口变了需要手工重放一次**时用它。日常本机自动化，用上面那个项目更省事。

---

## 它怎么工作

```
你抓的一次请求  →  config.yaml  →  每天定时重放  →  解析返回  →  记录 + 推送
```

签到请求里真正起作用的是 **Cookie（登录态）** 和接口需要的几个参数。脚本做的事就是拿同样的 Cookie、同样的请求头发同一个请求，然后看返回里的状态码判断成功/已签到/登录失效。

**它不做什么**：不模拟登录、不处理短信验证码、不注册新账号、不绕过风控。只重放你自己账号的一次请求。

---

## 快速开始

```bash
git clone <你的仓库地址>
cd workbuddySignUp
npm install

# 1. 抓一次签到请求，存成 curl.txt（见下一节）
# 2. 生成配置
npm run capture -- --from-curl curl.txt

# 3. 体检 + 试跑
npm run doctor
npm run checkin -- --dry-run
npm run checkin
```

看到 `✔ 签到成功` 就说明通了。之后把它挂到定时任务上即可。

---

## 第一步：抓到签到请求（关键步骤）

目标只有一个：拿到一条 **POST 请求**，它带着 `Cookie`，并且**响应里能看到「签到成功 / 已签到 / +N 积分」**。

### 情况 A：网页版（Chrome / Edge，最省事）

1. 浏览器登录 WorkBuddy，进入有「签到 / 每日领取」的页面（个人中心、活动页、额度页通常都有入口）。
2. 按 `F12` 打开开发者工具 → 切到 **Network（网络）** 面板。
3. 勾上 **Preserve log**，筛选器选 **Fetch/XHR**，点一下垃圾桶图标清空。
4. 回到页面，**点一次签到按钮**（如果今天已经签过，页面一般也会发一次「查询/领取」请求，同样可用）。
5. 在请求列表里逐条点开找：**Headers → Request Method 是 POST**，**Response 里含「签到」「领取」「积分」「token」字样**。
   - 找错很正常，多点几次签到 / 刷新页面，看哪条请求的响应在变化。
6. 右键这条请求 → **Copy** → **Copy as cURL (bash)**
   - 如果只有 `Copy as cURL (cmd)` 也可以，脚本两种格式都认。
7. 打开记事本，粘贴，保存成项目根目录的 `curl.txt`。

**自检**：`curl.txt` 里必须出现 `cookie:` 或者 `-b '...'`。没有 Cookie 的请求重放必然未登录。

> 贴进记事本前建议把 Cookie 里的值扫一眼：`wb_token=...`、`uid=...` 这类就是登录凭证，**等同于密码**，别发到群里、别提交到 git。

### 情况 B：WorkBuddy 桌面客户端（Electron）

客户端是 Electron 套壳，两种办法：

**B1. 客户端自带 DevTools（先试这个）**

1. 客户端里打开签到页。
2. 按 `Ctrl + Shift + I`（部分版本是 `Ctrl + Alt + I` 或 `F12`）。
3. 弹出 DevTools 后，操作同「情况 A」的 2～7 步。

**B2. 用系统代理抓（B1 没反应时）**

1. 装 [mitmproxy](https://mitmproxy.org/)（命令行，`mitmproxy` 或 `mitmweb` 都行）或 Fiddler / Charles。
2. 启动抓包，把它设成系统代理（mitmproxy 默认 `127.0.0.1:8080`）。
3. 首次需要安装它的根证书（mitmproxy：浏览器访问 `http://mitm.it` 下载安装并信任）。
4. 在客户端里点签到，在抓包列表里找到那条请求。
5. mitmproxy 里选中请求按 `e` 导出、或直接看 `curl` 形式的请求；Fiddler 右键 → Copy → Copy as cURL。

抓完记得**把系统代理关掉**，否则客户端可能连不上网。

### 情况 C：手机 App

1. 手机 Wi-Fi 代理指向电脑上的 mitmproxy/Stream，装并信任证书。
2. App 里点签到，找到请求。
3. 能导出 cURL 最好；不能的话，手工抄三样东西到 `config.yaml`：**URL**、**请求头（尤其 Cookie）**、**请求体**。

### 抓不到怎么办

- 请求是 **gRPC / 二进制**、或者带**客户端签名**（参数里有一串随请求变化的 `sign`/`nonce`）：本方案不适用，硬做要逆向、成本高且容易触发风控，不建议。
- 请求列表里全是 `OPTIONS` 或静态资源：筛 `Fetch/XHR`，并在点签到**之前**就开始录制。
- Cookie 拿不到：先在浏览器登录，`F12 → Application → Cookies` 里按域名找，通常 `wb_token` / `session` 一类就是。

---

## 第二步：生成配置

```bash
npm run capture -- --from-curl curl.txt
```

会自动写出 `config.yaml`（已加进 `.gitignore`，不会被提交）：

```yaml
account:
  name: 我的 WorkBuddy
  cookie: wb_uid=123456; wb_token=...      # 从 cURL 里带过来的
request:
  method: POST
  url: https://.../api/xxx/checkin
  headers:
    accept: application/json
    content-type: application/json
    origin: https://www.workbuddy.cn
    referer: https://www.workbuddy.cn/
  body: '{"channel":"web"}'
expect:
  success_values: [0, 200, success, ok]
  already_values: [1001, 40001]
  auth_expired_values: [401, 403]
```

几个常用参数：

| 参数 | 作用 |
| --- | --- |
| `--from-curl <文件>` | 读取 cURL；`-` 表示从标准输入读（`Get-Clipboard \| npm run capture -- --from-curl -`） |
| `--out <文件>` | 输出路径，默认 `config.yaml` |
| `--name <名字>` | 账号显示名，推送和日志里用 |
| `--force` | 覆盖已存在的配置 |

---

## 第三步：体检 + 试跑

```bash
npm run doctor                    # 打印脱敏后的配置，检查 Cookie/URL 是否齐全
npm run checkin -- --dry-run      # 只打印将要发出的请求，不发出去
npm run checkin                   # 正式签到
```

正常输出：

```
[2026-10-30 09:30:01] WorkBuddy 每日签到 · 我的 WorkBuddy · 2026-10-30
[2026-10-30 09:30:01] ✔ 签到成功  HTTP 200 · code=0 · 412ms
[2026-10-30 09:30:01]   奖励：500 积分（reward）
[2026-10-30 09:30:01]   返回：签到成功
```

### 返回结构和默认假设不一样时

不同接口的字段名不同，脚本会自动探测 `code / errcode / ret / status / data.code`，以及 `msg / message`、含 `reward|point|token|credit|balance` 的字段。

如果判定不对，先看原始返回：

```bash
npm run doctor -- --print-response    # 注意：这会真的发一次请求，等于把今天签到做掉
```

然后只改 `config.yaml` 的 `expect`，不用改代码：

```yaml
expect:
  code_path: "data.status"        # 状态码在哪个字段
  success_values: [0]             # 什么值算成功
  already_values: [1001, 40001]   # 什么值算“今天签过了”（按成功处理）
  auth_expired_values: [401, 403] # 什么值算登录失效（触发提醒换 Cookie）
  message_path: "msg"
  reward_path: "data.reward"      # 想展示奖励就填，不填会自动找
```

---

## 第四步：定时运行

### GitHub Actions（推荐）

仓库里已经带 `.github/workflows/checkin.yml`，每天 **01:30 UTC = 09:30 北京时间** 跑一次，也可以手动触发。

1. 把整个项目推到你的 GitHub 仓库。
2. 打开 **Settings → Secrets and variables → Actions → New repository secret**。
3. Name 填 `WB_CONFIG_YAML`，Value 直接粘贴**整个 `config.yaml` 的内容**（多行没关系）。
4. Actions 页面点 **Run workflow** 试一次。

说明：

- 配置（含 Cookie）只存在 secret 里，不会进 git；每次跑之前写回 `config.yaml`。
- 想换时间就改 cron，注意 **cron 用的是 UTC**：`30 0 * * *` = 08:30，`30 2 * * *` = 10:30。
- 每次运行的记录会作为 artifact `checkin-history` 上传，Actions 里能直接下载。

### 本机 Windows 计划任务

```powershell
# 每天 09:30，静默跑一次
$action  = New-ScheduledTaskAction -Execute "node" `
  -Argument "$PWD\node_modules\tsx\dist\cli.mjs $PWD\src\cli.ts checkin" `
  -WorkingDirectory $PWD
$trigger = New-ScheduledTaskTrigger -Daily -At 09:30
Register-ScheduledTask -TaskName "WorkBuddyCheckin" -Action $action -Trigger $trigger -Description "WorkBuddy 每日签到"
```

### 本机 cron（macOS / Linux，服务器）

```cron
30 9 * * * cd /path/to/workbuddySignUp && /usr/bin/npm run checkin >> data/cron.log 2>&1
```

---

## 推送（可选）

在 `config.yaml` 里加 `notify` 段，跑完自动推送；某个渠道失败只会告警，不影响签到结果。

```yaml
notify:
  wecom: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxx"
  serverchan: "SCTxxxxxxxx"            # Server酱 SendKey
  bark: "https://api.day.app/你的key"
  telegram:
    token: "${TG_BOT_TOKEN}"
    chat_id: "${TG_CHAT_ID}"
```

`${VAR}` 会从环境变量读，所以 Actions 里也可以把 Token 放 secret，配置文件里只写占位符：

```yaml
notify:
  serverchan: "${SC_KEY}"
```

---

## 命令一览

| 命令 | 作用 |
| --- | --- |
| `npm run checkin` | 签到 |
| `npm run checkin -- --dry-run` | 只打印请求 |
| `npm run checkin -- --print-response` | 打印接口原始返回 |
| `npm run checkin -- --if-needed` | 今天已成功过就跳过 |
| `npm run checkin -- --no-notify` | 本次不推送 |
| `npm run capture -- --from-curl curl.txt` | cURL → 配置 |
| `npm run doctor` | 配置体检（`--print-response` 会发真实请求） |
| `npm run history -- --limit 20` | 看最近记录 |
| `npm test` | 跑单元测试（18 个，含 mock 服务端到端） |

退出码：`0` 成功/已签到，`1` 失败，`2` 登录失效或配置错误。Actions 里非 0 会标红，方便发现 Cookie 过期。

---

## 目录结构

```
src/
  cli.ts       命令入口（checkin / capture / doctor / history）
  config.ts    配置加载、环境变量替换、校验
  curl.ts      cURL 解析（bash / Windows cmd 两种格式）
  capture.ts   cURL → config.yaml
  checkin.ts   签到请求 + 结果判定
  http.ts      fetch 封装：超时、重试、Set-Cookie
  notify.ts    推送渠道
  history.ts   JSONL 记录 + 当日状态
tests/         单元测试 + mock 接口端到端
.github/workflows/checkin.yml
config.example.yaml
```

运行时产物：`data/history.jsonl`（每次结果一行）、`data/state.json`（当天状态）。

---

## 常见问题

**Cookie 过期了怎么办？**
返回 `登录态失效`（退出码 2）就是过期。重新登录，按第一步重抓一次，`npm run capture -- --from-curl curl.txt --force` 覆盖即可；Actions 用户则更新 `WB_CONFIG_YAML` secret。Cookie 一般能撑几周，具体看服务端策略。

**签到成功但额度没涨？**
接口可能只是「记录签到」，实际发放要看另一个活动接口或次日生效。`npm run checkin -- --print-response` 对比返回里的 `reward/balance` 字段，必要时改 `reward_path`。

**会不会被判风控？**
一天一次、固定时间、和浏览器同源的请求头，特征接近正常使用。但**别用同一个 Cookie 高频重放**，也别多账号刷同一接口——那属于薅羊毛，容易封号，本项目也不提供多账号批量。

**Actions 里能用但本地不行？**
看 `npm run doctor` 的 Cookie 是否被截断（YAML 里有多行 Cookie 时注意缩进），以及本机是否能连该域名。

**想跑多个账号？**
当前版本只支持单账号（配置里就一份 `account`）。真要多个，复制一份配置和一份工作流、用不同的 `--config` 和 secret 即可，但请先确认这符合服务条款。

---

## 附：登录失效提醒（本机已装）

自动签到最怕的是「登录悄悄过期，连续几天静默失败」。所以在定时任务外面套了一层 wrapper：

- 位置：`%USERPROFILE%\workbuddy-auto-signin\watch.ps1`（与 `signin.py` 同目录）
- 两个计划任务 `WorkBuddyAutoSignin` / `WorkBuddyGrowthPoll` 现在都调用它：
  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File watch.ps1 -Mode signin
  ```
  由 wrapper 再以 `pythonw.exe signin.py silent` / `silent-poll` 调起签到，并解析本次新增的日志行。

**判定条件**：`result` ∈ `NO_AUTH / NO_SESSION / AUTH_ERROR / AUTH_REJECTED`，或 `report` 命中 `401 / 登录 / 凭据`。

**提醒动作**：

| 动作 | 说明 |
| --- | --- |
| 右上角置顶弹窗 | 「WorkBuddy 登录已失效」，含「打开 WorkBuddy」「知道了」两个按钮，60 秒自动关闭 |
| 桌面提醒文件 | `桌面\WorkBuddy-需要重新登录.txt`，写明恢复步骤；**下次签到成功会自动删除** |
| 退出码 | 异常时返回 1，任务计划程序里能看到失败记录 |
| 去重 | 登录失效 6 小时内只弹一次；其它异常 24 小时一次（避免 6 次轮询刷屏） |

**注意**：弹窗只在「用户已登录的桌面会话」显示；机器锁屏时要等解锁才看到，桌面提醒文件是兜底。日志在 `watch.log`，每次运行一行，含结果码、退出码、是否提醒。

**重建任务**（换机器或改路径时）：

```powershell
$dir = "$env:USERPROFILE\workbuddy-auto-signin"
$ps  = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$base = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $dir + '\watch.ps1"'
Set-ScheduledTask -TaskName 'WorkBuddyAutoSignin' -Action (New-ScheduledTaskAction -Execute $ps -Argument ($base + ' -Mode signin')) | Out-Null
Set-ScheduledTask -TaskName 'WorkBuddyGrowthPoll' -Action (New-ScheduledTaskAction -Execute $ps -Argument ($base + ' -Mode poll'))   | Out-Null
```

> 坑：`-WindowStyle Hidden` 必须是 **powershell 的参数**。如果改用 `Start-Process ... -WindowStyle Hidden` 启动，Windows 会把进程的**第一个窗口**也隐藏，弹窗就永远看不见了。

---

## 和 traesignup 的差别

| | 本仓库（workbuddySignUp） | traesignup |
| --- | --- | --- |
| 平台 | WorkBuddy | TraeCode |
| 语言 | TypeScript（Node 20） | Python 3 |
| 凭据 | 自己抓的 cURL 原样重放，配置在 `config.yaml` | 网站 Cookie 换 JWT，走 secret |
| 判定 | `expect` 段可配（成功 / 已签到 / 失效） | 脚本内写死 |
| 跑法 | GitHub Actions 或本机计划任务 | GitHub Actions |

共同点：都只动自己账号的一天一次签到，不碰验证码、签名和风控。

---

## 安全与合规
- `config.yaml`、`data/` 已在 `.gitignore`，Cookie 不要提交、不要截图外发。
- Cookie 等同于账号密码，泄露后别人能直接操作你的账号；发现泄露请立刻在 WorkBuddy 里退出所有设备重新登录。
- 本项目只自动化「你自己的账号每天点一次签到」这件事。批量注册、绕过风控、多账号刷额度不在范围内，也不建议做——违反服务条款可能导致封号。
- 接口可能随时变更，脚本失效是常态：先用 `doctor --print-response` 看返回，再改 `expect`。
