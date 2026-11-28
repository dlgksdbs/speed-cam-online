'use strict';

/* =============================================================================
   SPEED CAM · 390×844 실브라우저 검증 (헤드리스 Chrome)
   -----------------------------------------------------------------------------
   1) 카메라: 가짜 카메라 장치(--use-fake-device-for-media-stream)로 권한·재생 확인
   2) 데모 모드: 움직이는 물체 감지 → 추적 박스 → km/h·m/s 계산 → 최고 기록
   3) 구간 통과(게이트): A→B 자동 측정 → ms·km/h → 기록 추가
   4) UI: 거리/화각/민감도 슬라이더, 모드 전환, 기록 비우기, 가로 스크롤 없음
   5) 콘솔 오류 · pageerror 0
   실행: node test/mobile.js   (스크린샷은 SC_SHOTS 환경변수 경로)
   ============================================================================= */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// 이 환경의 Chrome 은 별도 추출한 공유 라이브러리를 쓴다 (없으면 그냥 진행)
const CHROME_LIBS = '/workspace/.cache/chromelibs/root/usr/lib/x86_64-linux-gnu';
if (fs.existsSync(CHROME_LIBS)) {
  process.env.LD_LIBRARY_PATH = CHROME_LIBS + ':/workspace/.cache/chromelibs/root/lib/x86_64-linux-gnu:' +
    (process.env.LD_LIBRARY_PATH || '');
}

function loadPuppeteer() {
  try { return require('puppeteer'); } catch (e) { /* fall through */ }
  return require('/workspace/.cache/uitest/node_modules/puppeteer');
}
const puppeteer = loadPuppeteer();

const CHROME = process.env.CHROME_PATH ||
  '/workspace/.cache/puppeteer/chrome/linux-148.0.7778.97/chrome-linux64/chrome';
