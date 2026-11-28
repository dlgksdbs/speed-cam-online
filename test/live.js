'use strict';

/* =============================================================================
   SPEED CAM · 라이브 URL 실브라우저 검증 (390×844)
   -----------------------------------------------------------------------------
   - 라이브 주소 접속 → 카메라(가짜 장치) → 데모 추적 → 구간 통과 측정 → 기록
   - 콘솔 오류 0, 서빙 파일이 실제로 로드되는지
   실행: LIVE_URL=https://... node test/live.js
   ============================================================================= */

const fs = require('fs');
const path = require('path');

const CHROME_LIBS = '/workspace/.cache/chromelibs/root/usr/lib/x86_64-linux-gnu';
if (fs.existsSync(CHROME_LIBS)) {
  process.env.LD_LIBRARY_PATH = CHROME_LIBS + ':/workspace/.cache/chromelibs/root/lib/x86_64-linux-gnu:' +
    (process.env.LD_LIBRARY_PATH || '');
}
function loadPuppeteer() {
  try { return require('puppeteer'); } catch (e) { /* fallthrough */ }
  return require('/workspace/.cache/uitest/node_modules/puppeteer');
}
const puppeteer = loadPuppeteer();
const CHROME = process.env.CHROME_PATH ||
  '/workspace/.cache/puppeteer/chrome/linux-148.0.7778.97/chrome-linux64/chrome';
const LIVE = process.env.LIVE_URL || 'https://dlgksdbs.github.io/speed-cam-online/';
const SHOTS = process.env.SC_SHOTS || '/workspace/screenshots-speed-cam-live';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  console.log('\nSPEED CAM · 라이브 검증 ' + LIVE);

  const browser = await puppeteer.launch({
    headless: 'new',
    protocolTimeout: 120000,
    executablePath: CHROME,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      '--window-size=390,844']
  });
  const errors = [];
  const page = await browser.newPage();
  page.setDefaultTimeout(30000);
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('requestfailed', (r) => errors.push('requestfailed: ' + r.url()));

  const resp = await page.goto(LIVE, { waitUntil: 'domcontentloaded', timeout: 45000 });
  ok('라이브 접속 200', resp && resp.status() === 200, resp && resp.status());
  await sleep(2600);

  async function shot(name) {
    for (let i = 0; i < 3; i++) {
      try { await page.screenshot({ path: path.join(SHOTS, name) }); return true; }
      catch (e) { await sleep(1000); }
    }
    return false;
  }

  const head = await page.evaluate(() => ({
    title: document.title,
    https: location.protocol,
    cssLoaded: getComputedStyle(document.body).backgroundImage,
    engine: typeof window.SpeedEngine,
    cam: !!window.SpeedCam,
    vw: document.getElementById('cam').videoWidth,
    ready: window.SpeedCam.state.cameraReady,
    fps: document.getElementById('fpsBadge').textContent
  }));
  ok('HTTPS 로딩', head.https === 'https:', head.https);
  ok('CSS·엔진·앱 로드', head.engine === 'object' && head.cam === true && /gradient/.test(head.cssLoaded), head);
  ok('카메라 스트림 재생', head.vw > 0 && head.ready === true && parseInt(head.fps, 10) >= 10, head);
  await shot('01-live-camera.png');

  // 데모 추적
  await page.click('[data-src="demo"]');
  let live = null;
  for (let i = 0; i < 20; i++) {
    await sleep(200);
    live = await page.evaluate(() => {
      const r = window.SpeedCam.reading();
      return { kmh: r.kmh, peak: r.peak, kmhText: document.getElementById('kmh').textContent, recs: document.querySelectorAll('#recList li').length };
    });
    if (live.kmh > 15) break;
  }
  ok('데모 추적 → 속력 표시', live.kmh > 15 && live.kmh < 40, live);
  ok('최고 속력 자동 기록', live.recs >= 1 && live.peak > 15, live);
  await shot('02-live-demo.png');

  // 구간 통과
  await page.click('#modeSeg button[data-mode="gate"]');
  await page.evaluate(() => { window.SpeedCam.setGates(0.25, 0.75); window.SpeedCam.setGateMeters(3); });
  let g = null;
  for (let i = 0; i < 40; i++) {
    await sleep(150);
    g = await page.evaluate(() => {
      const r = window.SpeedCam.reading();
      return { state: r.gateState, res: window.SpeedCam.gate.result, msg: document.getElementById('gateMsg').textContent, kmhText: document.getElementById('kmh').textContent };
    });
    if (g.state === 'done') break;
  }
  const expectedKmh = 3 / ((0.5 * 960) / 1125) * 3.6;
  ok('구간 통과 자동 측정 (ms·km/h)', g.state === 'done' && g.res && Math.abs(g.res.kmh - expectedKmh) / expectedKmh < 0.15, { g, expectedKmh });
  await shot('03-live-gate.png');

  ok('콘솔 오류 · pageerror 0', errors.length === 0, errors.slice(0, 6));

  const summary = await page.evaluate(() => ({
    kmh: document.getElementById('kmh').textContent,
    msg: document.getElementById('gateMsg').textContent,
    peak: document.getElementById('peakVal').textContent,
    res: document.getElementById('resBadge').textContent,
    fps: document.getElementById('fpsBadge').textContent
  }));
  console.log('  · 최종: ' + JSON.stringify(summary));
  await shot('04-live-final.png');

  await browser.close();
  console.log('────────────────────────────────────────');
  if (fails.length) {
    console.error('실패 ' + fails.length + ' / 통과 ' + pass);
    process.exit(1);
  }
  console.log('전부 통과: ' + pass + '/' + pass + '  →  ' + SHOTS);
  process.exit(0);
})().catch((e) => {
  console.error('테스트 오류:', e);
  process.exit(1);
});
