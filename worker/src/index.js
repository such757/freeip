/**
 * freeip-gateway · Cloudflare Worker
 *
 * 把 such757/freeip 的 output/ 目录变成一个稳定、可缓存的订阅网关。
 *
 * 相比 README 里那段旧脚本，修掉的问题：
 *   1. OWNER/REPO 写错（hezhanleiok/freesub）→ 改为可配置，默认本仓库
 *   2. 所有文件一律 text/plain → 按扩展名给正确的 Content-Type（sing-box 的 JSON 必须是 application/json）
 *   3. 没有 CORS → 加 Access-Control-Allow-Origin，浏览器里的客户端面板也能拉
 *   4. 没有缓存 → 走 Cache API + ETag，GitHub 只被打一次
 *   5. Token 硬编码在代码里 → 改成环境变量，公开仓库可以不填
 *   6. 没有路径校验 → 只放行 output/ 下的 txt/yaml/yml/json，且禁止 ..
 *   7. 没有入口页 → / 直接给出可视化订阅面板
 *
 * 路由
 *   GET /                       可视化订阅面板
 *   GET /json                   文件清单（JSON）
 *   GET /health                 健康检查
 *   GET /<path>                 代理 output/<path>，例如 /clash.yaml、/by-country/US.txt
 */

const DEFAULTS = {
  owner: 'such757',
  repo: 'freeip',
  branch: 'main',
};

const ALLOWED_EXT = /\.(txt|ya?ml|json)$/i;
const MAX_PATH_LEN = 200;

const MIME = {
  txt: 'text/plain; charset=utf-8',
  yaml: 'text/yaml; charset=utf-8',
  yml: 'text/yaml; charset=utf-8',
  json: 'application/json; charset=utf-8',
};

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'content-type',
};

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json({ ok: false, error: 'method not allowed' }, 405);
    }

    const url = new URL(request.url);
    let path;
    try {
      path = decodeURIComponent(url.pathname).replace(/^\/+/, '').replace(/\/+$/, '');
    } catch (e) {
      return json({ ok: false, error: 'malformed path' }, 400);
    }

    try {
      if (path === '' || path === 'index.html') {
        return await dashboard(request, env, ctx);
      }
      if (path === 'health') {
        return json({
          ok: true,
          service: 'freeip-gateway',
          repo: repoLabel(env),
          token: env.GH_TOKEN ? 'configured' : 'none',
        });
      }
      if (path === 'json') {
        const files = await listFiles(env, ctx);
        return json({ ok: true, repo: repoLabel(env), updated_at: files.updated_at, files: files.items });
      }
      return await proxyFile(path, request, env, ctx);
    } catch (e) {
      return json({ ok: false, error: String((e && e.message) || e) }, 500);
    }
  },
};

/* ------------------------------ 工具 ------------------------------ */

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj, null, 2), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...CORS,
    },
  });
}

function repoLabel(env) {
  const o = (env && env.OWNER) || DEFAULTS.owner;
  const r = (env && env.REPO) || DEFAULTS.repo;
  return o + '/' + r;
}

function branch(env) {
  return (env && env.BRANCH) || DEFAULTS.branch;
}

function extOf(path) {
  const m = /\.([a-z0-9]+)$/i.exec(path);
  return m ? m[1].toLowerCase() : '';
}

/** 只允许 output/ 下的订阅文件，拦住 ../、绝对路径、编码绕过 */
function safePath(raw) {
  if (!raw || raw.length > MAX_PATH_LEN) return null;
  if (raw.includes('..') || raw.startsWith('/') || raw.includes('\\')) return null;
  if (!ALLOWED_EXT.test(raw)) return null;
  if (!/^[A-Za-z0-9._\-/]+$/.test(raw)) return null;
  // 顶层三件套 或 两个分类目录
  if (!/^[A-Za-z0-9._\-]+$/.test(raw)) {
    if (!/^(by-country|residential-by-country)\/[A-Za-z0-9._\-]+$/.test(raw)) return null;
  }
  return raw;
}

function ghHeaders(env) {
  const h = { 'user-agent': 'freeip-gateway/1.0' };
  if (env && env.GH_TOKEN) h.authorization = 'token ' + env.GH_TOKEN;
  return h;
}

/* --------------------------- 文件清单 --------------------------- */

const FALLBACK_GROUPS = [
  { title: '总订阅', dir: '', files: ['clash.yaml', 'v2ray.txt', 'singbox.json'] },
];

