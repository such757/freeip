/**
 * 本地冒烟测试：不联网，全部走 mock。
 *   node worker/test/smoke.mjs
 */
import worker from '../src/index.js';

const store = new Map();
globalThis.caches = {
  default: {
    async match(k) {
      const key = typeof k === 'string' ? k : k.url;
      return store.has(key) ? store.get(key).clone() : undefined;
    },
    async put(k, v) {
      const key = typeof k === 'string' ? k : k.url;
      store.set(key, v.clone());
    },
  },
};

let hits = 0;
const FILES = {
  'output/clash.yaml': 'port: 7890\nproxies: []\n',
  'output/v2ray.txt': 'dm1lc3M6Ly8=\n',
  'output/singbox.json': '{"outbounds":[]}',
};

globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  hits++;
  if (url.includes('api.github.com')) {
    return new Response(
      JSON.stringify([
        { name: 'clash.yaml', type: 'file', size: 25 },
        { name: 'v2ray.txt', type: 'file', size: 12 },
        { name: 'singbox.json', type: 'file', size: 17 },
        { name: 'by-country', type: 'dir', size: 0 },
        { name: 'residential-by-country', type: 'dir', size: 0 },
      ]),
      { headers: { 'content-type': 'application/json' } }
    );
  }
  if (url.includes('raw.githubusercontent.com')) {
    const path = url.split('/main/')[1];
    if (!FILES[path]) return new Response('not found', { status: 404 });
    return new Response(FILES[path], { status: 200, headers: { 'content-type': 'text/plain' } });
  }
  return new Response('nope', { status: 500 });
};

const env = {};
const ctx = { waitUntil(p) { promises.push(p); } };
const promises = [];

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) {
    pass++;
    console.log('  ok   ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (extra ? '  -> ' + extra : ''));
  }
}

const call = (path, method = 'GET') =>
  worker.fetch(new Request('https://gw.example.com' + path, { method }), env, ctx);

// 1) 首页
{
  const r = await call('/');
  const t = await r.text();
  check('/ 返回 200', r.status === 200, r.status);
  check('/ 是 HTML', (r.headers.get('content-type') || '').includes('text/html'));
  check('/ 含仓库名', t.includes('such757/freeip'));
  check('/ 含三个总订阅入口', t.includes('clash.yaml') && t.includes('v2ray.txt') && t.includes('singbox.json'));
  check('/ 无 XSS 注入痕迹', !t.includes('<script>alert'));
}

// 2) MIME
{
  const y = await call('/clash.yaml');
  check('clash.yaml 200', y.status === 200, y.status);
  check('clash.yaml 是 text/yaml', (y.headers.get('content-type') || '').includes('yaml'), y.headers.get('content-type'));
  check('带 CORS', y.headers.get('access-control-allow-origin') === '*');

  const s = await call('/singbox.json');
  check('singbox.json 是 application/json', (s.headers.get('content-type') || '').includes('application/json'), s.headers.get('content-type'));

  const v = await call('/v2ray.txt');
  check('v2ray.txt 是 text/plain', (v.headers.get('content-type') || '').includes('text/plain'));
  check('v2ray.txt 内容正确', (await v.text()).startsWith('dm1lc3M6'));
}

// 3) 缓存：第二次不再回源
{
  const before = hits;
  const a = await call('/clash.yaml');
  await a.text();
  await Promise.all(promises.splice(0));
  const afterFirst = hits;
  const b = await call('/clash.yaml');
  await b.text();
  check('第二次命中缓存不回源', hits === afterFirst, 'hits=' + hits + ' before=' + before);
}

// 4) 路径校验
{
  // 注意：URL 解析会把 %2e%2e 归一化成真正的 ..，到不了 Worker，
  // 所以这里两种结果都算安全：直接 400，或归一化后 404。
  const cases = [
    ['/../etc/passwd', 400],
    ['/%2e%2e/secret.txt', [400, 404]],
    ['/clash.yaml/../../x', 400],
    ['/evil.exe', 400],
    ['/output/clash.yaml', 400],
    ['/%zz.txt', 400],
  ];
  for (const [bad, want] of cases) {
    const r = await call(bad);
    const ok = Array.isArray(want) ? want.includes(r.status) : r.status === want;
    check('拒绝 ' + bad, ok, r.status);
  }
}

// 5) 404 透传
{
  const r = await call('/by-country/ZZ.txt');
  check('缺失文件返回 404', r.status === 404, r.status);
}

// 6) HEAD
{
  const r = await call('/clash.yaml', 'HEAD');
  check('HEAD 返回 200', r.status === 200, r.status);
  check('HEAD 无 body', (await r.text()) === '');
}

// 7) 方法限制与预检
{
  const r = await call('/clash.yaml', 'POST');
  check('POST 405', r.status === 405, r.status);
  const o = await call('/anything', 'OPTIONS');
  check('OPTIONS 204', o.status === 204, o.status);
}

// 8) /json 与 /health
{
  const j = await call('/json');
  const body = await j.json();
  check('/json 200', j.status === 200);
  check('/json 有 files', Array.isArray(body.files) && body.files.length === 5, JSON.stringify(body.files));
  const h = await call('/health');
  const hb = await h.json();
  check('/health ok', hb.ok === true && hb.service === 'freeip-gateway');
  check('/health token 未配置', hb.token === 'none');
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);