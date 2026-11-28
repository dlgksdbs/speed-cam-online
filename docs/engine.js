/* =============================================================================
   SPEED CAM · 움직임 감지 · 속력 계산 엔진
   -----------------------------------------------------------------------------
   외부 라이브러리 없이 Canvas 픽셀만으로 동작한다.
   - Detector  : 연속 프레임 차이(프레임 디퍼런스) + 임계값 + 연결 영역(blob)
   - Tracker   : blob 중심점을 따라가며 EMA 로 스무딩한 픽셀 속도(px/s) 계산
   - Gate      : 화면 위 A선 → B선 통과 시각을 선형 보간해 정확한 구간 속력 계산
   - BoxTracker: AI(COCO-SSD) 바운딩 박스 여러 개를 프레임 간 이어 붙여(ID 매칭)
                 물체별 거리(m)·속력(km/h, m/s)을 EMA 로 스무딩
   - 순수 함수 : px↔m 변환 (거리 m + 수평 화각 FOV), 기울기 거리(d = h·tan)·코사인 법칙,
                 객체 종류별 표준 크기 → 박스 픽셀 크기로 거리 역산(estimateDistanceFromBox)
   브라우저에서는 window.SpeedEngine, Node(테스트)에서는 module.exports 로 쓰인다.
   ============================================================================= */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SpeedEngine = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ---------------------------------------------------------------- 단위 변환 */

  /**
   * 카메라 앞 distanceM 미터 지점에서 화면 가로 한 줄이 덮는 실제 길이(m)는
   *   2 * distance * tan(FOV/2)
   * 이므로, 프레임 가로 frameWidthPx 픽셀이 몇 미터인지 알 수 있다.
   */
  function worldWidthAt(distanceM, fovDeg) {
    if (!(distanceM > 0) || !(fovDeg > 0) || fovDeg >= 180) return 0;
    return 2 * distanceM * Math.tan((fovDeg * Math.PI) / 360);
  }

  function pxPerMeter(distanceM, fovDeg, frameWidthPx) {
    const w = worldWidthAt(distanceM, fovDeg);
    if (!(w > 0) || !(frameWidthPx > 0)) return 0;
    return frameWidthPx / w;
  }

  /** 픽셀 속도(px/s) → {ppm, mps, kmh} */
  function toSpeeds(pxPerSec, opts) {
    const ppm = pxPerMeter(opts.distanceM, opts.fovDeg, opts.frameWidthPx);
    const mps = ppm > 0 ? Math.max(0, pxPerSec) / ppm : 0;
    return { ppm: ppm, mps: mps, kmh: mps * 3.6 };
  }

  /* -------------------------------------------------------------- 이미지 처리 */

  function grayFromRgba(data, out) {
    for (let i = 0, j = 0; i < data.length; i += 4, j++) {
      out[j] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    }
    return out;
  }

  /** 현재/이전 그레이 프레임의 차이 마스크와 가중치(밝기 차) */
  function diffMask(cur, prev, w, h, threshold) {
    const n = w * h;
    const mask = new Uint8Array(n);
    const weight = new Uint16Array(n);
    for (let i = 0; i < n; i++) {
      const d = cur[i] - prev[i];
      const ad = d < 0 ? -d : d;
      weight[i] = ad > 255 ? 255 : ad;
      if (ad >= threshold) mask[i] = 1;
    }
    return { mask: mask, weight: weight };
  }

  /** 마스크에서 8-연결 영역을 찾아 면적·중심·바운딩 박스를 돌려준다 (큰 것부터) */
  function blobs(mask, weight, w, h, minArea) {
    const n = w * h;
    const seen = new Uint8Array(n);
    const stack = new Int32Array(n);
    const out = [];
    for (let start = 0; start < n; start++) {
      if (!mask[start] || seen[start]) continue;
      let sp = 0;
      stack[sp++] = start;
      seen[start] = 1;
      let area = 0, sx = 0, sy = 0, sw = 0;
      let minX = w, maxX = 0, minY = h, maxY = 0;
      while (sp > 0) {
        const p = stack[--sp];
        const x = p % w;
        const y = (p - x) / w;
        const wt = weight[p] || 1;
        area++;
        sx += x * wt;
        sy += y * wt;
        sw += wt;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        const x0 = x > 0 ? x - 1 : x;
        const x1 = x < w - 1 ? x + 1 : x;
        const y0 = y > 0 ? y - 1 : y;
        const y1 = y < h - 1 ? y + 1 : y;
        for (let ny = y0; ny <= y1; ny++) {
          const row = ny * w;
          for (let nx = x0; nx <= x1; nx++) {
            const q = row + nx;
            if (mask[q] && !seen[q]) {
              seen[q] = 1;
              stack[sp++] = q;
            }
          }
        }
      }
      if (area >= minArea) {
        out.push({
          area: area,
          wsum: sw || area,
          cx: sw > 0 ? sx / sw : (minX + maxX) / 2,
          cy: sw > 0 ? sy / sw : (minY + maxY) / 2,
          x: minX,
          y: minY,
          w: maxX - minX + 1,
          h: maxY - minY + 1
        });
      }
    }
    out.sort(function (a, b) { return b.area - a.area; });
    return out;
  }

  /**
   * 프레임 차이는 빠른 물체를 앞/뒤 가장자리 두 덩어리로 쪼갠다.
   * 서로 가까운 덩어리는 한 물체로 합쳐 중심·박스를 다시 계산한다.
   */
  function mergeBlobs(list, gap) {
    const merged = list.slice();
    function close(a, b) {
      return !(a.x > b.x + b.w + gap || b.x > a.x + a.w + gap ||
        a.y > b.y + b.h + gap || b.y > a.y + a.h + gap);
    }
    function union(a, b) {
      const wsum = (a.wsum || a.area) + (b.wsum || b.area);
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
      const x2 = Math.max(a.x + a.w, b.x + b.w), y2 = Math.max(a.y + a.h, b.y + b.h);
      return {
        area: a.area + b.area,
        wsum: wsum,
        cx: ((a.cx || 0) * (a.wsum || a.area) + (b.cx || 0) * (b.wsum || b.area)) / wsum,
        cy: ((a.cy || 0) * (a.wsum || a.area) + (b.cy || 0) * (b.wsum || b.area)) / wsum,
        x: x, y: y, w: x2 - x, h: y2 - y
      };
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < merged.length && !changed; i++) {
        for (let j = i + 1; j < merged.length; j++) {
          if (close(merged[i], merged[j])) {
            merged[i] = union(merged[i], merged[j]);
            merged.splice(j, 1);
            changed = true;
            break;
          }
        }
      }
    }
    merged.sort(function (a, b) { return b.area - a.area; });
    return merged;
  }

  /* ------------------------------------------------------------------ Detector */

  function Detector(opts) {
    opts = opts || {};
    this.width = opts.width || 160;
    this.height = opts.height || 120;
    this.minArea = opts.minArea || 18;
    this.mergeGap = opts.mergeGap == null ? 7 : opts.mergeGap;
    this.gray = new Uint8Array(this.width * this.height);
    this.prev = null;
  }

  Detector.prototype.reset = function () {
    this.prev = null;
  };

  Detector.prototype.resize = function (w, h) {
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.gray = new Uint8Array(w * h);
    this.prev = null;
  };

  /**
   * @param {Uint8ClampedArray} rgba  width*height*4 픽셀 데이터
   * @param {number} threshold        밝기 차 임계값 (민감도)
   * @returns {Array} 움직임 blob 목록 (큰 것부터)
   */
  Detector.prototype.detect = function (rgba, threshold) {
    grayFromRgba(rgba, this.gray);
    if (!this.prev) {
      this.prev = this.gray.slice();
      return [];
    }
    const d = diffMask(this.gray, this.prev, this.width, this.height, threshold);
    this.prev.set(this.gray);
    const found = blobs(d.mask, d.weight, this.width, this.height, this.minArea);
    return mergeBlobs(found, this.mergeGap || 7);
  };

  /* ------------------------------------------------------------------- Tracker */

  function Tracker(opts) {
    opts = opts || {};
    this.maxJump = opts.maxJump || 0.34;     // 프레임 폭 대비 한 프레임 최대 이동
    this.posAlpha = opts.posAlpha || 0.55;   // 중심점 스무딩
    this.velAlpha = opts.velAlpha || 0.35;   // 속도 스무딩
    this.historyMs = opts.historyMs || 260;  // 이동 평균 구간
    this.reset();
  }

  Tracker.prototype.reset = function () {
    this.has = false;
    this.cx = 0;
    this.cy = 0;
    this.vx = 0;
    this.vy = 0;
    this.t = 0;
    this.raw = { x: 0, y: 0, w: 0, h: 0 };
    this.trail = [];
    this.missing = 0;
    this.hist = [];
  };

  Tracker.prototype.speed = function () {
    return Math.hypot(this.vx, this.vy);
  };

  /**
   * @param {object|null} blob  Detector 결과의 첫 blob
   * @param {number} t          현재 시각(ms)
   * @param {number} frameWidth 처리 프레임 폭(px)
   * @returns {boolean} 추적 중인지
   */
  Tracker.prototype.update = function (blob, t, frameWidth) {
    if (!blob) {
      this.missing++;
      if (this.missing > 4) {
        // 놓친 지 조금 지나면 속도를 서서히 0으로 (숫자가 얼어붙지 않게)
        this.vx *= 0.55;
        this.vy *= 0.55;
        this.hist.length = 0;
        if (this.missing > 45) this.has = false;
      }
      return this.has;
    }
    this.missing = 0;
    const maxJump = this.maxJump * frameWidth;

    if (!this.has) {
      this.cx = blob.cx;
      this.cy = blob.cy;
      this.has = true;
      this.t = t;
      this.vx = 0;
      this.vy = 0;
      this.hist = [{ t: t, x: this.cx, y: this.cy }];
      this.trail = [{ x: this.cx, y: this.cy }];
      this.raw = blob;
      return true;
    }

    const jumped = Math.hypot(blob.cx - this.cx, blob.cy - this.cy) > maxJump;
    if (jumped) {
      // 다른 물체로 갈아탔다 → 이력 초기화 (속도 0에서 다시)
      this.cx = blob.cx;
      this.cy = blob.cy;
      this.t = t;
      this.vx = 0;
      this.vy = 0;
      this.hist = [{ t: t, x: this.cx, y: this.cy }];
      this.trail = [{ x: this.cx, y: this.cy }];
      this.raw = blob;
      return true;
    }

    const dtMs = t - this.t;
    if (dtMs > 0 && dtMs < 400) {
      const instVx = ((blob.cx - this.cx) / dtMs) * 1000;
      const instVy = ((blob.cy - this.cy) / dtMs) * 1000;
      const a = this.velAlpha;
      this.vx = this.vx * (1 - a) + instVx * a;
      this.vy = this.vy * (1 - a) + instVy * a;
    } else if (dtMs >= 400) {
      this.vx = 0;
      this.vy = 0;
    }

    const pa = this.posAlpha;
    this.cx = this.cx * (1 - pa) + blob.cx * pa;
    this.cy = this.cy * (1 - pa) + blob.cy * pa;
    this.t = t;
    this.raw = blob;

    // 최근 이동 이력으로 순간 속도를 한 번 더 안정화한다 (중심점 떨림 억제)
    this.hist.push({ t: t, x: this.cx, y: this.cy });
    while (this.hist.length > 2 && t - this.hist[0].t > this.historyMs) this.hist.shift();
    if (this.hist.length >= 3) {
      const a0 = this.hist[0];
      const a1 = this.hist[this.hist.length - 1];
      const span = (a1.t - a0.t) / 1000;
      if (span > 0.02) {
        const hvx = (a1.x - a0.x) / span;
        const hvy = (a1.y - a0.y) / span;
        // 이력 기반 속도를 70% 반영 (궤적이 휘면 방향도 따라간다)
        this.vx = this.vx * 0.3 + hvx * 0.7;
        this.vy = this.vy * 0.3 + hvy * 0.7;
      }
    }

    this.trail.push({ x: this.cx, y: this.cy });
    if (this.trail.length > 42) this.trail.shift();
    return true;
  };

  /* ------------------------------------------- AI 객체 인식 · 자동 거리 추정 */

  /*
   * COCO-SSD 는 물체의 종류(class)와 화면 위 바운딩 박스(px)만 돌려준다.
   * 종류별 실제 크기를 알고 있으면 핀홀 카메라 모델로 거리를 역산할 수 있다.
   *
   *   f_px = W / (2 · tan(FOV/2))        (화면 폭 W px, 수평 화각 FOV)
   *   거리  = f_px · 실제 크기(m) / 화면 위 크기(px)
   *
   * 예: 사람 키 1.70m 가 화면에서 170px 이고 f_px = 1000 이면 10m 앞이다.
   * width = 좌우 폭, height = 세로 높이 (m). 정면/측면 어느 쪽이 잘 보이는지에
   * 따라 폭·높이 중 픽셀 크기가 큰 쪽(정밀도가 높은 쪽)을 쓴다.
   */
  var OBJECT_SIZES = {
    person: { name: '사람', w: 0.45, h: 1.70 },
    bicycle: { name: '자전거', w: 0.55, h: 1.15 },
    car: { name: '자동차', w: 1.80, h: 1.45 },
    motorcycle: { name: '오토바이', w: 0.75, h: 1.15 },
    bus: { name: '버스', w: 2.50, h: 3.10 },
    truck: { name: '트럭', w: 2.40, h: 2.80 },
    train: { name: '기차', w: 3.00, h: 3.50 },
    'sports ball': { name: '공', w: 0.22, h: 0.22 },
    dog: { name: '개', w: 0.32, h: 0.55 },
    cat: { name: '고양이', w: 0.20, h: 0.28 },
    bird: { name: '새', w: 0.20, h: 0.17 },
    chair: { name: '의자', w: 0.45, h: 0.90 },
    bench: { name: '벤치', w: 1.50, h: 0.85 },
    'dining table': { name: '테이블', w: 1.20, h: 0.75 },
    umbrella: { name: '우산', w: 1.00, h: 0.90 },
    handbag: { name: '가방', w: 0.35, h: 0.30 },
    backpack: { name: '백팩', w: 0.32, h: 0.45 },
    bottle: { name: '병', w: 0.07, h: 0.25 },
    cup: { name: '컵', w: 0.09, h: 0.10 },
    'cell phone': { name: '휴대폰', w: 0.08, h: 0.16 },
    laptop: { name: '노트북', w: 0.34, h: 0.24 },
    book: { name: '책', w: 0.15, h: 0.22 },
    'stop sign': { name: '정지 표지', w: 0.75, h: 0.75 },
    skateboard: { name: '스케이트보드', w: 0.22, h: 0.80 }
  };

  /** 화면 폭과 수평 화각 → 초점 거리(px). 가로·세로 픽셀이 정사각이라 한 값으로 둘 다 쓴다. */
  function focalLengthPx(frameWidthPx, fovDeg) {
    if (!(frameWidthPx > 0) || !(fovDeg > 0) || fovDeg >= 180) return 0;
    return frameWidthPx / (2 * Math.tan((fovDeg * Math.PI) / 360));
  }

  /** 클래스 이름(영문) → { name(한글), w, h } (모르는 클래스면 null) */
  function objectSize(label) {
    if (label == null) return null;
    var key = String(label).toLowerCase();
    return OBJECT_SIZES[key] || null;
  }

  var DIST_MIN_M = 0.4;
  var DIST_MAX_M = 30;

  /**
   * 바운딩 박스 픽셀 크기 + 물체 종류 → 거리(m)
   * @param {object} opts
   *   box            {x, y, w, h}  화면(프레임) 픽셀
   *   class|label    'person' 등 COCO 클래스 이름
   *   fovDeg         수평 화각(도)
   *   frameWidthPx   프레임 폭(px) — 박스와 같은 좌표계
   *   realWidthM / realHeightM  (선택) 표준 크기를 덮어쓸 때
   *   minM / maxM    (선택) 클램프 범위
   * @returns {{ok:boolean, meters:number, raw:number, mode:string, label:string, reason:string|null}}
   *   mode: 'both' | 'width' | 'height' | 'custom'
   *   reason: 'no_size' | 'fov' | 'too_small' | 'clamped'
   */
  function estimateDistanceFromBox(opts) {
    opts = opts || {};
    var box = opts.box || {};
    var label = opts['class'] != null ? opts['class'] : opts.label;
    var std = objectSize(label);
    var realW = opts.realWidthM > 0 ? opts.realWidthM : (std ? std.w : 0);
    var realH = opts.realHeightM > 0 ? opts.realHeightM : (std ? std.h : 0);
    var name = std ? std.name : (label == null ? '' : String(label));
    if (!(realW > 0) && !(realH > 0)) {
      return { ok: false, meters: 0, raw: 0, mode: 'custom', label: name, reason: 'no_size' };
    }
    var f = focalLengthPx(opts.frameWidthPx, opts.fovDeg);
    if (!(f > 0)) return { ok: false, meters: 0, raw: 0, mode: 'custom', label: name, reason: 'fov' };

    var bw = box.w > 0 ? box.w : 0;
    var bh = box.h > 0 ? box.h : 0;
    if (bw < 6 && bh < 6) {
      return { ok: false, meters: 0, raw: 0, mode: 'custom', label: name, reason: 'too_small' };
    }

    var dW = realW > 0 && bw >= 4 ? (f * realW) / bw : 0;
    var dH = realH > 0 && bh >= 4 ? (f * realH) / bh : 0;
    var mode = 'custom';
    var raw = 0;

    if (dW > 0 && dH > 0) {
      var ratio = dW / dH;
      if (ratio > 0.7 && ratio < 1.45) {
        // 폭·높이 추정이 서로 비슷하다 → 픽셀이 큰 쪽에 더 무게를 준 평균
        raw = (dW * bw + dH * bh) / (bw + bh);
        mode = 'both';
      } else {
        raw = bh >= bw ? dH : dW;
        mode = bh >= bw ? 'height' : 'width';
      }
    } else if (dH > 0) {
      raw = dH;
      mode = 'height';
    } else {
      raw = dW;
      mode = 'width';
    }

    var minM = opts.minM > 0 ? opts.minM : DIST_MIN_M;
    var maxM = opts.maxM > 0 ? opts.maxM : DIST_MAX_M;
    var meters = Math.max(minM, Math.min(maxM, raw));
    var reason = meters !== raw ? 'clamped' : null;
    return { ok: true, meters: meters, raw: raw, mode: mode, label: name, reason: reason };
  }

  /* --------------------------------------------------------- 기울기 거리 재기 */

  /*
   * 폰을 세로로 들고 바닥 한 점을 조준하면, 폰 높이 h·아래로 기울인 각도 beta 로
   * 바닥까지의 거리를 삼각비로 얻는다.  d = h * tan(beta)
   *   beta = 0°  → 발밑(수직 아래)
   *   beta = 90° → 수평 정면(바닥과 만나지 않음)
   * DeviceOrientation 의 beta(앞뒤)·gamma(좌우) 만으로 구하기 때문에 화면을
   * 세로로 들든 가로로 들든 같은 값이 나온다. (카메라 시선 = 폰의 -z)
   */
  function deg2rad(d) { return (d * Math.PI) / 180; }
  function rad2deg(r) { return (r * 180) / Math.PI; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  /**
   * 폰 카메라가 '수직 아래'에서 몇 도 꺾였는지 (0=발밑, 90=수평, >90=하늘)
   *   cos(angle) = cos(beta) * cos(gamma)
   * @returns {number|null} 0~180 (값이 없으면 null)
   */
  function tiltFromOrientation(beta, gamma) {
    if (!isNum(beta) || !isNum(gamma)) return null;
    const c = Math.cos(deg2rad(beta)) * Math.cos(deg2rad(gamma));
    return rad2deg(Math.acos(Math.max(-1, Math.min(1, c))));
  }

  /**
   * 기울기 → 바닥까지 거리(m)
   * @param {object} opts { heightM, tiltDeg, minM=0.3, maxM=30, maxTiltDeg=85, minTiltDeg=4 }
   * @returns {{ok:boolean, meters:number, raw:number, reason:string|null}}
   *   reason: 'height' | 'no_sensor' | 'too_level' | 'too_down' | 'clamped'
   */
  function tiltDistance(opts) {
    opts = opts || {};
    const h = opts.heightM;
    const tilt = opts.tiltDeg;
    const minM = opts.minM == null ? 0.3 : opts.minM;
    const maxM = opts.maxM == null ? 30 : opts.maxM;
    const maxTilt = opts.maxTiltDeg == null ? 85 : opts.maxTiltDeg;
    const minTilt = opts.minTiltDeg == null ? 4 : opts.minTiltDeg;
    if (!(h > 0)) return { ok: false, meters: 0, raw: 0, reason: 'height' };
    if (!isNum(tilt)) return { ok: false, meters: 0, raw: 0, reason: 'no_sensor' };
    if (tilt >= maxTilt) {
      // 수평에 가까우면 tan 가 폭발한다 → 거리 대신 안내
      return { ok: false, meters: 0, raw: h * Math.tan(deg2rad(Math.min(tilt, 89.5))), reason: 'too_level' };
    }
    const t = tilt < 0 ? 0 : tilt;
    const raw = h * Math.tan(deg2rad(t));
    const meters = Math.max(minM, Math.min(maxM, raw));
    let reason = null;
    if (t < minTilt) reason = 'too_down';
    else if (meters !== raw) reason = 'clamped';
    return { ok: true, meters: meters, raw: raw, reason: reason };
  }

  /** 두 방위각(alpha)의 차이를 0~180도로 (방향 무관) */
  function normalizeYawDelta(a, b) {
    if (!isNum(a) || !isNum(b)) return null;
    let d = ((b - a) % 360 + 540) % 360 - 180;
    return Math.abs(d);
  }

  /**
   * 한 자리에서 A·B 두 바닥 점을 각각 조준해 잰 거리 d1·d2 와 방위각 차이로
   * 두 점 사이 실제 거리 (코사인 법칙)
   *   AB = sqrt(d1^2 + d2^2 - 2*d1*d2*cos(Δyaw))
   * 방위각을 못 읽으면 같은 방향으로 잰 것으로 보고 |d2-d1| 로 대신한다.
   * @returns {{ok:boolean, meters:number, mode:'cosine'|'diff'|'none'}}
   */
  function spanDistance(opts) {
    opts = opts || {};
    const d1 = opts.d1, d2 = opts.d2;
    if (!(d1 > 0) || !(d2 > 0)) return { ok: false, meters: 0, mode: 'none' };
    const yaw = opts.yawDeltaDeg;
    if (!isNum(yaw)) {
      return { ok: true, meters: Math.abs(d2 - d1), mode: 'diff' };
    }
    const y = Math.min(180, Math.abs(yaw));
    const m2 = d1 * d1 + d2 * d2 - 2 * d1 * d2 * Math.cos(deg2rad(y));
    return { ok: true, meters: Math.sqrt(Math.max(0, m2)), mode: 'cosine' };
  }

  /* -------------------------------------------------------------- BoxTracker */

  /** 두 박스의 IoU (0~1) */
  function iou(a, b) {
    if (!a || !b) return 0;
    const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
    const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
    const iw = x2 - x1, ih = y2 - y1;
    if (iw <= 0 || ih <= 0) return 0;
    const inter = iw * ih;
    const uni = a.w * a.h + b.w * b.h - inter;
    return uni > 0 ? inter / uni : 0;
  }

  /**
   * AI 검출 결과(여러 박스)를 프레임 사이에서 이어 붙이는 추적기.
   *  - 매칭: 같은 클래스 + 중심이 가까움 + IoU → 가장 그럴듯한 기존 트랙에 붙인다
   *  - 스무딩: 박스 좌표·거리·중심 속도를 EMA 로 (검출 박스가 떨려도 숫자가 튀지 않게)
   *  - 물체별 거리(m)·속력(km/h, m/s)을 매 갱신마다 계산해 둔다
   */
  function BoxTracker(opts) {
    opts = opts || {};
    this.maxAgeMs = opts.maxAgeMs == null ? 1100 : opts.maxAgeMs;
    this.matchFrac = opts.matchFrac == null ? 0.22 : opts.matchFrac;
    this.minScore = opts.minScore == null ? 0.45 : opts.minScore;
    this.posAlpha = opts.posAlpha == null ? 0.5 : opts.posAlpha;
    this.distAlpha = opts.distAlpha == null ? 0.3 : opts.distAlpha;
    this.velAlpha = opts.velAlpha == null ? 0.45 : opts.velAlpha;
    this.maxTracks = opts.maxTracks || 10;
    this.minKmh = opts.minKmh == null ? 1.0 : opts.minKmh;   // 박스 떨림을 속도로 오인하지 않게
    this.reset();
  }

  BoxTracker.prototype.reset = function () {
    this.tracks = [];
    this.nextId = 1;
  };

  BoxTracker.prototype._spawn = function (det, t, opts) {
    var b = det.bbox;
    opts = opts || {};
    var tr = {
      id: this.nextId++,
      label: String(det['class'] || det.label || '').toLowerCase(),
      score: det.score || 0,
      box: { x: b[0], y: b[1], w: b[2], h: b[3] },
      lastCx: b[0] + b[2] / 2, lastCy: b[1] + b[3] / 2,
      bornT: t, lastT: t, hits: 0, missing: 0, seen: false,
      vx: 0, vy: 0, mps: 0, kmh: 0, meters: 0, distOk: false, distMode: null
    };
    // 첫 검출에서도 거리는 바로 나온다 (속력은 프레임이 둘 이상 모여야)
    var est = estimateDistanceFromBox({
      box: tr.box, 'class': tr.label,
      fovDeg: opts.fovDeg > 0 ? opts.fovDeg : 62,
      frameWidthPx: opts.frameWidthPx > 0 ? opts.frameWidthPx : 1280,
      frameHeightPx: opts.frameHeightPx > 0 ? opts.frameHeightPx : 720
    });
    if (est.ok) { tr.meters = est.meters; tr.distOk = true; tr.distMode = est.mode; }
    return tr;
  };

  /**
   * @param {Array} dets  [{class|label, score, bbox:[x,y,w,h]}]  (프레임 픽셀 좌표)
   * @param {number} t    이 프레임 시각(ms)
   * @param {object} opts {frameWidthPx, frameHeightPx, fovDeg}
   * @returns {Array} 트랙 목록 (살아 있는 것 + 방금 놓친 것)
   */
  BoxTracker.prototype.update = function (dets, t, opts) {
    opts = opts || {};
    var W = opts.frameWidthPx > 0 ? opts.frameWidthPx : 1280;
    var H = opts.frameHeightPx > 0 ? opts.frameHeightPx : 720;
    var fov = opts.fovDeg > 0 ? opts.fovDeg : 62;
    var self = this;

    var list = (dets || []).filter(function (d) {
      return d && d.bbox && d.bbox.length >= 4 && (d.bbox[2] > 0) && (d.bbox[3] > 0) &&
        (d.score == null || d.score >= self.minScore);
    }).sort(function (a, b) { return (b.score || 0) - (a.score || 0); }).slice(0, this.maxTracks);

    var used = [];
    for (var u = 0; u < this.tracks.length; u++) used.push(false);
    var matched = [];
    var fresh = [];

    list.forEach(function (det) {
      var cx = det.bbox[0] + det.bbox[2] / 2;
      var cy = det.bbox[1] + det.bbox[3] / 2;
      var label = String(det['class'] || det.label || '').toLowerCase();
      var db = { x: det.bbox[0], y: det.bbox[1], w: det.bbox[2], h: det.bbox[3] };
      var best = -1, bestScore = 0;
      for (var i = 0; i < self.tracks.length; i++) {
        if (used[i]) continue;
        var tr = self.tracks[i];
        var tcx = tr.box.x + tr.box.w / 2;
        var tcy = tr.box.y + tr.box.h / 2;
        var jump = Math.hypot(cx - tcx, cy - tcy);
        var overlap = iou(tr.box, db);
        var sameLabel = tr.label === label;
        // 검출 간격이 길수록(느린 기기) 물체는 그만큼 멀리 움직인다 → 매칭 반경을 시간에 비례해 늘린다
        var dtTr = t - tr.lastT;
        var span = Math.max(1, Math.min(5, dtTr / 250));
        var maxJump = self.matchFrac * W * span;
        var near = jump < maxJump;
        if (!near && overlap < 0.2) continue;
        if (!sameLabel && overlap < 0.25) continue;   // 클래스가 바뀌면 겹칠 때만 같은 물체로
        var s = overlap * 2.2 + (near ? 1.4 * (1 - jump / maxJump) : 0) + (sameLabel ? 1.1 : 0);
        if (s > bestScore) { bestScore = s; best = i; }
      }
      if (best >= 0) {
        used[best] = true;
        matched.push([self.tracks[best], det]);
      } else {
        fresh.push(det);
      }
    });

    matched.forEach(function (pair) {
      var tr = pair[0], det = pair[1];
      var nx = det.bbox[0], ny = det.bbox[1], nw = det.bbox[2], nh = det.bbox[3];
      var ncx = nx + nw / 2, ncy = ny + nh / 2;
      var dt = t - tr.lastT;
      // 속도는 스무딩된 박스가 아니라 검출된 박스의 중심 이동으로 계산한다
      // (스무딩 지연이 섞이면 속도가 두 배로 부풀려진다)
      if (dt > 0 && dt < 1500) {
        var ivx = ((ncx - tr.lastCx) / dt) * 1000;
        var ivy = ((ncy - tr.lastCy) / dt) * 1000;
        var a = self.velAlpha;
        tr.vx = tr.vx * (1 - a) + ivx * a;
        tr.vy = tr.vy * (1 - a) + ivy * a;
      }
      tr.lastCx = ncx;
      tr.lastCy = ncy;
      var p = self.posAlpha;
      tr.box.x = tr.box.x * (1 - p) + nx * p;
      tr.box.y = tr.box.y * (1 - p) + ny * p;
      tr.box.w = tr.box.w * (1 - p) + nw * p;
      tr.box.h = tr.box.h * (1 - p) + nh * p;
      tr.label = String(det['class'] || det.label || tr.label).toLowerCase();
      tr.score = det.score == null ? tr.score : det.score;
      tr.seen = true;
      tr.hits++;
      tr.missing = 0;
      tr.lastT = t;

      var est = estimateDistanceFromBox({
        box: tr.box, 'class': tr.label, fovDeg: fov, frameWidthPx: W, frameHeightPx: H
      });
      if (est.ok) {
        tr.meters = tr.meters > 0 ? tr.meters * (1 - self.distAlpha) + est.meters * self.distAlpha : est.meters;
        tr.distOk = true;
        tr.distMode = est.mode;
      }

      var conv = toSpeeds(Math.hypot(tr.vx, tr.vy), {
        distanceM: tr.meters, fovDeg: fov, frameWidthPx: W
      });
      tr.mps = conv.mps;
      tr.kmh = conv.kmh;
      // 새 트랙 첫 몇 프레임은 속도 0 (위치가 갑자기 잡히며 생기는 가짜 속도 제거)
      if (tr.hits < 2 || tr.kmh < self.minKmh) { tr.mps = 0; tr.kmh = 0; }
    });

    fresh.forEach(function (det) {
      self.tracks.push(self._spawn(det, t, { frameWidthPx: W, frameHeightPx: H, fovDeg: fov }));
    });

    // 놓친 트랙 정리
    this.tracks = this.tracks.filter(function (tr) {
      if (tr.lastT === t) return true;
      tr.missing++;
      tr.seen = false;
      if (tr.missing > 2) { tr.vx *= 0.5; tr.vy *= 0.5; tr.mps = 0; tr.kmh = 0; }
      return t - tr.lastT <= self.maxAgeMs;
    });

    return this.tracks;
  };

  /* ---------------------------------------------------------------------- Gate */

  /**
   * 화면 위 두 선 A → B 를 물체가 지나간 시간으로 속력을 잰다.
   * A·B 는 0~1 (화면 가로 비율). 카메라 화각·거리 오차가 없어 가장 정확하다.
   */
  function Gate(opts) {
    opts = opts || {};
    this.A = opts.A == null ? 0.3 : opts.A;
    this.B = opts.B == null ? 0.7 : opts.B;
    this.meters = opts.meters || 3;
    this.rearmX = opts.rearmX == null ? this.A - 0.02 : opts.rearmX;
    this.reset();
  }

  Gate.prototype.reset = function () {
    this.state = 'idle';      // idle | running | done
    this.tA = 0;
    this.result = null;
    this.lastX = null;
    this.lastT = 0;
    this.doneAt = 0;
    this.count = 0;
  };

  Gate.prototype.setMeters = function (m) {
    this.meters = m;
  };

  /**
   * @param {number|null} x 화면 가로 비율 0~1 (추적 중인 물체 중심)
   * @param {number} t      시각(ms)
   * @returns {object|null} {type:'start'} | {type:'finish', ms, mps, kmh}
   */
  Gate.prototype.update = function (x, t) {
    if (x == null || !isFinite(x)) {
      this.lastX = null;
      return null;
    }
    const lastX = this.lastX;
    const lastT = this.lastT;
    this.lastX = x;
    this.lastT = t;

    if (lastX == null) return null;

    const A = Math.min(this.A, this.B);
    const B = Math.max(this.A, this.B);
    const lerp = function (line) {
      const den = x - lastX;
      if (!den) return t;
      return lastT + (t - lastT) * ((line - lastX) / den);
    };

    let event = null;

    if (this.state === 'done') {
      // 물체가 다시 A 앞으로 돌아오면 다음 측정을 받을 준비
      if (x < A - 0.015) this.reset();
      return null;
    }

    if (this.state === 'idle') {
      if (lastX < A && x >= A) {
        this.state = 'running';
        this.tA = lerp(A);
        event = { type: 'start', t: this.tA };
      } else if (lastX < A && x >= B) {
        this.state = 'running';
        this.tA = lerp(A);
        event = { type: 'start', t: this.tA };
      }
    }

    if (this.state === 'running') {
      if (lastX < B && x >= B) {
        const tB = lerp(B);
        const ms = Math.max(1, tB - this.tA);
        const mps = this.meters / (ms / 1000);
        this.state = 'done';
        this.doneAt = t;
        this.count++;
        const finish = { type: 'finish', ms: ms, mps: mps, kmh: mps * 3.6, meters: this.meters };
        this.result = finish;
        return finish;
      }
      // 너무 오래 걸리면(물체가 멈춤) 다시 대기
      if (t - this.tA > 12000) {
        this.state = 'idle';
        this.lastX = null;
        return { type: 'timeout' };
      }
    }

    return event;
  };

  return {
    worldWidthAt: worldWidthAt,
    pxPerMeter: pxPerMeter,
    toSpeeds: toSpeeds,
    deg2rad: deg2rad,
    rad2deg: rad2deg,
    isNum: isNum,
    tiltFromOrientation: tiltFromOrientation,
    tiltDistance: tiltDistance,
    normalizeYawDelta: normalizeYawDelta,
    spanDistance: spanDistance,
    OBJECT_SIZES: OBJECT_SIZES,
    objectSize: objectSize,
    focalLengthPx: focalLengthPx,
    estimateDistanceFromBox: estimateDistanceFromBox,
    iou: iou,
    BoxTracker: BoxTracker,
    grayFromRgba: grayFromRgba,
    diffMask: diffMask,
    blobs: blobs,
    mergeBlobs: mergeBlobs,
    Detector: Detector,
    Tracker: Tracker,
    Gate: Gate
  };
});
