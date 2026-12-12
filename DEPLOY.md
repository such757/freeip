# Cloudflare 部署详细说明

本仓库产出的订阅文件放在 `output/`，需要一层网关才能做到：**固定域名、国内可直连、私有仓库不暴露、客户端拿到正确的内容类型**。这里给三套部署方式，按推荐顺序排。

- 方式 A：Wrangler 命令行（最快，5 分钟）
- 方式 B：Dashboard 网页拖粘贴（不装任何工具）
- 方式 C：GitHub Actions 自动部署（改代码即上线）

三种方式部署的都是同一个 Worker：`worker/src/index.js`。

---

## 先决条件

| 项目 | 要求 |
| --- | --- |
| Cloudflare 账号 | 免费版即可，Workers 每天 10 万次请求够用 |
| Node.js | ≥ 18（方式 A、C 需要） |
| GitHub Token | 仅**私有仓库**需要，权限勾 `repo` |

公开仓库不需要 Token，Worker 直接匿名读 raw。

---

## 方式 A：Wrangler 命令行

```bash
cd worker
npm install -g wrangler      # 只需一次
wrangler login               # 浏览器点 Allow
wrangler deploy
```

部署成功会打印：

```
Published freeip-gateway (0.85 sec)
  https://freeip-gateway.<你的子域>.workers.dev
```

打开这个地址应该看到订阅面板。验证三条：

```bash
curl -I https://freeip-gateway.<你的子域>.workers.dev/clash.yaml
# 期望：200，content-type: text/yaml

curl -s https://freeip-gateway.<你的子域>.workers.dev/health
# 期望：{"ok":true,"service":"freeip-gateway",...}
```

私有仓库补一条：

```bash
wrangler secret put GH_TOKEN
# 粘贴 ghp_xxx，回车
```

**改完 vars 一定要重新 `wrangler deploy`**，Dashboard 上改的变量对已经部署的版本不生效，除非点一次 Deploy。

---

## 方式 B：Cloudflare Dashboard

1. 打开 <https://dash.cloudflare.com> → 左侧 **Workers & Pages** → **Create** → **Worker** → **Start from Hello World**。
2. 名称填 `freeip-gateway` → **Deploy**。
3. 点 **Edit code**，把 `worker/src/index.js` 的**全部内容**覆盖掉编辑器里的默认代码。
   - 注意：编辑器里的 `export default { async fetch(request) {...} }` 要整体替换，不要两份都留。
4. 点右上 **Deploy**。
5. 回到 Worker 页面 → **Settings** → **Variables and Secrets**，加三条普通变量：

   | 变量名 | 值 |
   | --- | --- |
   | `OWNER` | `such757` |
   | `REPO` | `freeip` |
   | `BRANCH` | `main` |

6. 私有仓库再加一条 **Secret**：`GH_TOKEN` = 你的 PAT。
7. 顶部 **Deployments** → 最新那条右边 **⋯** → **Retry deployment**。
   **这一步不能省**：变量是在部署时注入的，不重部署读到的还是旧值。

---

## 方式 C：GitHub Actions 自动部署

仓库里已经放了 `.github/workflows/deploy-worker.yml`，只要配两个 Secret 就会在每次改 `worker/` 时自动上线。

1. GitHub 仓库 → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**：

   | Name | Value |
   | --- | --- |
   | `CF_API_TOKEN` | CF 后台 → My Profile → API Tokens → Create Token → 模板选 **Edit Cloudflare Workers** |
   | `CF_ACCOUNT_ID` | CF 后台 → Workers & Pages → 右侧 Account ID |
   | `GH_TOKEN`（可选） | 私有仓库才填 |

2. 本地推一次代码：

   ```bash
   git add worker .github/workflows/deploy-worker.yml
   git commit -m "feat: 订阅网关 Worker"
   git push
   ```

3. Actions 页面看到 **Deploy Worker** 绿灯即完成。工作流会先跑 `node worker/test/smoke.mjs`（27 项），测试不过不会部署。

---

## 自定义域名

Worker 默认给 `*.workers.dev`，国内访问一般没问题；想用自己域名：

1. 域名必须已托管在同一个 Cloudflare 账号下。
2. Worker → **Settings** → **Domains & Routes** → **Add** → **Custom domain**。
3. 填 `sub.你的域名.com` → **Add domain**，CF 自动建 CNAME 并签证书，等 1–3 分钟。

绑定后订阅链接变成 `https://sub.你的域名.com/clash.yaml`。

---

## 客户端怎么填

| 客户端 | 填什么 |
| --- | --- |
| Clash Verge / Mihomo Party | `https://你的域名/clash.yaml` |
| v2rayN / v2rayNG | `https://你的域名/v2ray.txt` |
| sing-box | `https://你的域名/singbox.json` |
| 只要日本 | `https://你的域名/by-country/clash-JP.yaml` |
| 只要家宽 | `https://你的域名/residential-by-country/clash-US.yaml` |

---

## 排错对照表

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `404 file not found in repo` | 路径不在 `output/` 下，或仓库分支不是 `main` | 核对 `BRANCH`；确认该国家文件确实存在 |
| `502 upstream error` + `upstream_status: 401` | 私有仓库没配 Token | `wrangler secret put GH_TOKEN` |
| `502` + `403` | Token 过期或没勾 `repo` | 重新生成 PAT |
| 面板空白、`/health` 也 500 | 变量没生效 | Dashboard 点一次 **Retry deployment** |
| sing-box 报格式错误 | 用了 Pages 静态托管且 MIME 不对 | 换本 Worker，它按扩展名给 `application/json` |
| 改了代码线上没变 | 未重新部署 | `wrangler deploy` 或 Actions 重跑 |
| 国内打不开 `*.workers.dev` | 部分运营商对 workers.dev 有限制 | 绑自定义域名 |

---

## Pages 与 Worker 怎么选

| | Worker（本文） | Pages |
| --- | --- | --- |
| 反代私有仓库 | 支持（带 Token） | 不支持，只能公开 |
| 内容类型自动识别 | 是 | 依赖 `_headers`，`_worker.js` 容易踩坑 |
| 缓存 | Cache API + ETag | 静态资源缓存 |
| 部署复杂度 | 一条命令 | 需要构建产物 |

结论：**用 Worker**。Pages 只适合「公开仓库 + 纯静态镜像」这种场景。