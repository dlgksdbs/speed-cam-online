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
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
      '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      '--window-size=390,844']
  });
  const errors = [];
  const responses = [];
  const page = await browser.newPage();
  page.setDefaultTimeout(30000);
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('requestfailed', (r) => errors.push('requestfailed: ' + r.url()));
  page.on('response', (r) => responses.push({ url: r.url(), status: r.status() }));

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

  // 🤖 AI 자동 거리 — 외부 CDN 스크립트·모델이 라이브에서 실제로 받아지는지
  let ai = null;
  for (let i = 0; i < 50; i++) {
    ai = await page.evaluate(() => Object.assign(window.SpeedCam.aiReading(), {
      runs: window.SpeedCam.ai.runs,
      detMs: window.SpeedCam.ai.detectMs,
      chip: document.getElementById('aiState').textContent,
      chipCls: document.getElementById('aiChip').className,
      tag: document.getElementById('distTag').textContent
    }));
    if (ai.status === 'ready' && ai.runs > 0) break;
    await sleep(1000);
  }
  ok('라이브: AI(COCO-SSD) 모델 로드 · 추론 동작', ai.status === 'ready' && ai.runs > 0, ai);
  ok('라이브: AI 배지 「AI 자동」 · 거리 태그', ai.chip === 'AI 자동' && /on/.test(ai.chipCls) && /AI/.test(ai.tag), ai);
  console.log('  · AI 추론 ' + ai.runs + '회 · ' + ai.detMs + 'ms/frame · CDN ' + ai.cdn);

  const cdn = responses.filter((r) => /tensorflow|tfjs-models|coco-ssd|ssdlite/.test(r.url));
  const cdnOk = {
    tf: cdn.filter((r) => /tf\.min\.js/.test(r.url) && r.status === 200).length,
    coco: cdn.filter((r) => /coco-ssd(\.min)?\.js/.test(r.url) && r.status === 200).length,
    model: cdn.filter((r) => /ssdlite_mobilenet_v2\/model\.json/.test(r.url) && r.status === 200).length,
    total: cdn.length,
    list: cdn.slice(0, 6)
  };
  ok('라이브: CDN 스크립트·모델 모두 200 (tf.js · coco-ssd · 가중치)', cdnOk.tf >= 1 && cdnOk.coco >= 1 && cdnOk.model >= 1 && cdnOk.total >= 3, cdnOk);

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

  // 📏 거리 재기 (라이브)
  await page.evaluate(() => window.SpeedCam.setMode('live'));
  await page.evaluate(() => { document.getElementById('advBox').open = true; });
  await page.click('#btnMeasureLive');
  await sleep(400);
  const lm = await page.evaluate(() => ({
    open: window.SpeedCam.measure.open,
    tall: document.getElementById('stage').classList.contains('measuring'),
    panel: !document.getElementById('measureCtl').classList.contains('hidden'),
    crosshair: (function () {
      const c = document.getElementById('overlay');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++;
      return n;
    })()
  }));
  ok('라이브: 📏 거리 재기 오버레이·십자선', lm.open === true && lm.tall && lm.panel && lm.crosshair > 200, lm);

  await page.evaluate(() => {
    const s = document.getElementById('mSim');
    s.value = '45';
    s.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(250);
  const lmRead = await page.evaluate(() => ({
    deg: document.getElementById('mAngle').textContent,
    dist: window.SpeedCam.measReading().dist.meters,
    hud: document.getElementById('mDist').textContent
  }));
  ok('라이브: 기울기 45° · 1.4m → 1.40m 표시', lmRead.deg === '45' && Math.abs(lmRead.dist - 1.4) < 0.02 && /1\.40/.test(lmRead.hud), lmRead);
  await shot('05-live-measure.png');

  await page.click('#btnMeasApply');
  await sleep(300);
  const lmApply = await page.evaluate(() => ({
    dist: window.SpeedCam.state.distance,
    out: document.getElementById('distOut').textContent,
    closed: window.SpeedCam.measure.open === false
  }));
  ok('라이브: 적용 → 거리 1.4m 반영·오버레이 종료',
    lmApply.dist === 1.4 && /1\.4 m/.test(lmApply.out) && lmApply.closed, lmApply);

  // 라이브: 구간 통과 A↔B 거리 자동 계산 (가상 센서)
  await page.evaluate(() => window.SpeedCam.setMode('gate'));
  await page.evaluate(() => { document.getElementById('advBox').open = true; });
  await page.click('#btnMeasureGate');
  await sleep(400);
  await page.evaluate(() => {
    window.__fire = (b, a) => window.dispatchEvent(new DeviceOrientationEvent(
      'deviceorientation', { alpha: a, beta: b, gamma: 0, absolute: true }));
    window.SpeedCam.setMeasureHeight(1.4);
    window.SpeedCam.setSim(false);   // 앞 단계의 시뮬레이션을 끄고 센서 값을 쓴다
    window.__fire(45, 0);
  });
  await sleep(200);
  await page.click('#btnMeasCaptureA');
  await page.evaluate(() => window.__fire(60, 40));
  await sleep(200);
  await page.click('#btnMeasCaptureB');
  await sleep(300);
  const spanLive = await page.evaluate(() => ({
    step: window.SpeedCam.measure.step,
    span: window.SpeedCam.measure.span,
    note: document.getElementById('mSpanNote').textContent
  }));
  ok('라이브: A·B 두 점 → 코사인 법칙 A↔B 1.62m',
    spanLive.step === 'ready' && spanLive.span && Math.abs(spanLive.span.meters - 1.62) < 0.05, spanLive);
  await shot('06-live-measure-gate.png');
  await page.click('#btnMeasApply');
  await sleep(300);
  const gateLive = await page.evaluate(() => ({
    meters: window.SpeedCam.state.gateMeters,
    out: document.getElementById('gateOut').textContent,
    closed: window.SpeedCam.measure.open === false
  }));
  ok('라이브: A↔B 1.6m 를 구간 거리에 적용',
    Math.abs(gateLive.meters - 1.6) < 0.001 && /1\.6 m/.test(gateLive.out) && gateLive.closed, gateLive);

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
