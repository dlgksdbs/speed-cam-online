'use strict';

/* =============================================================================
   SPEED CAM · 단위 테스트 (Node 만으로 실행 — 브라우저 불필요)
   - 픽셀 ↔ 미터 변환 (거리·화각)
   - 프레임 차이 감지 + 연결 영역(blob)
   - 추적기(px/s 스무딩)
   - 구간 통과 게이트(선형 보간 시간 측정)
   실행: node test/unit.js
   ============================================================================= */

const assert = require('assert');
const E = require('../docs/engine.js');

let pass = 0;
const fails = [];
function ok(name, fn) {
  try {
    fn();
    pass++;
    console.log('  ✓ ' + name);
  } catch (e) {
    fails.push({ name, err: e });
    console.log('  ✗ ' + name + ' → ' + e.message);
  }
}
function near(actual, expected, tol, label) {
  const d = Math.abs(actual - expected);
  assert.ok(d <= tol, (label || '') + ' 기대 ' + expected + ' ±' + tol + ', 실제 ' + actual);
}

function frame(w, h, boxes, base) {
  const d = new Uint8ClampedArray(w * h * 4);
  const b = base == null ? 18 : base;
  for (let i = 0; i < w * h; i++) {
    d[i * 4] = b; d[i * 4 + 1] = b; d[i * 4 + 2] = b; d[i * 4 + 3] = 255;
  }
  boxes.forEach((r) => {
    for (let y = r.y; y < r.y + r.h; y++) {
      for (let x = r.x; x < r.x + r.w; x++) {
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const i = (y * w + x) * 4;
        d[i] = 235; d[i + 1] = 235; d[i + 2] = 235;
      }
    }
  });
  return d;
}

console.log('\n[1] 거리·화각 → 미터 변환');
ok('5m · 62° · 1280px → 213.0 px/m', () => {
  near(E.pxPerMeter(5, 62, 1280), 213.03, 0.2, 'pxPerMeter');
});
ok('213 px/s → 약 1 m/s (3.6 km/h)', () => {
  const s = E.toSpeeds(213.03, { distanceM: 5, fovDeg: 62, frameWidthPx: 1280 });
  near(s.mps, 1.0, 0.01, 'mps');
  near(s.kmh, 3.6, 0.05, 'kmh');
});
ok('거리가 2배면 같은 픽셀 이동 = 2배 속력', () => {
  const a = E.toSpeeds(500, { distanceM: 5, fovDeg: 62, frameWidthPx: 1280 });
  const b = E.toSpeeds(500, { distanceM: 10, fovDeg: 62, frameWidthPx: 1280 });
  near(b.mps / a.mps, 2, 0.001, '배율');
});
ok('거리 0 이면 0 (NaN 없음)', () => {
  const s = E.toSpeeds(500, { distanceM: 0, fovDeg: 62, frameWidthPx: 1280 });
  assert.strictEqual(s.mps, 0);
  assert.strictEqual(s.kmh, 0);
});

console.log('\n[2] 프레임 차이 감지 (blob)');
ok('움직이는 12×12 사각형: 앞/뒤 가장자리를 한 덩어리로 합친다', () => {
  const det = new E.Detector({ width: 160, height: 90, minArea: 12 });
  det.detect(frame(160, 90, [{ x: 20, y: 40, w: 12, h: 12 }]), 20);
  const list = det.detect(frame(160, 90, [{ x: 26, y: 40, w: 12, h: 12 }]), 20);
  assert.strictEqual(list.length, 1, '덩어리 ' + list.length + '개');
  const b = list[0];
  near(b.cx, 28.5, 3, '중심 x');
  near(b.cy, 46, 3.5, '중심 y');
  assert.ok(b.w >= 12, '폭 ' + b.w);
  assert.ok(b.area >= 24, '면적 ' + b.area);
});
ok('덩어리 중심이 실제 이동량만큼 움직인다', () => {
  const det = new E.Detector({ width: 160, height: 90, minArea: 12 });
  det.detect(frame(160, 90, [{ x: 20, y: 40, w: 12, h: 12 }]), 20);
  let prev = null, dx = [];
  for (let i = 1; i <= 8; i++) {
    const list = det.detect(frame(160, 90, [{ x: 20 + i * 6, y: 40, w: 12, h: 12 }]), 20);
    if (prev && list[0]) dx.push(list[0].cx - prev);
    if (list[0]) prev = list[0].cx;
  }
  assert.ok(dx.length > 4, '샘플 ' + dx.length);
  const avg = dx.reduce((a, b) => a + b, 0) / dx.length;
  near(avg, 6, 1.2, '프레임당 이동');
});
ok('정지 화면(같은 프레임)에서는 blob 0', () => {
  const det = new E.Detector({ width: 160, height: 90, minArea: 12 });
  const f = frame(160, 90, [{ x: 40, y: 30, w: 20, h: 20 }]);
  det.detect(f, 20);
  assert.strictEqual(det.detect(f, 20).length, 0);
});
ok('작은 노이즈(임계값 이하)는 무시', () => {
  const det = new E.Detector({ width: 160, height: 90, minArea: 12 });
  det.detect(frame(160, 90, [], 100), 25);
  assert.strictEqual(det.detect(frame(160, 90, [], 112), 25).length, 0);
});