async function listFiles(env, ctx) {
  const cache = caches && caches.default ? caches.default : null;
  const cacheKey = new Request('https://freeip-gateway.internal/manifest/' + repoLabel(env) + '/' + branch(env));

  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      try {
        return await hit.json();
      } catch (e) {
        /* 缓存损坏就直接重取 */
      }
    }
  }

  const api = 'https://api.github.com/repos/' + repoLabel(env) + '/contents/output?ref=' + branch(env);
  let items = [];
  let ok = false;

  try {
    const res = await fetch(api, { headers: ghHeaders(env) });
    if (res.ok) {
      const arr = await res.json();
      if (Array.isArray(arr)) {
        items = arr
          .filter((x) => x && (x.type === 'file' || x.type === 'dir'))
          .map((x) => ({ name: x.name, type: x.type, size: x.size || 0, path: 'output/' + x.name }));
        ok = true;
      }
    }
  } catch (e) {
    /* 走兜底 */
  }

  if (!ok) {
    items = FALLBACK_GROUPS[0].files.map((n) => ({ name: n, type: 'file', size: 0, path: 'output/' + n }));
  }

  const payload = { ok: true, repo: repoLabel(env), updated_at: Date.now(), items };

  if (cache) {
    const resp = new Response(JSON.stringify(payload), {
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=600' },
    });
    ctx.waitUntil(cache.put(cacheKey, resp));
  }
  return payload;
}

/* ---------------------------- 代理文件 ---------------------------- */

async function proxyFile(rawPath, request, env, ctx) {
  const path = safePath(rawPath);
  if (!path) {
    return json({ ok: false, error: 'bad path', hint: '只允许 output/ 下的 .txt/.yaml/.json' }, 400);
  }

  const isHead = request.method === 'HEAD';
  const target = 'https://raw.githubusercontent.com/' + repoLabel(env) + '/' + branch(env) + '/output/' + path;
  const cacheKeyUrl = 'https://freeip-gateway.internal/file/' + repoLabel(env) + '/' + branch(env) + '/' + path;
  const cache = caches && caches.default ? caches.default : null;

  if (cache) {
    const hit = await cache.match(cacheKeyUrl);
    if (hit) {
      return withHead(hit, isHead);
    }
  }

  let res;
  try {
    res = await fetch(target, { headers: ghHeaders(env) });
  } catch (e) {
    return json({ ok: false, error: 'upstream unreachable', detail: String(e.message || e) }, 502);
  }

  if (!res.ok) {
    const status = res.status === 404 ? 404 : 502;
    return json(
      {
        ok: false,
        error: status === 404 ? 'file not found in repo' : 'upstream error',
        upstream_status: res.status,
        hint: status === 404 ? '检查路径是否存在于 output/ 下' : 'GitHub 可能限流或 Token 失效',
      },
      status
    );
  }

  const ext = extOf(path);
  const body = await res.arrayBuffer();
  const etag = res.headers.get('etag') || '"' + hash32(path + ':' + body.byteLength) + '"';

  const headers = {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': 'public, max-age=300, s-maxage=300',
    etag,
    'last-modified': res.headers.get('last-modified') || new Date().toUTCString(),
    'x-source': 'github-raw',
    'x-path': path,
    ...CORS,
  };

  const response = new Response(isHead ? null : body, { status: 200, headers });

  if (cache && !isHead) {
    ctx.waitUntil(cache.put(cacheKeyUrl, new Response(body, { status: 200, headers })));
  }
  return response;
}

function withHead(resp, isHead) {
  if (!isHead) return resp;
  return new Response(null, { status: resp.status, headers: resp.headers });
}

function hash32(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

/* ---------------------------- 面板页 ---------------------------- */

async function dashboard(request, env, ctx) {
  const files = await listFiles(env, ctx || { waitUntil() {} });
  const base = new URL(request.url).origin;
  const html = renderDashboard(base, files, env);
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'public, max-age=300',
    },
  });
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function kb(n) {
  if (!n) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(2) + ' MB';
}

