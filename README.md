# WorkBuddy 每日签到（GitHub Actions 版）

每天在 **GitHub Actions** 里自动签到一次，领每日 token，**不依赖你自己的电脑开机**。

- 跑法：`.github/workflows/checkin.yml`，每天 **01:30 UTC = 09:30 北京时间**，也能在 Actions 页面手动触发
- 凭据：一个 `access token`，存在仓库 secret `WB_TOKEN` 里，有效期约 **28 天**
- 判定：`code=0` 签到成功，`code=10001` 今天已经签过（按成功处理），`HTTP 401` 凭据失效

接口是从 WorkBuddy 桌面客户端里确认过的（签到入口在客户端，网页版没有）：

```
POST https://copilot.tencent.com/v2/billing/meter/daily-checkin
Authorization: Bearer <token>
X-User-Id: <token 里的 sub>
User-Agent: WorkBuddy
Content-Type: application/json

{}
```

签到本身是纯 HTTP，不需要客户端、不需要抓包、不需要浏览器。所以它天然适合丢进 Actions。

---

## 三步用起来

**1）把仓库准备好**

代码已经在仓库里，workflow 也开了。public / private 都可以；private 仓库注意 Actions 免费额度（这个任务一次跑十几秒，基本忽略不计）。

**2）本地导出一次 token**

```bash
npm install
npm run token          # 想顺便验证 token 真能用：npm run token -- --verify
```

它会借本机已登录的 WorkBuddy 客户端解出 token，打印账号、到期时间，以及一段 `eyJ...`。输出长这样：

```
WorkBuddy 凭据导出
  账号      某某 · 11145ee5-854a-4e8d-8cf8-12d30c33de5d
  token 到期 2026/12/14 09:22:43（还剩 27 天）
  接口校验  HTTP 200 · code=0 · 今日已签到=true · 连续 18 天 · 累计 1800
```

> 为什么不能在本机自动生成到 GitHub？token 在客户端里是 AES-256-GCM 加密的，密钥在客户端的原生存储里，只有客户端自己能解。这一步只能在本机做，一次 30 秒。

**3）把 token 填进 secret**

仓库 → **Settings → Secrets and variables → Actions → New repository secret**

- Name：`WB_TOKEN`
- Secret：粘上面那整段 token（**不要**带 `Bearer ` 前缀）

然后 Actions → 左边选「WorkBuddy 每日签到」→ **Run workflow**，跑一次看结果。之后就不用管了，每天自动跑。

---

## 凭据怎么续（唯一需要手动的地方）

token 有效 28 天。到期后 workflow 会失败，并在日志里用 `::error::` 标出来：

```
::error::登录凭据失效（token 过期或被踢）。本地跑 npm run token 重新导出，更新 secret WB_TOKEN 即可，代码不用改
```

处理：再跑一次 `npm run token`，把新 token 覆盖进 `WB_TOKEN`。**一个月一次，两分钟。**

为什么不自动续期：access token 是 Keycloak 离线令牌，续期要走客户端内部的 `/v2/*/auth/token/refresh` 路由，我们试遍了三个域名的各种前缀都是 `404 Route Not Found`，直连 Keycloak 客户端又被 `unauthorized_client` 拒掉（需要客户端密钥）。硬做只能靠逆向客户端，成本高、还容易把本机登录态踢下线，所以选择「28 天手动换一次」这个笨但稳的方案。

想第一时间知道过期，就在 Actions 里打开通知（默认失败会发邮件）；也可以在 `config.actions.yaml` 里加 `notify` 段推送到微信/Telegram，见下文。

---

## 本地跑（调试用）

同一份配置在本地也能跑，Actions 和本地行为完全一致：

```bash
# Windows PowerShell
$env:WB_TOKEN = "eyJ..."
npm run checkin -- --config config.actions.yaml

# macOS / Linux
WB_TOKEN="eyJ..." npm run checkin -- --config config.actions.yaml
```

常用参数：

```bash
npm run checkin -- --config config.actions.yaml --dry-run          # 只打印请求（token 已脱敏）
npm run checkin -- --config config.actions.yaml --print-response   # 打印接口原始返回
npm run doctor  -- --config config.actions.yaml                    # 体检：凭据类型、请求头、判定规则
npm run history -- --limit 20                                      # 最近记录
```

退出码：`0` 成功 / 已签到，`1` 失败，`2` 凭据失效或配置错误。

---

## 推送（可选）

`config.actions.yaml` 里加 `notify` 段，跑完顺手推送；某个渠道失败只告警，不影响签到结果。

```yaml
notify:
  wecom: "${WECOM_WEBHOOK}"     # 企业微信机器人
  serverchan: "${SC_KEY}"       # Server酱 SendKey
  bark: "https://api.day.app/你的key"
  telegram:
    token: "${TG_BOT_TOKEN}"
    chat_id: "${TG_CHAT_ID}"
```

`${VAR}` 会从环境变量读；在 Actions 里就把 `WECOM_WEBHOOK` 之类也加成 secret，然后在 workflow 的「签到」步骤里补上 `env:`。

---

## 命令一览