console.log('\n[3] 추적기 속도 (px/s)');
ok('4px/프레임 · 30fps → 약 120 px/s', () => {
  const det = new E.Detector({ width: 160, height: 90, minArea: 12 });
  const tr = new E.Tracker();
  let t = 0, x = 10, speed = 0;
  det.detect(frame(160, 90, [{ x: x, y: 40, w: 12, h: 12 }]), 20);
  for (let i = 0; i < 24; i++) {
    t += 33.34;
    x += 4;
    const list = det.detect(frame(160, 90, [{ x: x, y: 40, w: 12, h: 12 }]), 20);
    tr.update(list[0] || null, t, 160);
    speed = tr.speed();
  }
  near(speed, 120, 22, 'px/s');
});

console.log('\n[4] 구간 통과 게이트');
ok('A→B 통과 시간·속력 (보간)', () => {
  const g = new E.Gate({ A: 0.3, B: 0.7, meters: 3 });
  let t = 0, finish = null;
  for (let x = 0.1; x <= 0.92; x += 0.02) {
    const ev = g.update(x, t);
    if (ev && ev.type === 'finish') finish = ev;
    t += 16.67;
  }
  assert.ok(finish, 'finish 이벤트 없음');
  const expectedMs = (0.4 / 0.02) * 16.67; // 333.4ms
  near(finish.ms, expectedMs, 1.0, 'ms');
  near(finish.kmh, 3 / (expectedMs / 1000) * 3.6, 0.3, 'kmh');
});
ok('반대 방향(B→A)은 측정하지 않는다', () => {
  const g = new E.Gate({ A: 0.3, B: 0.7, meters: 3 });
  let t = 0, finish = null;
  for (let x = 0.95; x >= 0.05; x -= 0.02) {
    const ev = g.update(x, t);
    if (ev && ev.type === 'finish') finish = ev;
    t += 16.67;
  }
  assert.strictEqual(finish, null);
});
ok('A 앞으로 돌아오면 다시 측정(재장전)', () => {
  const g = new E.Gate({ A: 0.3, B: 0.7, meters: 3 });
  let t = 0, count = 0;
  const run = () => {
    for (let x = 0.05; x <= 0.9; x += 0.05) {
      const ev = g.update(x, t);
      if (ev && ev.type === 'finish') count++;
      t += 20;
    }
  };
  run(); run();
  assert.strictEqual(count, 2);
});
ok('거리 5m 면 같은 시간에 속력도 5/3배', () => {
  const mk = (m) => {
    const g = new E.Gate({ A: 0.3, B: 0.7, meters: m });
    let t = 0, r = null;
    for (let x = 0.1; x <= 0.9; x += 0.02) {
      const ev = g.update(x, t);
      if (ev && ev.type === 'finish') r = ev;
      t += 16.67;
    }
    return r;
  };
  const a = mk(3), b = mk(5);
  near(b.kmh / a.kmh, 5 / 3, 0.001, '배율');
});

console.log('\n[5] 회귀: 1280×720 프레임에서 1500px/s 물체');
ok('px→m 변환이 소스 해상도 기준으로 일관적', () => {
  // 160px 처리 캔버스에서 187.5px/s = 1280px 프레임에서 1500px/s
  const scale = 1280 / 160;
  const s = E.toSpeeds(187.5 * scale, { distanceM: 5, fovDeg: 62, frameWidthPx: 1280 });
  near(s.mps, 7.04, 0.05, 'mps');
  near(s.kmh, 25.35, 0.2, 'kmh');
});

