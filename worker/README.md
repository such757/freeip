# freeip-gateway

把 `output/` 目录变成一个稳定的订阅网关：固定域名、正确 MIME、带 CORS、走 Cloudflare 边缘缓存，GitHub 只被打一次。

## 为什么要它

README 里原来那段 Worker 有五个问题，这个版本都修了：

| 旧脚本 | 现在 |
| --- | --- |
| `OWNER="hezhanleiok"`、`REPO="freesub"`（别人留下的） | 默认读 `Butterfiy810906/freeip`，可用 `vars` 覆盖 |
| 一律 `text/plain` | 按扩展名返回 `text/yaml` / `application/json` / `text/plain` |
| 无 CORS | `Access-Control-Allow-Origin: *` |
| 每次请求都打 GitHub | Cache API + ETag，5 分钟边缘缓存 |
| Token 写死在代码里 | `GH_TOKEN` 环境变量，公开仓库可不配 |

## 路由

| 路径 | 说明 |
| --- | --- |
| `/` | 可视化订阅面板，一键复制 |
| `/clash.yaml` | 总 Clash 订阅 |
| `/v2ray.txt` | 总 V2RayN 订阅（Base64） |
| `/singbox.json` | 总 sing-box 订阅 |
| `/by-country/US.txt` | 按国家的 v2ray 节点 |
| `/by-country/clash-JP.yaml` | 按国家的 Clash 配置 |
| `/residential-by-country/clash-HK.yaml` | 香港家宽 Clash |
| `/json` | 文件清单 + 大小 |
| `/health` | 健康检查，顺便看 Token 有没有配 |

规则：`/<path>` 映射到仓库的 `output/<path>`。只放行 `.txt` / `.yaml` / `.yml` / `.json`，并且限定在 `output/` 顶层或 `by-country`、`residential-by-country` 两个目录里，`..`、反斜杠、非白名单字符直接 400。

## 本地跑

```bash
cd worker
npx wrangler dev
# 打开 http://localhost:8787
```

## 部署

```bash
cd worker
npx wrangler login
npx wrangler deploy
# 输出 https://freeip-gateway.<你的子域>.workers.dev
```

私有仓库再补一步：

```bash
npx wrangler secret put GH_TOKEN
# 粘贴 ghp_ 开头的 PAT，权限勾 repo
```

## 测试

```bash
node test/smoke.mjs
```

全部走 mock，不联网：首页渲染、三种 MIME、CORS、缓存命中、路径穿越拦截、404 透传、HEAD、405、OPTIONS、`/json`、`/health`，共 27 项。

## 换成自己的仓库

改 `wrangler.toml` 的 `vars`，或者 Dashboard → Settings → Variables 里加 `OWNER` / `REPO` / `BRANCH`。改完必须点一次 **Deploy** 才生效。