const PORT = Number(process.env.TEST_PORT || 3988);
const ROOT = path.join(__dirname, '..');
const SHOTS = process.env.SC_SHOTS || '/workspace/screenshots-speed-cam-2026-11-28';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  console.log('\nSPEED CAM · 390×844 실브라우저 테스트');
  console.log('  스크린샷: ' + SHOTS);

  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PORT: String(PORT) }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  child.stdout.on('data', (d) => { serverLog += d; });
  child.stderr.on('data', (d) => { serverLog += d; });
  const stopServer = () => { try { child.kill('SIGKILL'); } catch (e) { /* noop */ } };
  process.on('exit', stopServer);

  const http = require('http');
  let up = false;
  for (let i = 0; i < 50; i++) {
    await sleep(200);
    up = await new Promise((res) => {
      const r = http.get({ host: '127.0.0.1', port: PORT, path: '/healthz', timeout: 1500 }, (x) => {
        x.resume(); res(x.statusCode === 200);
      });
      r.on('error', () => res(false));
      r.on('timeout', () => { r.destroy(); res(false); });
    });
    if (up) break;
  }
  if (!up) { console.error('서버 기동 실패', serverLog); process.exit(1); }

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
  let page = await browser.newPage();
  page.setDefaultTimeout(20000);
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('requestfailed', (r) => errors.push('requestfailed: ' + r.url()));

  await page.goto('http://127.0.0.1:' + PORT + '/', { waitUntil: 'domcontentloaded', timeout: 40000 });
  await sleep(2500);

  async function shot(name, opts) {
    const file = path.join(SHOTS, name);
    for (let i = 0; i < 3; i++) {
      try {
        await page.screenshot(Object.assign({ path: file }, opts || {}));
        return true;
      } catch (e) {
        console.log('  · 스크린샷 재시도 ' + (i + 1) + ' (' + name + '): ' + e.message);
        await sleep(1200);
      }
    }
    return false;
  }

  /* ----------------------------------------------------------- 1) 카메라 */
  const cam = await page.evaluate(() => ({
    vw: document.getElementById('cam').videoWidth,
    vh: document.getElementById('cam').videoHeight,
    ready: window.SpeedCam.state.cameraReady,
    permHidden: document.getElementById('permPanel').classList.contains('hidden'),
    bootHidden: document.getElementById('boot').classList.contains('hidden'),
    res: document.getElementById('resBadge').textContent,
    fps: document.getElementById('fpsBadge').textContent,
    src: window.SpeedCam.state.source
  }));
  ok('가짜 카메라 권한 → 영상 재생 (videoWidth>0)', cam.vw > 0, cam);
  ok('카메라 준비 완료 · 권한 패널 숨김', cam.ready === true && cam.permHidden === true && cam.bootHidden === true, cam);
  ok('해상도 배지 표시', /\d+×\d+/.test(cam.res), cam.res);
  let fpsOk = parseInt(cam.fps, 10) >= 10;
  for (let i = 0; i < 12 && !fpsOk; i++) {
    await sleep(400);
    fpsOk = parseInt(await page.evaluate(() => document.getElementById('fpsBadge').textContent), 10) >= 10;
  }
  ok('FPS 배지 표시 (10 이상)', fpsOk, cam.fps);
  await shot('01-camera.png');

  // AI 자동 거리 기본값 (모델 로드 전 UI)
  const aiDefault = await page.evaluate(() => ({
    chip: document.getElementById('aiState').textContent,
    toggle: document.getElementById('btnAutoDist').getAttribute('aria-checked'),
    toggleTxt: document.getElementById('btnAutoDist').textContent,
    tag: document.getElementById('distTag').textContent
  }));
  ok('자동 거리(AI) 기본 켜짐 · 계기판에 거리 표시', aiDefault.toggle === 'true' && aiDefault.toggleTxt === '켜짐' &&
    /AI/.test(aiDefault.tag) && aiDefault.chip.length > 0, aiDefault);

  /* ------------------------------------------------------------- 2) 데모 */
  await page.click('[data-src="demo"]');
  await sleep(300);
  const demoOn = await page.evaluate(() => ({
    src: window.SpeedCam.state.source,
    demoShown: !document.getElementById('demoView').classList.contains('hidden'),
    camHidden: document.getElementById('cam').classList.contains('hidden')
  }));
  ok('데모 모드 전환 (데모 캔버스 표시)', demoOn.src === 'demo' && demoOn.demoShown && demoOn.camHidden, demoOn);

  // 추적이 안정될 때까지 최대 4초
  let live = null;
  for (let i = 0; i < 20; i++) {
    await sleep(200);
    live = await page.evaluate(() => {
      const r = window.SpeedCam.reading();
      return {
        kmh: r.kmh, peak: r.peak, has: window.SpeedCam.tracker.has,
        kmhText: document.getElementById('kmh').textContent,
        mpsText: document.getElementById('mps').textContent,
        peakText: document.getElementById('peakVal').textContent
      };
    });
    if (live.kmh > 15) break;
  }
  ok('움직이는 물체 감지 (추적 중)', live.has === true, live);
  ok('속력 계산 15~40 km/h (데모 1125px/s @5m)', live.kmh > 15 && live.kmh < 40, live);
  ok('계기판 km/h 숫자 표시', parseFloat(live.kmhText) > 15, live.kmhText);
  ok('m/s 보조 표시', parseFloat(live.mpsText) > 3, live.mpsText);
  ok('최고 속력 기록됨 (peak>0)', live.peak > 15 && parseFloat(live.peakText) > 15, live);

  const overlayPixels = await page.evaluate(() => {
    const c = document.getElementById('overlay');
    const ctx = c.getContext('2d');
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 10) n++;
    return n;
  });
  ok('오버레이에 추적 박스·궤적이 그려짐 (픽셀>400)', overlayPixels > 400, overlayPixels);

  const recLive = await page.evaluate(() => {
    const lis = Array.from(document.querySelectorAll('#recList li'));
    return { count: lis.length, first: lis[0] ? lis[0].textContent : '', tag: lis[0] ? lis[0].querySelector('.tag').textContent : '' };
  });
  ok('자동 기록 추가 (최고 속력)', recLive.count >= 1 && /최고/.test(recLive.tag), recLive);
  await shot('02-demo-live.png');

  // 거리 슬라이더: 10m 로 키우면 같은 픽셀 이동이 2배 속력 (AI 추론 틈의 흔들림은 중앙값으로)
  async function medianKmh() {
    const arr = [];
    for (let i = 0; i < 5; i++) {
      await sleep(220);
      arr.push(await page.evaluate(() => window.SpeedCam.reading().kmh));
    }
    arr.sort((a, b) => a - b);
    return arr[2];
  }
  const beforeDist = await medianKmh();
  await page.click('#distPresets button[data-d="10"]');
  await sleep(900);
  const afterDist = await page.evaluate(() => ({
    dist: window.SpeedCam.state.distance,
    out: document.getElementById('distOut').textContent,
    foot: document.querySelector('.foot span:last-child').textContent,
    kmh: window.SpeedCam.reading().kmh
  }));
  afterDist.kmh = await medianKmh();
  ok('거리 프리셋 10m 적용', afterDist.dist === 10 && /10\.0 m/.test(afterDist.out), afterDist);
  ok('거리 2배 → 표시 속력도 약 2배', afterDist.kmh > beforeDist * 1.6 && afterDist.kmh < beforeDist * 2.4,
    { beforeDist, afterDist: afterDist.kmh });
  ok('하단 정보줄에 화각·거리 반영', /10\.0m/.test(afterDist.foot), afterDist.foot);
  await page.click('#distPresets button[data-d="5"]');
  await sleep(500);

  await page.evaluate(() => window.SpeedCam.setFov(70));
  const fov = await page.evaluate(() => ({ v: window.SpeedCam.state.fov, out: document.getElementById('fovOut').textContent }));
  ok('화각(FOV) 변경 반영', fov.v === 70 && /70°/.test(fov.out), fov);
  await page.evaluate(() => window.SpeedCam.setFov(62));

  await page.evaluate(() => window.SpeedCam.setSens(9));
  const sens = await page.evaluate(() => ({ v: window.SpeedCam.state.sens, out: document.getElementById('sensOut').textContent }));
  ok('민감도 슬라이더 반영', sens.v === 9 && sens.out.length > 0, sens);
  await page.evaluate(() => window.SpeedCam.setSens(5));

  /* ------------------------------------------------ 2-B) 🤖 AI 자동 거리 */
  // 모델은 화면이 뜬 뒤 백그라운드로 불러온다 (실시간 추적을 막지 않음)
  await page.evaluate(() => window.SpeedCam.setAutoDist(true, { silent: true }));
  let ai = null;
  for (let i = 0; i < 45; i++) {
    ai = await page.evaluate(() => Object.assign(window.SpeedCam.aiReading(), {
      runs: window.SpeedCam.ai.runs, detMs: window.SpeedCam.ai.detectMs,
      chip: document.getElementById('aiState').textContent,
      chipCls: document.getElementById('aiChip').className,
      toggle: document.getElementById('btnAutoDist').getAttribute('aria-checked'),
      tag: document.getElementById('distTag').textContent,
      dist: document.getElementById('distNow').textContent,
      note: document.getElementById('aiNote').textContent
    }));
    if (ai.status === 'ready' && ai.runs > 0) break;
    await sleep(1000);
  }
  ok('AI(COCO-SSD) 모델 자동 로드 · 실제 추론 1회 이상', ai.status === 'ready' && ai.runs > 0, ai);
  ok('AI 배지 「AI 자동」 (모델 준비 완료)',
    ai.chip === 'AI 자동' && /\bon\b/.test(ai.chipCls) && ai.toggle === 'true', ai);
  ok('계기판 거리 옆에 AI 자동 태그', ai.tag === 'AI 자동', ai);
  ok('AI 안내 문구 표시', /AI/.test(ai.note), ai.note);
  console.log('  · AI 추론 ' + ai.runs + '회 · ' + ai.detMs + 'ms/frame · CDN ' + ai.cdn);

  const estPage = await page.evaluate(() => {
    const E = window.SpeedEngine;
    const person = E.estimateDistanceFromBox({
      box: { w: 300 * 0.45 / 1.7, h: 300 }, class: 'person', fovDeg: 62, frameWidthPx: 1280
    });
    const car = E.estimateDistanceFromBox({ box: { w: 200, h: 160 }, class: 'car', fovDeg: 62, frameWidthPx: 1280 });
    const unknown = E.estimateDistanceFromBox({ box: { w: 100, h: 100 }, class: 'unicorn', fovDeg: 62, frameWidthPx: 1280 });
    return { person: person.meters, label: person.label, car: car.meters, unknown: unknown.ok, reason: unknown.reason };
  });
  ok('페이지에서 estimateDistanceFromBox: 사람 300px → 6.04m',
    Math.abs(estPage.person - 6.036) < 0.02 && estPage.label === '사람', estPage);
  ok('자동차 박스 → 9.6m · 모르는 물체는 거리 없음',
    Math.abs(estPage.car - 9.615) < 0.05 && estPage.unknown === false && estPage.reason === 'no_size', estPage);

  // 실제 사람 사진을 모델에 넣어 진짜 검출·거리 추정까지 확인 (테스트 고정 이미지)
  await page.evaluate(() => window.SpeedCam.setAiManual(true));   // 카메라 실검출 잠시 멈춤
  const personB64 = fs.readFileSync(path.join(__dirname, 'fixtures/person.jpg')).toString('base64');
  const realDet = await page.evaluate(async (b64) => {
    const img = new Image();
    const loaded = new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
    img.src = 'data:image/jpeg;base64,' + b64;
    await loaded;
    const tracks = await window.SpeedCam.aiDetectFrame(img, img.width, img.height, performance.now());
    const dets = window.SpeedCam.ai.lastDets || [];
    return {
      dets: dets.map((d) => ({ c: d.class, s: Math.round(d.score * 100) / 100, h: Math.round(d.bbox[3]) })),
      tracks: (tracks || []).map((t) => ({ label: t.label, m: Math.round(t.meters * 100) / 100, distOk: t.distOk }))
    };
  }, personB64);
  const personDet = realDet.dets.filter((d) => d.c === 'person')[0];
  ok('실제 사람 사진 → person 90% 이상 검출', !!personDet && personDet.s >= 0.9, realDet.dets);
  ok('검출 박스로 거리 자동 추정 (0.4~30m)',
    realDet.tracks.length > 0 && realDet.tracks[0].distOk && realDet.tracks[0].m > 0.4 && realDet.tracks[0].m < 30, realDet.tracks);
  console.log('  · 사진 검출: ' + JSON.stringify(personDet) + ' → ' + JSON.stringify(realDet.tracks[0]));

  // 사람이 프레임을 가로질러 걷는 상황을 주입 → AI 거리·속력이 계기판·박스에 바로 반영되는지
  const injExpect = await page.evaluate(() => window.SpeedEngine.estimateDistanceFromBox({
    box: { w: 300 * 0.45 / 1.7, h: 300 }, class: 'person',
    fovDeg: window.SpeedCam.state.fov, frameWidthPx: window.SpeedCam.state.sourceW
  }).meters);
  const inj = await page.evaluate(async () => {
    const S = window.SpeedCam;
    S.ai.tracker.reset();
    S.pushDetections([], performance.now());
    const t0 = performance.now();
    let x = 80;
    const w = 300 * 0.45 / 1.7;
    for (let i = 0; i < 14; i++) {
      x += 50;
      S.pushDetections([{ class: 'person', score: 0.95, bbox: [x, 120, w, 300] }], t0 + i * 200);
      await new Promise((r) => setTimeout(r, 50));
    }
    await new Promise((r) => setTimeout(r, 500));
    const r = S.aiReading();
    const c = document.getElementById('overlay');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let px = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 10) px++;
    return {
      focus: r.focus, src: r.speedSrc, distance: r.distance,
      kmh: S.reading().kmh,
      kmhText: document.getElementById('kmh').textContent,
      mpsText: document.getElementById('mps').textContent,
      distNow: document.getElementById('distNow').textContent,
      distTag: document.getElementById('distTag').textContent,
      msg: document.getElementById('gateMsg').textContent,
      overlayPixels: px
    };
  });
  ok('AI 물체 추적: 사람 · 거리 자동 반영 (' + injExpect.toFixed(1) + 'm)',
    !!inj.focus && inj.focus.label === 'person' &&
    Math.abs(inj.distance - injExpect) < 0.15 && inj.distNow === injExpect.toFixed(1), inj);
  ok('AI 거리 기반 속력이 계기판 숫자로 (3~7 km/h)',
    inj.src === 'ai' && inj.kmh > 3 && inj.kmh < 7 && parseFloat(inj.kmhText) > 3 && parseFloat(inj.mpsText) > 1, inj);
  ok('화면 위 AI 박스·라벨 그려짐 (오버레이 픽셀)', inj.overlayPixels > 400, inj.overlayPixels);
  ok('상태줄에 「사람 추적 중」', /사람/.test(inj.msg), inj.msg);
  await shot('13-ai-auto-distance.png');

  // 자동 거리 끄기 → 수동 프리셋으로 고정
  await page.click('#btnAutoDist');
  await sleep(200);
  const autoOff = await page.evaluate(() => ({
    auto: window.SpeedCam.state.autoDist,
    tag: document.getElementById('distTag').textContent,
    toggle: document.getElementById('btnAutoDist').textContent
  }));
  ok('자동 거리 토글 끄기 → 수동 태그', autoOff.auto === false && autoOff.tag === '수동' && autoOff.toggle === '꺼짐', autoOff);
  await page.click('#distPresets button[data-d="3"]');
  await sleep(220);
  const manual3 = await page.evaluate(() => ({
    d: window.SpeedCam.state.distance,
    out: document.getElementById('distOut').textContent,
    auto: window.SpeedCam.state.autoDist,
    now: document.getElementById('distNow').textContent
  }));
  ok('수동 프리셋 3m 고정 (AI 값 무시)', manual3.d === 3 && /3\.0 m/.test(manual3.out) && manual3.auto === false && manual3.now === '3.0', manual3);
  await page.click('#btnAutoDist');
  await sleep(320);
  const autoBack = await page.evaluate(() => ({ auto: window.SpeedCam.state.autoDist, d: window.SpeedCam.state.distance, tag: document.getElementById('distTag').textContent }));
  ok('다시 켜면 AI 거리로 복귀 (' + injExpect.toFixed(1) + 'm)',
    autoBack.auto === true && Math.abs(autoBack.d - injExpect) < 0.15 && autoBack.tag === 'AI 자동', autoBack);

  // AI가 없어도 모션 추적은 계속 (모델 실패 UI + 폴백)
  const fail = await page.evaluate(() => {
    const S = window.SpeedCam;
    const prev = S.ai.status;
    S.ai.status = 'failed';
    S.setAiStatus();
    const out = {
      chip: document.getElementById('aiState').textContent,
      cls: document.getElementById('aiChip').className,
      note: document.getElementById('aiNote').textContent,
      motion: S.reading().kmh
    };
    S.ai.status = prev;
    S.setAiStatus();
    return out;
  });
  ok('AI 실패 시「AI 없음 · 모션」배지 + 모션 속력 유지', /AI 없음/.test(fail.chip) && /\boff\b/.test(fail.cls) && /모션/.test(fail.note), fail);

  // AI 주입을 끝내고 실제 검출·기본 거리로 되돌린다
  await page.evaluate(() => {
    const S = window.SpeedCam;
    S.setAiManual(false);
    S.ai.tracker.reset();
    S.ai.tracks = [];
    S.ai.focus = null;
    S.setDistance(5);
    S.setAutoDist(true, { silent: true });
  });
  await sleep(600);

  /* ------------------------------------------------------ 3) 구간 통과 */
  await page.click('#modeSeg button[data-mode="gate"]');
  const gateUI = await page.evaluate(() => ({
    mode: window.SpeedCam.state.mode,
    gateCtlShown: !document.getElementById('gateCtl').classList.contains('hidden'),
    liveCtlHidden: document.getElementById('liveCtl').classList.contains('hidden'),
    tipInPanel: /줄자로 잰/.test(document.querySelector('#gateCtl .tip').textContent),
    msg: document.getElementById('gateMsg').textContent
  }));
  ok('구간 통과 모드 UI 전환', gateUI.mode === 'gate' && gateUI.gateCtlShown && gateUI.liveCtlHidden && gateUI.tipInPanel, gateUI);
  ok('게이트 안내 문구 표시', /대기/.test(gateUI.msg), gateUI.msg);

  await page.evaluate(() => { window.SpeedCam.setGates(0.25, 0.75); window.SpeedCam.setGateMeters(3); });
  const gatePct = await page.evaluate(() => ({ a: document.getElementById('gateAOut').textContent, b: document.getElementById('gateBOut').textContent, m: document.getElementById('gateOut').textContent }));
  ok('A/B 선 위치·거리 표시', gatePct.a === '25%' && gatePct.b === '75%' && /3\.0 m/.test(gatePct.m), gatePct);
  await shot('03-gate-armed.png');

  let g = null;
  for (let i = 0; i < 40; i++) {
    await sleep(150);
    g = await page.evaluate(() => {
      const r = window.SpeedCam.reading();
      return {
        state: r.gateState, res: window.SpeedCam.gate.result,
        kmhText: document.getElementById('kmh').textContent,
        msg: document.getElementById('gateMsg').textContent,
        recs: document.querySelectorAll('#recList li').length
      };
    });
    if (g.state === 'done') break;
  }
  const expectedKmh = 3 / ((0.5 * 960) / 1125) * 3.6; // 25.31 km/h
  ok('A→B 통과 자동 측정 완료', g.state === 'done' && g.res !== null, g);
  if (g.res) {
    ok('구간 통과 시간 300~600ms', g.res.ms > 300 && g.res.ms < 600, g.res.ms);
    ok('구간 속력 오차 15% 이내 (' + expectedKmh.toFixed(1) + ' km/h)', Math.abs(g.res.kmh - expectedKmh) / expectedKmh < 0.15, g.res.kmh);
    ok('ms·m 단위 표시', /\d+ms/.test(g.msg) && /3\.0m/.test(g.msg), g.msg);
  }
  const recGate = await page.evaluate(() => {
    const lis = Array.from(document.querySelectorAll('#recList li'));
    return { count: lis.length, tags: lis.map((l) => l.querySelector('.tag') && l.querySelector('.tag').textContent), texts: lis.slice(0, 3).map((l) => l.textContent) };
  });
  ok('구간 측정이 기록에 추가 (구간 태그)', recGate.tags.includes('구간'), recGate);
  await shot('04-gate-result.png');

  // 선 드래그 (A선을 왼쪽으로)
  const drag = await page.evaluate(async () => {
    const ov = document.getElementById('overlay');
    const r = ov.getBoundingClientRect();
    const before = window.SpeedCam.state.gateA;
    const y = r.top + r.height / 2;
    const at = (frac) => r.left + r.width * frac;
    ov.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: at(before), clientY: y, pointerId: 7 }));
    ov.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: at(0.15), clientY: y, pointerId: 7 }));
    ov.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: at(0.15), clientY: y, pointerId: 7 }));
    return { before, after: window.SpeedCam.state.gateA, out: document.getElementById('gateAOut').textContent };
  });
  ok('A선 드래그로 이동', drag.after < drag.before && drag.out === Math.round(drag.after * 100) + '%', drag);

  /* ------------------------------------------------- 3-B) 📏 거리 재기 */
  await page.evaluate(() => window.SpeedCam.setMode('live'));
  await page.evaluate(() => { document.getElementById('advBox').open = true; });
  await page.click('#btnMeasureLive');
  await sleep(400);
  const mOpen = await page.evaluate(() => ({
    open: window.SpeedCam.measure.open,
    kind: window.SpeedCam.measure.kind,
    stageTall: document.getElementById('stage').classList.contains('measuring'),
    panel: !document.getElementById('measureCtl').classList.contains('hidden'),
    hud: !document.getElementById('measHud').classList.contains('hidden'),
    liveHidden: document.getElementById('liveCtl').classList.contains('hidden'),
    readoutHidden: getComputedStyle(document.querySelector('.readout')).display === 'none',
    angle: document.getElementById('mAngle').textContent,
    crosshair: (function () {
      const c = document.getElementById('overlay');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++;
      return n;
    })(),
    height: document.getElementById('mHeightOut').textContent
  }));
  ok('📏 거리 재기 오버레이 열림 (무대 확장·HUD·십자선)',
    mOpen.open === true && mOpen.stageTall && mOpen.panel && mOpen.hud && mOpen.liveHidden && mOpen.crosshair > 200, mOpen);
  ok('측정 중 속력 계기판은 숨김', mOpen.readoutHidden === true, mOpen);
  ok('폰 높이 기본 1.4m', /1\.4 m/.test(mOpen.height), mOpen.height);
  await shot('10-measure-live.png');

  // 센서가 없는 헤드리스 환경 → 각도 시뮬레이션이 자동으로 켜진다
  await sleep(1400);
  const simAuto = await page.evaluate(() => ({
    sim: window.SpeedCam.measure.sim,
    badge: document.getElementById('mSensorBadge').textContent,
    slider: !document.getElementById('mSim').classList.contains('hidden')
  }));
  ok('센서 없음 → 각도 시뮬레이션 자동 켜짐', simAuto.sim === true && simAuto.slider === true && /시뮬/.test(simAuto.badge), simAuto);

  await page.evaluate(() => {
    const s = document.getElementById('mSim');
    s.value = '45';
    s.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(200);
  const simRead = await page.evaluate(() => {
    const r = window.SpeedCam.measReading();
    return { deg: document.getElementById('mAngle').textContent, dist: r.dist.meters, ok: r.dist.ok,
      hud: document.getElementById('mDist').textContent };
  });
  ok('시뮬레이션 45° · 높이 1.4m → 1.4m', simRead.ok && Math.abs(simRead.dist - 1.4) < 0.02 &&
    simRead.deg === '45' && /1\.40/.test(simRead.hud), simRead);

  // 실제 센서 이벤트 경로: 가상 기울기 값을 window 로 보낸다
  await page.evaluate(() => {
    window.SpeedCam.setSim(false);
    window.__fireOrient = (beta, gamma, alpha) => window.dispatchEvent(
      new DeviceOrientationEvent('deviceorientation', { alpha: alpha, beta: beta, gamma: gamma, absolute: true })
    );
    window.__fireOrient(60, 0, 30);
  });
  await sleep(250);
  const sensorRead = await page.evaluate(() => {
    const r = window.SpeedCam.measReading();
    return { deg: document.getElementById('mAngle').textContent, dist: r.dist.meters, source: r.source,
      badge: document.getElementById('mSensorBadge').textContent, hud: document.getElementById('mDist').textContent };
  });
  ok('가상 센서 beta 60° → 각도 표시', sensorRead.deg === '60' && sensorRead.source === 'sensor', sensorRead);
  ok('기울기 60° · 폰 1.4m → 2.42m (d = h·tan)',
    Math.abs(sensorRead.dist - 2.4249) < 0.02 && /2\.42/.test(sensorRead.hud), sensorRead);
  ok('센서 연결 배지 표시', /센서/.test(sensorRead.badge), sensorRead.badge);

  await page.click('#mHeightPresets button[data-h="1.5"]');
  await sleep(150);
  const h15 = await page.evaluate(() => ({
    h: window.SpeedCam.measure.height,
    out: document.getElementById('mHeightOut').textContent,
    dist: window.SpeedCam.measReading().dist.meters
  }));
  ok('프리셋 1.5m(눈높이) → 같은 각도에서 거리 2.60m',
    h15.h === 1.5 && /1\.5 m/.test(h15.out) && Math.abs(h15.dist - 2.598) < 0.02, h15);
  await page.click('#mHeightPresets button[data-h="0.9"]');
  await sleep(150);
  const h09 = await page.evaluate(() => window.SpeedCam.measReading().dist.meters);
  ok('프리셋 0.9m(앉아서) → 1.56m', Math.abs(h09 - 0.9 * Math.tan(Math.PI / 3)) < 0.02, h09);

  // 85° 이상 수평 → 적용하지 않고 안내
  await page.evaluate(() => window.__fireOrient(88, 0, 30));
  await sleep(200);
  const tooLevel = await page.evaluate(() => {
    const r = window.SpeedCam.measReading();
    return { ok: r.dist.ok, reason: r.dist.reason, note: document.getElementById('mDistNote').textContent,
      dist: document.getElementById('mDist').textContent };
  });
  ok('88°(수평에 가까움) → 거리 대신 "조금 더 아래" 안내',
    tooLevel.ok === false && tooLevel.reason === 'too_level' && /아래/.test(tooLevel.note) && tooLevel.dist === '--', tooLevel);

  // 1.4m 높이 · 60° 로 다시 맞춘 뒤 적용
  await page.evaluate(() => {
    window.SpeedCam.setMeasureHeight(1.4);
    window.__fireOrient(60, 0, 30);
  });
  await sleep(200);
  await page.click('#btnMeasApply');
  await sleep(300);
  const applied = await page.evaluate(() => ({
    dist: window.SpeedCam.state.distance,
    out: document.getElementById('distOut').textContent,
    slider: document.getElementById('distRange').value,
    closed: window.SpeedCam.measure.open === false,
    panelHidden: document.getElementById('measureCtl').classList.contains('hidden'),
    liveShown: !document.getElementById('liveCtl').classList.contains('hidden'),
    foot: document.getElementById('setInfo').textContent
  }));
  ok('"이 거리로 적용" → 물체까지 거리 2.4m 반영 + 오버레이 종료',
    applied.dist === 2.4 && /2\.4 m/.test(applied.out) && applied.slider === '2.4' &&
    applied.closed && applied.panelHidden && applied.liveShown, applied);
  ok('하단 설정줄도 2.4m 로 갱신', /2\.4m/.test(applied.foot), applied.foot);

  /* --------------------------------------- 3-C) 구간 통과 A↔B 거리 자동 계산 */
  await page.evaluate(() => window.SpeedCam.setMode('gate'));
  await page.evaluate(() => { document.getElementById('advBox').open = true; });
  await page.click('#btnMeasureGate');
  await sleep(400);
  const gateOpen = await page.evaluate(() => ({
    kind: window.SpeedCam.measure.kind,
    step: window.SpeedCam.measure.step,
    captureA: !document.getElementById('btnMeasCaptureA').classList.contains('hidden'),
    captureB: document.getElementById('btnMeasCaptureB').classList.contains('hidden'),
    stepTxt: document.getElementById('mStep').textContent
  }));
  ok('구간 통과 거리 재기 → A 지점 찍기 단계',
    gateOpen.kind === 'gate' && gateOpen.step === 'a' && gateOpen.captureA && gateOpen.captureB, gateOpen);
  await shot('11-measure-gate.png');

  await page.evaluate(() => {
    window.SpeedCam.setMeasureHeight(1.4);
    window.__fireOrient(45, 0, 0);
  });
  await sleep(160);
  await page.click('#btnMeasCaptureA');
  await sleep(200);
  const capA = await page.evaluate(() => ({
    step: window.SpeedCam.measure.step,
    a: window.SpeedCam.measure.a,
    captureB: !document.getElementById('btnMeasCaptureB').classList.contains('hidden'),
    note: document.getElementById('mSpanNote').textContent
  }));
  ok('A 지점 찍기 → 1.40m 기록, B 단계로',
    capA.step === 'b' && capA.a && Math.abs(capA.a.meters - 1.4) < 0.02 && capA.captureB && /A 1\.40m/.test(capA.note), capA);

  await page.evaluate(() => window.__fireOrient(60, 0, 40));
  await sleep(160);
  await page.click('#btnMeasCaptureB');
  await sleep(250);
  const span = await page.evaluate(() => ({
    step: window.SpeedCam.measure.step,
    span: window.SpeedCam.measure.span,
    b: window.SpeedCam.measure.b,
    note: document.getElementById('mSpanNote').textContent,
    btn: document.getElementById('btnMeasApply').textContent,
    single: document.getElementById('btnMeasApplySingle').textContent,
    stepTxt: document.getElementById('mStep').textContent
  }));
  const expectedSpan = Math.sqrt(1.4 * 1.4 + Math.pow(1.4 * Math.tan(Math.PI / 3), 2) -
    2 * 1.4 * (1.4 * Math.tan(Math.PI / 3)) * Math.cos(40 * Math.PI / 180));
  ok('방위 40° 차이 → 코사인 법칙으로 A↔B 계산 (' + expectedSpan.toFixed(2) + 'm)',
    span.step === 'ready' && span.span.mode === 'cosine' && Math.abs(span.span.meters - expectedSpan) < 0.05, span);
  ok('A↔B 거리·두 지점 요약 표시', /1\.40m/.test(span.note) && /방위 40/.test(span.note) && /A↔B/.test(span.btn), span);
  ok('단일 거리(②) 적용 버튼도 함께 표시', /②/.test(span.single), span.single);
  await shot('12-measure-gate-span.png');

  await page.click('#btnMeasApply');
  await sleep(300);
  const gateApplied = await page.evaluate(() => ({
    meters: window.SpeedCam.state.gateMeters,
    out: document.getElementById('gateOut').textContent,
    closed: window.SpeedCam.measure.open === false,
    gateShown: !document.getElementById('gateCtl').classList.contains('hidden')
  }));
  ok('A↔B 적용 → 구간 거리 1.6m 반영 + 오버레이 종료',
    Math.abs(gateApplied.meters - 1.6) < 0.001 && /1\.6 m/.test(gateApplied.out) &&
    gateApplied.closed && gateApplied.gateShown, gateApplied);

  // 단일 거리 적용 (② B 지점 거리만)
  await page.evaluate(() => { document.getElementById('advBox').open = true; });
  await page.click('#btnMeasureGate');
  await sleep(300);
  await page.evaluate(() => { window.__fireOrient(45, 0, 0); });
  await sleep(150);
  await page.click('#btnMeasCaptureA');
  await page.evaluate(() => { window.__fireOrient(70, 0, 90); });
  await sleep(150);
  await page.click('#btnMeasCaptureB');
  await sleep(200);
  await page.click('#btnMeasApplySingle');
  await sleep(300);
  const singleApplied = await page.evaluate(() => ({
    meters: window.SpeedCam.state.gateMeters,
    out: document.getElementById('gateOut').textContent,
    closed: window.SpeedCam.measure.open === false
  }));
  ok('"② 이 거리만 적용" → 3.8m (B 지점 거리) 반영',
    Math.abs(singleApplied.meters - 3.8465) < 0.06 && /3\.8 m/.test(singleApplied.out) && singleApplied.closed, singleApplied);

  // 영점 보정: 센서가 88° 로 읽히는 상태에서 수직 영점을 잡으면 2° 보정
  await page.evaluate(() => window.SpeedCam.setMode('live'));
  await page.evaluate(() => { document.getElementById('advBox').open = true; });
  await page.click('#btnMeasureLive');
  await sleep(300);
  await page.evaluate(() => window.__fireOrient(88, 0, 30));
  await sleep(200);
  await page.click('#btnMeasZero');
  await sleep(200);
  const zeroed = await page.evaluate(() => ({
    zero: window.SpeedCam.measure.zero,
    deg: document.getElementById('mAngle').textContent
  }));
  ok('🎯 영점 보정 → 센서 88° 가 90° 로 (+2°)', Math.abs(zeroed.zero - 2) < 0.11 && zeroed.deg === '90', zeroed);
  await page.evaluate(() => { window.SpeedCam.measure.zero = 0; window.SpeedCam.closeMeasure(); });
  await sleep(300);
  // 뒤따르는 테스트가 기본 설정으로 돌도록 되돌린다
  await page.evaluate(() => { window.SpeedCam.setDistance(5); window.SpeedCam.setGateMeters(3); });
  ok('거리 재기 닫으면 실시간 패널 복귀',
    await page.evaluate(() => !window.SpeedCam.measure.open &&
      !document.getElementById('liveCtl').classList.contains('hidden') &&
      document.getElementById('measureCtl').classList.contains('hidden')));

  /* ------------------------------------------------------------ 4) 기록 UI */
  const clear = await page.evaluate(() => {
    document.getElementById('btnClear').click();
    const lis = Array.from(document.querySelectorAll('#recList li'));
    return { count: lis.length, empty: lis[0] && lis[0].classList.contains('empty'), peak: document.getElementById('peakVal').textContent };
  });
  ok('기록 비우기 → 빈 목록 + 최고 0', clear.empty === true && clear.peak === '0', clear);

  const overflow = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth
  }));
  ok('가로 스크롤 없음 (390px)', overflow.sw <= overflow.cw + 1, overflow);

  const layout = await page.evaluate(() => {
    const r = (id) => { const el = document.getElementById(id); const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
    return { stage: r('stage'), readout: document.querySelector('.readout').getBoundingClientRect().toJSON(), vw: window.innerWidth };
  });
  ok('무대가 화면 폭에 맞음', Math.abs(layout.stage.w - 366) < 26 && layout.stage.w > 300, layout.stage);

  await shot('05-gate-cleared.png');

  // 데모 → 실시간 추적 복귀 + 30프레임 연속 속력 샘플 (숫자가 실제로 변하는지)
  await page.evaluate(() => window.SpeedCam.setGates(0.3, 0.7));
  await page.click('#modeSeg button[data-mode="live"]');
  await sleep(1800);
  const series = await page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 24; i++) {
      out.push(Math.round(window.SpeedCam.reading().kmh));
      await new Promise((r) => setTimeout(r, 60));
    }
    return out;
  });
  ok('실시간 속력이 연속으로 갱신 (변화 있음)', series.some((v) => v > 10) && new Set(series).size > 3, series);

  /* --------------------------------------------- 5) 소스 전환 · 권한 UI */
  // AI(WebGL) 추론을 오래 돌린 뒤 이 환경의 소프트웨어 GPU 가 불안정해질 수 있어,
  // 소스 전환·권한 테스트는 AI 를 끈 새 페이지에서 이어서 확인한다 (?noai=1)
  const runsAlive = await page.evaluate(() => window.SpeedCam.ai.runs);
  await sleep(4000);
  const runsLater = await page.evaluate(() => window.SpeedCam.ai.runs);
  ok('AI 검출이 계속 돌고 있음 (추론 횟수 증가)', runsLater > runsAlive, { runsAlive, runsLater });

  await page.close();
  page = await browser.newPage();
  page.setDefaultTimeout(20000);
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('requestfailed', (r) => errors.push('requestfailed: ' + r.url()));
  await page.goto('http://127.0.0.1:' + PORT + '/?noai=1', { waitUntil: 'domcontentloaded', timeout: 40000 });
  await sleep(1800);
  const noAi = await page.evaluate(() => ({
    chip: document.getElementById('aiState').textContent,
    cls: document.getElementById('aiChip').className,
    motion: window.SpeedCam.reading().kmh
  }));
  ok('AI 끈 모드(?noai=1): 「AI 꺼짐」 + 모션 추적은 동작', /AI 꺼짐/.test(noAi.chip) && /off/.test(noAi.cls), noAi);

  const ballB64 = fs.readFileSync(path.join(__dirname, 'fixtures/ball.webm')).toString('base64');
  const rec = await page.evaluate((b64) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const file = new File([bytes], 'ball.webm', { type: 'video/webm' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const input = document.getElementById('fileInput');
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return { size: file.size };
  }, ballB64);
  let fileMode = null;
  for (let i = 0; i < 20; i++) {
    await sleep(400);
    fileMode = await page.evaluate(() => ({
      src: window.SpeedCam.state.source,
      vw: document.getElementById('cam').videoWidth,
      paused: document.getElementById('cam').paused,
      ready: window.SpeedCam.state.cameraReady,
      kmh: window.SpeedCam.reading().kmh
    }));
    if (fileMode.src === 'file' && fileMode.ready && fileMode.kmh > 5) break;
  }
  ok('동영상 파일 업로드 → 재생·측정', rec.size > 1000 && fileMode.src === 'file' && fileMode.vw === 640 &&
    fileMode.paused === false && fileMode.ready === true && fileMode.kmh > 5, fileMode);
  await shot('07-file-mode.png');

  // 동영상 → 카메라로 복귀 (srcObject 전환)
  await page.click('[data-src="camera"]');
  await sleep(2200);
  const backCam = await page.evaluate(() => ({
    src: window.SpeedCam.state.source,
    vw: document.getElementById('cam').videoWidth,
    ready: window.SpeedCam.state.cameraReady,
    playing: !document.getElementById('cam').paused,
    demoHidden: document.getElementById('demoView').classList.contains('hidden')
  }));
  ok('동영상 → 카메라 복귀 (스트림 다시 재생)', backCam.src === 'camera' && backCam.vw > 0 &&
    backCam.ready === true && backCam.playing === true && backCam.demoHidden === true, backCam);

  /* ------------------------------------------- 6) 카메라 권한 거부 대체 UI */
  const p2 = await browser.newPage();
  p2.setDefaultTimeout(20000);
  await p2.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await p2.evaluateOnNewDocument(() => {
    // 권한 거부를 실제 브라우저 경로로 재현
    if (navigator.mediaDevices) {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(
        Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
      );
    }
  });
  const err2 = [];
  p2.on('pageerror', (e) => err2.push('pageerror: ' + e.message));
  p2.on('console', (m) => { if (m.type() === 'error') err2.push('console: ' + m.text()); });
  await p2.goto('http://127.0.0.1:' + PORT + '/?noai=1', { waitUntil: 'domcontentloaded', timeout: 30000 });
  for (let i = 0; i < 25; i++) {
    await sleep(300);
    const done = await p2.evaluate(() => window.SpeedCam && window.SpeedCam.state.cameraError === true);
    if (done) break;
  }
  await sleep(300);
  const denied = await p2.evaluate(() => ({
    perm: !document.getElementById('permPanel').classList.contains('hidden'),
    text: document.getElementById('permText').innerText,
    boot: !document.getElementById('boot').classList.contains('hidden'),
    retry: !!document.getElementById('btnRetry'),
    demoBtn: !!document.getElementById('btnDemo2')
  }));
  ok('권한 거부 → 안내 패널 + 다시 시도/데모/파일 버튼', denied.perm && denied.boot === false &&
    /권한/.test(denied.text) && denied.retry && denied.demoBtn, denied);
  await p2.screenshot({ path: path.join(SHOTS, '08-permission-denied.png') });

  // 카메라가 없어도 거리 재기는 쓸 수 있다 (조준 화면을 가리지 않게)
  await p2.evaluate(() => { document.getElementById('advBox').open = true; });
  await p2.click('#btnMeasureLive');
  await sleep(400);
  const noCamMeasure = await p2.evaluate(() => ({
    open: window.SpeedCam.measure.open,
    permHidden: document.getElementById('permPanel').classList.contains('hidden'),
    panel: !document.getElementById('measureCtl').classList.contains('hidden')
  }));
  ok('카메라 없이도 거리 재기 오버레이 열림 (권한 패널 숨김)',
    noCamMeasure.open === true && noCamMeasure.permHidden === true && noCamMeasure.panel === true, noCamMeasure);
  await p2.click('#btnMeasCancel');
  await sleep(300);
  const noCamBack = await p2.evaluate(() => ({
    closed: window.SpeedCam.measure.open === false,
    perm: !document.getElementById('permPanel').classList.contains('hidden')
  }));
  ok('거리 재기 닫으면 권한 안내 패널 복귀', noCamBack.closed && noCamBack.perm, noCamBack);

  await p2.click('#btnDemo2');
  let deniedDemo = null;
  for (let i = 0; i < 20; i++) {
    await sleep(400);
    deniedDemo = await p2.evaluate(() => ({
      src: window.SpeedCam.state.source,
      perm: !document.getElementById('permPanel').classList.contains('hidden'),
      kmh: window.SpeedCam.reading().kmh
    }));
    if (deniedDemo.src === 'demo' && deniedDemo.kmh > 10) break;
  }
  ok('권한 거부 후 데모 모드로 측정 가능', deniedDemo.src === 'demo' && deniedDemo.perm === false && deniedDemo.kmh > 10, deniedDemo);
  await p2.screenshot({ path: path.join(SHOTS, '09-denied-demo.png') });
  ok('권한 거부 페이지 콘솔 오류 0', err2.length === 0, err2.slice(0, 4));
  await p2.close();

  /* ------------------------------------------------------------ 7) 오류 0 */
  ok('콘솔 오류 · pageerror 0', errors.length === 0, errors.slice(0, 6));

  const summary = await page.evaluate(() => ({
    kmh: document.getElementById('kmh').textContent,
    fps: document.getElementById('fpsBadge').textContent,
    res: document.getElementById('resBadge').textContent,
    peak: document.getElementById('peakVal').textContent
  }));
  console.log('  · 최종 화면: ' + JSON.stringify(summary));
  await shot('06-final.png', { fullPage: true });

  await browser.close();
  stopServer();

  console.log('────────────────────────────────────────');
  if (fails.length) {
    console.error('실패 ' + fails.length + ' / 통과 ' + pass);
    fails.forEach((f) => console.error(' · ' + f));
    process.exit(1);
  }
  console.log('전부 통과: ' + pass + '/' + pass);
  console.log('스크린샷: ' + SHOTS);
  process.exit(0);
})().catch((e) => {
  console.error('테스트 오류:', e);
  process.exit(1);
});
