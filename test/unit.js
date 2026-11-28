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
const E = require('../public/engine.js');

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

console.log('\n────────────────────────────────────────');
if (fails.length) {
  console.error('실패 ' + fails.length + '건 / 통과 ' + pass + '건');
  fails.forEach((f) => console.error(' · ' + f.name + ': ' + f.err.message));
  process.exit(1);
}
console.log('전부 통과: ' + pass + '/' + pass);
