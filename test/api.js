'use strict';

/* =============================================================================
   SPEED CAM · 서버/API 테스트
   - /healthz 200 + JSON
   - 정적 파일(/, /style.css, /app.js, /engine.js) 200 + 올바른 Content-Type
   - 알 수 없는 /api/* 는 404 JSON, 그 외 경로는 index.html
   실행: node test/api.js
   ============================================================================= */

const { spawn } = require('child_process');
const path = require('path');
const http = require('http');

const PORT = Number(process.env.TEST_PORT || 3987);
const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra ? '  ' + JSON.stringify(extra) : '')); }
}

function get(pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: pathname, timeout: 8000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
  });
}

(async () => {
  console.log('\nSPEED CAM · API 테스트 (port ' + PORT + ')');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PORT: String(PORT), NODE_ENV: 'test' }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const stop = () => { try { child.kill('SIGKILL'); } catch (e) { /* noop */ } };
  process.on('exit', stop);

  // 서버 기동 대기
  let up = false;
  for (let i = 0; i < 60; i++) {
    await sleep(200);
    try {
      const r = await get('/healthz');
      if (r.status === 200) { up = true; break; }
    } catch (e) { /* not yet */ }
  }
  ok('서버 기동 (3초 내)', up, out.slice(-300));
  if (!up) { stop(); process.exit(1); }

  const h = await get('/healthz');
  ok('/healthz 200', h.status === 200);
  let hj = null;
  try { hj = JSON.parse(h.body); } catch (e) { /* noop */ }
  ok('/healthz ok:true · name', hj && hj.ok === true && hj.name === 'speed-cam-online', hj);
  ok('/healthz 에 uptime · version', hj && typeof hj.uptime === 'number' && typeof hj.version === 'string');

  const idx = await get('/');
  ok('GET / 200 html', idx.status === 200 && /text\/html/.test(idx.headers['content-type'] || ''));
  ok('index 에 SPEED CAM · 실시간 추적 · 구간 통과', /SPEED/.test(idx.body) && /실시간 추적/.test(idx.body) && /구간 통과/.test(idx.body));
  ok('index 가 app.js·engine.js·style.css 를 불러온다 (상대 경로 — Pages 하위 경로 호환)', /["']app\.js/.test(idx.body) && /["']engine\.js/.test(idx.body) && /["']style\.css/.test(idx.body));
  ok('index 모바일 viewport 메타', /width=device-width/.test(idx.body));

  const css = await get('/style.css');
  ok('GET /style.css 200 css', css.status === 200 && /text\/css/.test(css.headers['content-type'] || ''));
  ok('css 에 다크 배경 · 골드 계기판', /--gold/.test(css.body) && /--bg:/.test(css.body));

  const app = await get('/app.js');
  ok('GET /app.js 200 js', app.status === 200 && /javascript/.test(app.headers['content-type'] || ''));
  ok('app.js 에 getUserMedia · facingMode environment', /getUserMedia/.test(app.body) && /environment/.test(app.body));

  const eng = await get('/engine.js');
  ok('GET /engine.js 200 js', eng.status === 200 && /javascript/.test(eng.headers['content-type'] || ''));
  ok('engine.js 에 Detector · Tracker · Gate', /Detector/.test(eng.body) && /Tracker/.test(eng.body) && /Gate/.test(eng.body));

  const nf = await get('/api/nope');
  ok('GET /api/nope → 404 JSON', nf.status === 404 && /json/.test(nf.headers['content-type'] || ''));

  const spa = await get('/some/deep/link');
  ok('알 수 없는 경로 → index.html (200)', spa.status === 200 && /text\/html/.test(spa.headers['content-type'] || ''));

  const health2 = await get('/healthz');
  ok('healthz 반복 호출 안정', health2.status === 200);

  stop();
  console.log('────────────────────────────────────────');
  if (fails.length) {
    console.error('실패 ' + fails.length + ' / 통과 ' + pass);
    process.exit(1);
  }
  console.log('전부 통과: ' + pass + '/' + pass + '\n');
  process.exit(0);
})().catch((e) => {
  console.error('테스트 오류:', e);
  process.exit(1);
});
