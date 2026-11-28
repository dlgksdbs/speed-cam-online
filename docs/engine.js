/* =============================================================================
   SPEED CAM · 움직임 감지 · 속력 계산 엔진
   -----------------------------------------------------------------------------
   외부 라이브러리 없이 Canvas 픽셀만으로 동작한다.
   - Detector  : 연속 프레임 차이(프레임 디퍼런스) + 임계값 + 연결 영역(blob)
   - Tracker   : blob 중심점을 따라가며 EMA 로 스무딩한 픽셀 속도(px/s) 계산
   - Gate      : 화면 위 A선 → B선 통과 시각을 선형 보간해 정확한 구간 속력 계산
   - 순수 함수 : px↔m 변환 (거리 m + 수평 화각 FOV), 기울기 거리(d = h·tan)·코사인 법칙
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
    grayFromRgba: grayFromRgba,
    diffMask: diffMask,
    blobs: blobs,
    mergeBlobs: mergeBlobs,
    Detector: Detector,
    Tracker: Tracker,
    Gate: Gate
  };
});