| 命令 | 作用 |
| --- | --- |
| `npm run token` | 从本机客户端导出 token（`-- --verify` 顺便校验，`-- --clip` 复制到剪贴板，`-- --out token.txt` 写文件） |
| `npm run checkin -- --config config.actions.yaml` | 签到 |
| `npm run checkin -- ... --dry-run` | 只打印请求，不发 |
| `npm run checkin -- ... --print-response` | 打印接口原始返回 |
| `npm run checkin -- ... --if-needed` | 今天已成功过就跳过 |
| `npm run doctor -- --config config.actions.yaml` | 配置体检（加 `--print-response` 会发真实请求） |
| `npm run history -- --limit 20` | 看最近记录 |
| `npm run capture -- --from-curl curl.txt` | 抓包生成配置（换接口时用） |
| `npm test` | 单元测试（26 个，含 mock 服务端到端） |
| `npm run typecheck` | 类型检查 |

---

## 目录结构

```
src/
  cli.ts       命令入口（checkin / capture / doctor / history）
  config.ts    配置加载、${VAR} 替换、凭据校验、从 JWT 取 uid
  checkin.ts   签到请求 + 结果判定（成功 / 已签到 / 失效 / 失败）
  http.ts      fetch 封装：超时、重试、Set-Cookie
  curl.ts      cURL 解析（bash / Windows cmd 两种格式）
  capture.ts   cURL → config.yaml
  notify.ts    推送渠道
  history.ts   JSONL 记录 + 当日状态
scripts/
  export-token.mjs  从本机客户端解出 token（AES-256-GCM 信封，走客户端原生存储）
tests/              单元测试 + mock 接口端到端
.github/workflows/checkin.yml
config.actions.yaml Actions 用配置（不含密钥）
config.example.yaml 通用模板（Cookie 方案）
```

运行时产物：`data/history.jsonl`（每次一行）、`data/state.json`（当天状态）；Actions 里作为 artifact `checkin-history` 上传，保留 30 天。

---

## 常见问题

**workflow 红了，怎么办？**
先看日志里的 `::error::` 那行：

| 报错 | 原因 | 处理 |
| --- | --- | --- |
| 缺少 repository secret WB_TOKEN | 没设 secret 或名字拼错 | 按上面第 3 步补上 |
| 登录凭据失效（token 过期或被踢） | token 到期，或在别处重新登录过 | `npm run token` 重新导出，更新 secret |
| 签到失败，退出码 1 | 接口返回了没见过的结构 | `--print-response` 看返回，必要时改 `expect` |

**定时不准？**
GitHub 的 schedule 是 best-effort，高峰期会延迟 5～30 分钟，甚至偶尔跳过某次。签到接口本身有「今天已签过 → 10001」判定，所以晚一点、重复跑都不会出错。

**private 仓库的 Actions 会停吗？**
public 仓库的 schedule 在 60 天无提交后会自动停用；private 仓库不受这条限制。停用了就在 Actions 页面点 **Enable workflow**。

**想改签到时间？**
改 `.github/workflows/checkin.yml` 里的 cron，注意 cron 是 UTC：`30 1 * * *` = 09:30 北京时间。别设在 00:00 附近，日期边界容易和客户端自己算的「今天」对不上。

**会不会被判风控？**
一天一次、固定时间、请求头和客户端一致，特征和正常使用没区别。别多账号刷同一接口，那是薅羊毛，本项目不提供也不会加。

**能和本机那份 Python 定时任务同时跑吗？**
能，但没必要。两边都跑只会让日志各记一次交集；建议只留 Actions 这一份，把本机的 `WorkBuddyAutoSignin` 任务停掉，少一个要维护的东西。

**想跑多个账号？**
当前只支持单账号。真要多个，复制一份 `config.actions.yaml` 和 workflow，用不同的 `--config` 和 secret 即可，但先确认这符合服务条款。

---

## 换个接口也能用

签到接口如果变了，不用改代码，重新抓一条 cURL 就行：

```bash
npm run capture -- --from-curl curl.txt   # 生成 config.yaml
npm run doctor -- --print-response        # 看原始返回，确认 expect 段
```

Cookie 方案（旧版）也还留着：把 Cookie 写进 `account.cookie`，或用 `cookie: "${WB_COOKIE}"` + secret `WB_COOKIE`，workflow 里换 `--config config.yaml` 即可。

---

## 和 traesignup 的差别

| | 本仓库（workbuddySignUp） | traesignup |
| --- | --- | --- |
| 平台 | WorkBuddy | TraeCode |
| 语言 | TypeScript（Node 20） | Python 3 |
| 凭据 | 本机导出的 access token，放 secret `WB_TOKEN`（28 天换一次） | 网站 Cookie 换 JWT，走 secret |
| 判定 | `expect` 段可配（成功 / 已签到 / 失效） | 脚本内写死 |
| 跑法 | GitHub Actions（本地只用来导出 token） | GitHub Actions |

共同点：都只动自己账号的一天一次签到，不碰验证码、签名和风控。

---

## 安全与合规

- `config.yaml`、`token.txt`、`data/` 都在 `.gitignore` 里；token 等同于登录态，别提交、别截图外发。
- token 泄露后别人能直接读你账号的 billing 信息；发现泄露就在 WorkBuddy 里退出所有设备重新登录（token 随之失效）。
- 本项目只自动化「你自己的账号每天点一次签到」。批量注册、绕过风控、多账号刷额度不在范围内，也不建议做——违反服务条款可能导致封号。
- 接口可能随时变更，脚本失效是常态：先用 `--print-response` 看返回，再改 `expect` 段。