function renderDashboard(base, files, env) {
  const items = (files && files.items) || [];
  const filesOnly = items.filter((x) => x.type === 'file');
  const names = filesOnly.map((x) => x.name);

  const top = ['clash.yaml', 'v2ray.txt', 'singbox.json'].filter((n) => names.includes(n) || !names.length);
  const hasResidential = items.some((x) => x.type === 'dir' && x.name === 'residential-by-country');
  const hasByCountry = items.some((x) => x.type === 'dir' && x.name === 'by-country');

  const row = (label, path, size) => {
    const url = base + '/' + path;
    return (
      '<div class="row">' +
      '<div class="name">' + esc(label) + '</div>' +
      '<div class="size">' + esc(kb(size)) + '</div>' +
      '<a class="btn" href="' + esc(url) + '" target="_blank" rel="noopener">打开</a>' +
      '<button class="btn copy" data-copy="' + esc(url) + '">复制</button>' +
      '</div>'
    );
  };

  let body = '';
  body += '<section><h2>总订阅</h2>';
  const topMeta = { 'clash.yaml': 'Clash / Mihomo', 'v2ray.txt': 'V2RayN / v2rayNG', 'singbox.json': 'sing-box' };
  for (const n of top) {
    const f = filesOnly.find((x) => x.name === n);
    body += row(topMeta[n] || n, n, f ? f.size : 0);
  }
  body += '</section>';

  if (hasByCountry) {
    body += '<section><h2>按国家 / 地区</h2><p class="hint">进入对应目录查看：' + base + '/by-country/US.txt 这样的路径可以直接订阅。</p>';
    body += '<div class="chips">';
    for (const cc of ['US', 'JP', 'SG', 'HK', 'KR', 'TW', 'GB', 'DE', 'NL', 'CA', 'FR', 'OTHER']) {
      body += '<a class="chip" href="' + base + '/by-country/clash-' + cc + '.yaml" target="_blank" rel="noopener">' + cc + '</a>';
    }
    body += '</div></section>';
  }

  if (hasResidential) {
    body += '<section><h2>家宽 / 住宅 IP</h2><p class="hint">经过 ASN 与运营商白名单筛选，排除机房与 CDN 段。</p><div class="chips">';
    for (const cc of ['US', 'JP', 'SG', 'HK', 'GB', 'TW']) {
      body += '<a class="chip" href="' + base + '/residential-by-country/clash-' + cc + '.yaml" target="_blank" rel="noopener">' + cc + ' 家宽</a>';
    }
    body += '</div></section>';
  }

  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>freeip 订阅网关</title><style>' +
    ':root{--bg:#0b1020;--card:#141b31;--line:#243050;--fg:#e7ecf7;--dim:#8b9bbd;--accent:#5b8cff}' +
    '*{box-sizing:border-box}body{margin:0;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;background:var(--bg);color:var(--fg);padding:36px 18px}' +
    '.wrap{max-width:860px;margin:0 auto}h1{font-size:22px;margin:0 0 6px}.sub{color:var(--dim);font-size:13px;margin-bottom:26px}' +
    'section{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px 20px;margin:0 0 16px}' +
    'h2{font-size:15px;margin:0 0 12px;color:#cdd8f0;font-weight:600}.hint{color:var(--dim);font-size:12.5px;margin:0 0 12px;word-break:break-all}' +
    '.row{display:grid;grid-template-columns:1fr 78px 64px 64px;gap:8px;align-items:center;padding:9px 0;border-top:1px solid var(--line)}' +
    '.row:first-of-type{border-top:0}.name{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13.5px}' +
    '.size{color:var(--dim);font-size:12px;text-align:right}' +
    '.btn{display:inline-block;text-align:center;text-decoration:none;background:#1d2846;color:#dbe4fa;border:1px solid var(--line);border-radius:8px;padding:5px 0;font-size:12.5px;cursor:pointer}' +
    '.btn:hover{background:#26355c}.copy{font-family:inherit}' +
    '.chips{display:flex;flex-wrap:wrap;gap:8px}.chip{text-decoration:none;color:#dbe4fa;background:#1d2846;border:1px solid var(--line);border-radius:999px;padding:6px 14px;font-size:12.5px}' +
    '.chip:hover{background:#26355c}footer{color:var(--dim);font-size:12px;text-align:center;margin-top:22px}' +
    '</style></head><body><div class="wrap">' +
    '<h1>freeip 订阅网关</h1>' +
    '<div class="sub">' + esc(repoLabel(env)) + ' · ' + esc(branch(env)) + ' 分支 · 每 6 小时随仓库更新</div>' +
    body +
    '<footer>接口：<a style="color:#5b8cff" href="/json">/json</a> 清单 · <a style="color:#5b8cff" href="/health">/health</a> 状态</footer>' +
    '</div><script>' +
    'document.addEventListener("click",function(e){var t=e.target;if(!t.classList||!t.classList.contains("copy"))return;' +
    'var v=t.getAttribute("data-copy");navigator.clipboard.writeText(v).then(function(){var o=t.textContent;t.textContent="已复制";setTimeout(function(){t.textContent=o;},1200);});});' +
    '</script></body></html>'
  );
}