console.log('\n[6] 기울기 거리 재기 (AR 자 원리)');
ok('폰을 수직 아래로: 0° / 정면: 90° / 45°', () => {
  near(E.tiltFromOrientation(0, 0), 0, 0.01, '0°');
  near(E.tiltFromOrientation(90, 0), 90, 0.01, '90°');
  near(E.tiltFromOrientation(45, 0), 45, 0.01, '45°');
  near(E.tiltFromOrientation(-60, 0), 60, 0.01, '뒤로 젖힘도 절대 각');
});
ok('좌우로 기울면(gamma) 그만큼 더 아래를 본다', () => {
  near(E.tiltFromOrientation(60, 30), 64.34, 0.1, 'beta60·gamma30');
  near(E.tiltFromOrientation(90, 90), 90, 0.01, '가로로 누움');
});
ok('센서 값이 없으면 null', () => {
  assert.strictEqual(E.tiltFromOrientation(null, 0), null);
  assert.strictEqual(E.tiltFromOrientation(10, undefined), null);
});
ok('d = h · tan(beta) — 1.4m 폰을 45° 내리면 1.4m', () => {
  const r = E.tiltDistance({ heightM: 1.4, tiltDeg: 45 });
  assert.strictEqual(r.ok, true);
  near(r.meters, 1.4, 0.001, '45°');
});
ok('60° → 2.42m / 30° → 0.81m', () => {
  near(E.tiltDistance({ heightM: 1.4, tiltDeg: 60 }).meters, 2.4249, 0.002, '60°');
  near(E.tiltDistance({ heightM: 1.4, tiltDeg: 30 }).meters, 0.8083, 0.002, '30°');
});
ok('85° 이상 수평 → 적용하지 않고 안내(too_level)', () => {
  const r = E.tiltDistance({ heightM: 1.4, tiltDeg: 86 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'too_level');
});
ok('발밑(2°)은 최소 0.3m 로 (too_down)', () => {
  const r = E.tiltDistance({ heightM: 1.4, tiltDeg: 2 });
  assert.strictEqual(r.ok, true);
  near(r.meters, 0.3, 0.0001, '최소 클램프');
  assert.strictEqual(r.reason, 'too_down');
});
ok('최대 거리를 넘으면 잘라 낸다 (clamped)', () => {
  const r = E.tiltDistance({ heightM: 1.4, tiltDeg: 80, maxM: 5 });
  assert.strictEqual(r.ok, true);
  near(r.meters, 5, 0.0001, '최대 클램프');
  assert.strictEqual(r.reason, 'clamped');
  // 기본 상한 30m 는 폰 높이 2.5m·85°(28.6m) 안에서 닿지 않는다
  near(E.tiltDistance({ heightM: 2.5, tiltDeg: 85 - 0.01 }).meters, 28.6, 0.2, '2.5m·85°');
});
ok('폰 높이가 없으면 계산하지 않는다', () => {
  assert.strictEqual(E.tiltDistance({ heightM: 0, tiltDeg: 45 }).reason, 'height');
  assert.strictEqual(E.tiltDistance({ heightM: 1.4, tiltDeg: null }).reason, 'no_sensor');
});
ok('방위각 차이 0~180도로 정규화', () => {
  near(E.normalizeYawDelta(350, 10), 20, 0.001, '350→10');
  near(E.normalizeYawDelta(10, 350), 20, 0.001, '10→350');
  near(E.normalizeYawDelta(0, 180), 180, 0.001, '180');
  assert.strictEqual(E.normalizeYawDelta(null, 10), null);
});
ok('코사인 법칙: 3m·3m·60° → 3.0m (정삼각형)', () => {
  const r = E.spanDistance({ d1: 3, d2: 3, yawDeltaDeg: 60 });
  assert.strictEqual(r.mode, 'cosine');
  near(r.meters, 3, 0.001, '정삼각형');
});
ok('코사인 법칙: 3m·4m·90° → 5.0m', () => {
  near(E.spanDistance({ d1: 3, d2: 4, yawDeltaDeg: 90 }).meters, 5, 0.001, '직각');
});
ok('같은 방향(0°) 3m·4m → 1.0m', () => {
  near(E.spanDistance({ d1: 3, d2: 4, yawDeltaDeg: 0 }).meters, 1, 0.001, '차이');
});
ok('방위각을 못 읽으면 |d2-d1| 로 대신 (diff)', () => {
  const r = E.spanDistance({ d1: 3, d2: 4, yawDeltaDeg: null });
  assert.strictEqual(r.mode, 'diff');
  near(r.meters, 1, 0.001, '차이');
  assert.strictEqual(E.spanDistance({ d1: 0, d2: 4 }).ok, false);
});

console.log('\n[7] AI 자동 거리 (객체 표준 크기 → 거리)');
ok('초점거리 f_px = W / (2·tan(FOV/2)) — 62°·1280px', () => {
  near(E.focalLengthPx(1280, 62), 1065.14, 0.2, 'f_px');
  near(E.focalLengthPx(1920, 62) / E.focalLengthPx(1280, 62), 1.5, 0.001, 'W 비례');
  assert.strictEqual(E.focalLengthPx(0, 62), 0);
});
ok('사람 키 1.70m · 박스 높이 300px → 6.04m', () => {
  const r = E.estimateDistanceFromBox({
    box: { w: 300 * 0.45 / 1.70, h: 300 }, class: 'person', fovDeg: 62, frameWidthPx: 1280
  });
  assert.strictEqual(r.ok, true);
  near(r.meters, 6.036, 0.01, '거리');
  assert.strictEqual(r.mode, 'both', '폭·높이 일치 → both');
  assert.strictEqual(r.label, '사람');
});
ok('자동차 옆모습(폭 200px) → 폭 기준 거리 9.6m', () => {
  const r = E.estimateDistanceFromBox({
    box: { w: 200, h: 160 }, class: 'car', fovDeg: 62, frameWidthPx: 1280
  });
  near(r.meters, 9.615, 0.03, '거리');
  assert.strictEqual(r.mode, 'both');
});
ok('공 지름 0.22m · 44px → 5.3m', () => {
  const r = E.estimateDistanceFromBox({
    box: { w: 44, h: 44 }, class: 'sports ball', fovDeg: 62, frameWidthPx: 1280
  });
  near(r.meters, 5.326, 0.01, '거리');
});
ok('같은 박스라도 화각이 좁으면 더 멀다', () => {
  const a = E.estimateDistanceFromBox({ box: { w: 80, h: 300 }, class: 'person', fovDeg: 62, frameWidthPx: 1280 });
  const b = E.estimateDistanceFromBox({ box: { w: 80, h: 300 }, class: 'person', fovDeg: 40, frameWidthPx: 1280 });
  assert.ok(b.meters > a.meters * 1.4, a.meters + ' → ' + b.meters);
});
ok('모르는 물체는 거리를 지어내지 않는다 (no_size)', () => {
  const r = E.estimateDistanceFromBox({ box: { w: 100, h: 100 }, class: 'unicorn', fovDeg: 62, frameWidthPx: 1280 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'no_size');
});
ok('너무 작은 박스·화각 없음은 계산하지 않는다', () => {
  assert.strictEqual(E.estimateDistanceFromBox({ box: { w: 3, h: 3 }, class: 'person', fovDeg: 62, frameWidthPx: 1280 }).reason, 'too_small');
  assert.strictEqual(E.estimateDistanceFromBox({ box: { w: 80, h: 300 }, class: 'person', fovDeg: 0, frameWidthPx: 1280 }).reason, 'fov');
});
ok('거리는 0.4~30m 로 잘라 낸다 (clamped)', () => {
  const near1 = E.estimateDistanceFromBox({ box: { w: 5000, h: 5000 }, class: 'person', fovDeg: 62, frameWidthPx: 1280 });
  assert.strictEqual(near1.meters, 0.4);
  assert.strictEqual(near1.reason, 'clamped');
  const far = E.estimateDistanceFromBox({ box: { w: 12, h: 12 }, class: 'person', fovDeg: 62, frameWidthPx: 1280 });
  assert.strictEqual(far.meters, 30);
  assert.strictEqual(far.reason, 'clamped');
});
ok('표준 크기를 직접 넘길 수도 있다 (줄자로 잰 장난감)', () => {
  const r = E.estimateDistanceFromBox({
    box: { w: 100, h: 100 }, class: 'toy', realHeightM: 0.5, fovDeg: 62, frameWidthPx: 1280
  });
  assert.strictEqual(r.ok, true);
  near(r.meters, 5.326, 0.02, '0.5m 높이');
});

console.log('\n[8] AI 박스 추적 (물체별 거리·속력)');
ok('사람 박스가 80px/s 로 이동 → 6.04m 에서 1.63 km/h', () => {
  const trk = new E.BoxTracker();
  let t = 0, x = 100, tracks = null;
  const bw = 300 * 0.45 / 1.70;
  for (let i = 0; i < 12; i++) {
    t += 250; x += 20;
    tracks = trk.update([{ class: 'person', score: 0.9, bbox: [x, 100, bw, 300] }], t,
      { frameWidthPx: 1280, frameHeightPx: 720, fovDeg: 62 });
  }
  assert.strictEqual(tracks.length, 1);
  const tr = tracks[0];
  near(tr.meters, 6.036, 0.05, '거리');
  near(tr.kmh, 1.63, 0.06, 'kmh');
  near(tr.mps, 0.453, 0.02, 'mps');
  assert.strictEqual(tr.label, 'person');
});
ok('한 프레임만 봐도 거리는 나오고 속력은 0', () => {
  const trk = new E.BoxTracker();
  const tracks = trk.update([{ class: 'person', score: 0.9, bbox: [100, 100, 79, 300] }], 100,
    { frameWidthPx: 1280, frameHeightPx: 720, fovDeg: 62 });
  assert.strictEqual(tracks.length, 1);
  near(tracks[0].meters, 6.036, 0.06, '거리');
  assert.strictEqual(tracks[0].kmh, 0);
});
ok('두 물체(사람·자동차)를 다른 id 로 동시에 추적', () => {
  const trk = new E.BoxTracker();
  let t = 0, tracks = null;
  for (let i = 0; i < 10; i++) {
    t += 250;
    tracks = trk.update([
      { class: 'person', score: 0.92, bbox: [100 + i * 20, 100, 79, 300] },
      { class: 'car', score: 0.8, bbox: [800 - i * 30, 200, 200, 160] }
    ], t, { frameWidthPx: 1280, frameHeightPx: 720, fovDeg: 62 });
  }
  assert.strictEqual(tracks.length, 2);
  const ids = tracks.map((r) => r.id);
  assert.notStrictEqual(ids[0], ids[1]);
  const car = tracks.filter((r) => r.label === 'car')[0];
  const person = tracks.filter((r) => r.label === 'person')[0];
  assert.ok(person && car, '두 클래스 모두');
  assert.ok(person.kmh > 0.5 && car.kmh > 0.5, JSON.stringify(ids));
  near(car.meters, 9.62, 0.2, '자동차 거리');
});
ok('물체가 사라지면 트랙이 정리된다', () => {
  const trk = new E.BoxTracker({ maxAgeMs: 800 });
  let t = 0;
  for (let i = 0; i < 4; i++) {
    t += 200;
    trk.update([{ class: 'person', score: 0.9, bbox: [100 + i * 10, 100, 79, 300] }], t,
      { frameWidthPx: 1280, frameHeightPx: 720, fovDeg: 62 });
  }
  assert.strictEqual(trk.update([], t + 200, { frameWidthPx: 1280 }).length, 1);
  assert.strictEqual(trk.update([], t + 1200, { frameWidthPx: 1280 }).length, 0);
});
ok('신뢰도 낮은 검출은 버린다', () => {
  const trk = new E.BoxTracker({ minScore: 0.5 });
  const tracks = trk.update([{ class: 'person', score: 0.2, bbox: [100, 100, 79, 300] }], 100,
    { frameWidthPx: 1280, frameHeightPx: 720, fovDeg: 62 });
  assert.strictEqual(tracks.length, 0);
});

console.log('\n────────────────────────────────────────');
if (fails.length) {
  console.error('실패 ' + fails.length + '건 / 통과 ' + pass + '건');
  fails.forEach((f) => console.error(' · ' + f.name + ': ' + f.err.message));
  process.exit(1);
}
console.log('전부 통과: ' + pass + '/' + pass);
