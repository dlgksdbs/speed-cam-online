/* =============================================================================
   SPEED CAM · 카메라 속력 측정기 (UI · 카메라 · 데모 · 기록 · 📏 기울기 거리 재기)
   ============================================================================= */
(function () {
  'use strict';

  const E = window.SpeedEngine;
  const $ = function (id) { return document.getElementById(id); };
  const clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };

  const state = {
    mode: 'live',
    source: 'camera',
    facing: 'environment',
    distance: 5,
    fov: 62,
    sens: 5,
    gateMeters: 3,
    gateA: 0.3,
    gateB: 0.7,
    sound: true,
    peak: 0,
    kmh: 0,
    mps: 0,
    sourceW: 1280,
    sourceH: 720,
    cameraReady: false,
    cameraError: false,
    fileUrl: null,
    lastPeakRec: 0,
    gateState: 'idle',
    gateResult: null,
    height: 1.4,
    autoDist: true,      // AI가 잡은 거리를 자동으로 적용
    aiDist: 0,           // AI가 마지막으로 잡은 거리(m)
    speedSrc: 'motion',  // 지금 계기판 숫자의 출처: ai | motion
    aiLabel: ''
  };

  const el = {
    stage: $('stage'), cam: $('cam'), demoView: $('demoView'), overlay: $('overlay'),
    kmh: $('kmh'), mps: $('mps'), gateMsg: $('gateMsg'), readout: document.querySelector('.readout'),
    peakVal: $('peakVal'), fpsBadge: $('fpsBadge'), resBadge: $('resBadge'), led: $('led'),
    boot: $('boot'), permPanel: $('permPanel'), permText: $('permText'),
    modeSeg: $('modeSeg'), liveCtl: $('liveCtl'), gateCtl: $('gateCtl'),
    gateTip: $('gateTip'), recList: $('recList'), recCount: $('recCount'),
    gateAOut: $('gateAOut'), gateBOut: $('gateBOut'), srcInfo: $('srcInfo'),
    fileInput: $('fileInput'), btnSound: $('btnSound'), btnFlip: $('btnFlip'),
    measHud: $('measHud'), measureCtl: $('measureCtl'), mAngle: $('mAngle'),
    mDist: $('mDist'), mDistNote: $('mDistNote'), mStep: $('mStep'),
    mSensorBadge: $('mSensorBadge'), mGuide: $('mGuide'), mSpanNote: $('mSpanNote'),
    mHeightOut: $('mHeightOut'), mSim: $('mSim'), btnMeasSim: $('btnMeasSim'),
    btnMeasApply: $('btnMeasApply'), btnMeasCaptureA: $('btnMeasCaptureA'),
    btnMeasCaptureB: $('btnMeasCaptureB'), btnMeasApplySingle: $('btnMeasApplySingle'),
    aiChip: $('aiChip'), aiState: $('aiState'), aiDot: $('aiDot'), aiNote: $('aiNote'),
    btnAutoDist: $('btnAutoDist'), distNow: $('distNow'), distTag: $('distTag'),
    distOut: $('distOut'), advBox: $('advBox')
  };

  /* ------------------------------------------------------------- 작업 캔버스 */
  const proc = document.createElement('canvas');
  proc.width = 160; proc.height = 90;
  const pctx = proc.getContext('2d', { willReadFrequently: true });

  const detector = new E.Detector({ width: 160, height: 90, minArea: 16 });
  const tracker = new E.Tracker();
  const gate = new E.Gate({ A: state.gateA, B: state.gateB, meters: state.gateMeters });

  let raf = 0;
  let fpsStamps = [];
  let lastT = 0;
  let lastSpeedAt = 0;

  /* ------------------------------------------------------------------- 사운드 */
  let audioCtx = null;
  function ensureAudio() {
    if (audioCtx) { if (audioCtx.state === 'suspended') audioCtx.resume(); return; }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    } catch (e) { audioCtx = null; }
  }
  function beep(kind) {
    if (!state.sound || !audioCtx) return;
    const now = audioCtx.currentTime;
    const tones = kind === 'peak'
      ? [{ f: 1320, t: 0, d: 0.07 }, { f: 1760, t: 0.08, d: 0.1 }]
      : [{ f: 880, t: 0, d: 0.06 }, { f: 1180, t: 0.07, d: 0.09 }];
    tones.forEach(function (o) {
      const osc = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      osc.type = 'square';
      osc.frequency.value = o.f;
      g.gain.setValueAtTime(0.0001, now + o.t);
      g.gain.exponentialRampToValueAtTime(0.11, now + o.t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, now + o.t + o.d);
      osc.connect(g).connect(audioCtx.destination);
      osc.start(now + o.t);
      osc.stop(now + o.t + o.d + 0.02);
    });
  }

  /* -------------------------------------------------------------------- 기록 */
  const STORE_KEY = 'speedcam.v1';
  function loadStore() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (d && Array.isArray(d.records)) state.records = d.records.slice(0, 60);
      if (d && typeof d.peak === 'number') state.peak = d.peak;
      if (d && typeof d.sound === 'boolean') state.sound = d.sound;
      if (d && typeof d.height === 'number' && d.height > 0) state.height = d.height;
      if (d && typeof d.autoDist === 'boolean') state.autoDist = d.autoDist;
      if (d && typeof d.zero === 'number' && isFinite(d.zero)) meas.zero = d.zero;
    } catch (e) { /* ignore */ }
  }
  state.records = [];
  function saveStore() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        records: state.records.slice(0, 60), peak: state.peak, sound: state.sound,
        height: state.height, zero: meas.zero, autoDist: state.autoDist
      }));
    } catch (e) { /* ignore */ }
  }
  function fmtTime(d) {
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return hh + ':' + mm + ':' + ss;
  }
  function addRecord(mode, kmh, mps, extra) {
    if (!(kmh > 0.2)) return null;
    const rec = {
      mode: mode,
      kmh: Math.round(kmh * 10) / 10,
      mps: Math.round(mps * 100) / 100,
      ms: extra && extra.ms ? Math.round(extra.ms) : null,
      meters: extra && extra.meters ? extra.meters : null,
      src: extra && extra.src ? extra.src : null,
      label: extra && extra.label ? extra.label : null,
      at: Date.now()
    };
    state.records.unshift(rec);
    if (state.records.length > 60) state.records.length = 60;
    renderRecords();
    saveStore();
    return rec;
  }
  function renderRecords() {
    const list = el.recList;
    el.recCount.textContent = String(state.records.length);
    if (!state.records.length) {
      list.innerHTML = '<li class="empty">아직 기록이 없어요. 물체를 비추면 자동으로 최고 속력이 쌓입니다.</li>';
      return;
    }
    const frag = document.createDocumentFragment();
    state.records.forEach(function (r) {
      const li = document.createElement('li');
      const tag = document.createElement('span');
      tag.className = 'tag ' + (r.mode === 'gate' ? 'gate' : 'live');
      tag.textContent = r.mode === 'gate' ? '구간' : '최고';
      const big = document.createElement('span');
      big.className = 'big';
      big.textContent = r.kmh.toFixed(1);
      const small = document.createElement('span');
      small.className = 'small';
      small.textContent = 'km/h · ' + r.mps.toFixed(2) + ' m/s' +
        (r.ms ? ' · ' + r.ms + 'ms' : '') +
        (r.src === 'ai' ? ' · AI' : '');
      const time = document.createElement('span');
      time.className = 'time';
      time.textContent = fmtTime(new Date(r.at));
      li.appendChild(tag); li.appendChild(big); li.appendChild(small); li.appendChild(time);
      frag.appendChild(li);
    });
    list.innerHTML = '';
    list.appendChild(frag);
  }

  /* ============================================ 🤖 AI 자동 거리 (COCO-SSD) */
  /*
   * 카메라를 비추는 순간 TensorFlow.js + COCO-SSD(lite_mobilenet_v2)가 물체를 찾고,
   *  - 종류별 표준 크기 + 박스 픽셀 크기 → 물체까지 거리(m)
   *  - 박스 중심점의 프레임 간 이동 → 실제 속력(km/h, m/s)
   * 을 매 갱신마다 계산해 화면 위에 바로 보여 준다.
   * 모델 로딩 중이거나 COCO가 모르는 물체는 기존 프레임 차이 추적이 그대로 이어받는다.
   */
  const AI = {
    status: 'idle',       // idle | loading | ready | failed
    cdn: '',
    error: null,
    model: null,
    tracker: new E.BoxTracker(),
    canvas: document.createElement('canvas'),
    tracks: [],
    focus: null,
    busy: false,
    manual: false,        // 테스트에서 실제 검출을 잠시 멈출 때
    runs: 0,
    lastRunAt: 0,
    detectMs: 0,
    avgMs: 0,
    srcKey: '',
    intervalMs: 220,
    disabled: /(?:^|[?&])noai=1(?:&|$)/.test(location.search),   // 테스트/가벼운 모드 (?noai=1)
    loaded: {}
  };

  const AI_CDN = [
    {
      name: 'jsdelivr',
      tf: 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js',
      coco: 'https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js'
    },
    {
      name: 'unpkg',
      tf: 'https://unpkg.com/@tensorflow/tfjs@4.22.0/dist/tf.min.js',
      coco: 'https://unpkg.com/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js'
    }
  ];

  function loadScriptOnce(src, timeoutMs) {
    if (AI.loaded[src]) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.crossOrigin = 'anonymous';
      let done = false;
      const tm = setTimeout(function () {
        if (done) return;
        done = true;
        s.remove();
        reject(new Error('timeout'));
      }, timeoutMs || 25000);
      s.onload = function () {
        if (done) return;
        done = true;
        clearTimeout(tm);
        AI.loaded[src] = true;
        resolve();
      };
      s.onerror = function () {
        if (done) return;
        done = true;
        clearTimeout(tm);
        s.remove();
        reject(new Error('load'));
      };
      document.head.appendChild(s);
    });
  }

  const AI_NOTE = {
    idle: '사람·자동차를 비추면 AI가 거리를 자동으로 잡고, 화면 위에 물체별 거리·속력을 함께 보여 줍니다.',
    loading: 'AI 준비 중… 그동안에도 모션 추적으로 먼저 측정할 수 있어요.',
    ready: 'AI가 물체 거리를 자동으로 잡습니다. 모르는 물체는 모션 추적이 이어받습니다.',
    failed: 'AI를 불러오지 못했어요 — 모션 추적 + 수동 거리로 계속 측정합니다.'
  };

  function setAiStatus() {
    let text = 'AI 준비 중';
    let cls = 'loading';
    if (AI.disabled) { text = 'AI 꺼짐'; cls = 'off'; }
    else if (AI.status === 'ready') { text = 'AI 자동'; cls = 'on'; }
    else if (AI.status === 'failed') { text = 'AI 없음 · 모션'; cls = 'off'; }
    else if (AI.status === 'idle') { text = 'AI 대기'; cls = 'loading'; }
    if (el.aiState) el.aiState.textContent = text;
    if (el.aiChip) el.aiChip.className = 'ai-chip ' + cls;
    if (el.aiDot) el.aiDot.setAttribute('data-state', cls);
    if (el.aiNote && AI_NOTE[AI.status]) el.aiNote.textContent = AI_NOTE[AI.status];
  }

  async function loadAi() {
    if (AI.disabled) return AI.status;
    if (AI.status === 'loading' || AI.status === 'ready') return AI.status;
    AI.status = 'loading';
    setAiStatus();
    for (let i = 0; i < AI_CDN.length; i++) {
      const c = AI_CDN[i];
      try {
        await loadScriptOnce(c.tf);
        await loadScriptOnce(c.coco);
        if (!window.tf || !window.cocoSsd) throw new Error('script missing');
        try {
          if (window.tf.getBackend && window.tf.getBackend() !== 'webgl') await window.tf.setBackend('webgl');
          await window.tf.ready();
        } catch (e) { /* WebGL이 없으면 CPU 백엔드로도 동작한다 */ }
        AI.model = await window.cocoSsd.load({ base: 'lite_mobilenet_v2' });
        AI.cdn = c.name;
        AI.error = null;
        AI.status = 'ready';
        setAiStatus();
        updateReadout();
        return AI.status;
      } catch (e) {
        AI.error = (e && e.message) ? e.message : String(e);
        AI.model = null;
      }
    }
    AI.status = 'failed';
    setAiStatus();
    updateReadout();
    return AI.status;
  }

  function aiSrcKey() {
    return state.source + '|' + state.sourceW + 'x' + state.sourceH;
  }

  /** 한 프레임 검출 → 트랙 갱신 (테스트에서도 직접 부를 수 있게 분리) */
  async function aiDetectFrame(target, w, h, t) {
    if (AI.status !== 'ready' || !AI.model || AI.busy) return null;
    if (!target || !(w > 0) || !(h > 0)) return null;
    AI.busy = true;
    const t0 = performance.now();
    try {
      const dw = Math.min(320, Math.max(160, Math.round(w / 3)));
      const dh = Math.max(60, Math.round((dw * h) / w));
      if (AI.canvas.width !== dw || AI.canvas.height !== dh) {
        AI.canvas.width = dw;
        AI.canvas.height = dh;
      }
      const ctx = AI.canvas.getContext('2d');
      ctx.drawImage(target, 0, 0, dw, dh);
      const dets = await AI.model.detect(AI.canvas, 8, 0.4);
      const sx = w / dw, sy = h / dh;
      const mapped = (dets || []).map(function (d) {
        return {
          'class': d.class,
          score: d.score,
          bbox: [d.bbox[0] * sx, d.bbox[1] * sy, d.bbox[2] * sx, d.bbox[3] * sy]
        };
      });
      AI.detectMs = Math.round(performance.now() - t0);
      AI.runs++;
      AI.lastRunAt = performance.now();
      AI.lastDets = mapped;
      // 기기 성능에 맞춰 검출 주기를 늘린다 (추론이 느린 기기에서 화면이 멈추지 않게)
      AI.avgMs = AI.avgMs ? AI.avgMs * 0.7 + AI.detectMs * 0.3 : AI.detectMs;
      AI.intervalMs = clamp(Math.round(AI.avgMs * 2.5) + 150, 250, 6000);
      return AI.tracker.update(mapped, t, {
        frameWidthPx: w, frameHeightPx: h, fovDeg: state.fov
      });
    } catch (e) {
      AI.error = (e && e.message) ? e.message : String(e);
      if (AI.runs === 0) { AI.status = 'failed'; setAiStatus(); }
      return null;
    } finally {
      AI.busy = false;
    }
  }

  function runAiDetect(t) {
    if (AI.manual || AI.status !== 'ready' || !AI.model || AI.busy) return;
    // 구간 통과는 프레임 간격이 곧 정밀도 — AI 추론으로 메인 스레드를 막지 않는다
    if (state.mode === 'gate') return;
    if (meas.open || document.hidden) return;
    if (t - AI.lastRunAt < AI.intervalMs) return;
    const src = currentSource();
    if (!src) return;
    const key = aiSrcKey();
    if (key !== AI.srcKey) {
      AI.srcKey = key;
      AI.tracker.reset();
      AI.tracks = [];
      AI.focus = null;
    }
    aiDetectFrame(src.el, src.w, src.h, t).then(function (tracks) {
      if (tracks) AI.tracks = tracks;
    });
  }

  function aiTrackArea(tr) { return tr.box.w * tr.box.h; }

  /** 지금 계기판이 따라갈 물체 고르기 (움직이는 것 우선, 없으면 가장 큰 것) */
  function pickAiFocus(t) {
    // 검출 주기가 느린 기기에서도 트랙이 끊기지 않게 (주기의 2배까지 살아 있는 것으로 본다)
    const aliveMs = Math.max(900, AI.intervalMs * 2.2);
    const live = AI.tracks.filter(function (tr) { return t - tr.lastT < aliveMs; });
    if (!live.length) return null;
    const prev = AI.focus ? live.filter(function (tr) { return tr.id === AI.focus.id; })[0] : null;
    let moving = null;
    live.forEach(function (tr) {
      if (tr.distOk && tr.kmh >= 1.2 && (!moving || tr.kmh > moving.kmh)) moving = tr;
    });
    if (!moving) {
      if (prev) return prev;
      return live.slice().sort(function (a, b) { return aiTrackArea(b) - aiTrackArea(a); })[0];
    }
    if (prev && prev.distOk && prev.kmh >= moving.kmh * 0.65) return prev;   // 잦은 전환 방지
    return moving;
  }

  function updateAi(t) {
    AI.focus = pickAiFocus(t);
    const f = AI.focus;
    state.aiLabel = f && E.objectSize(f.label) ? E.objectSize(f.label).name : (f ? f.label : '');
    const aliveMs = Math.max(900, AI.intervalMs * 2.2);
    if (state.autoDist && f && f.distOk && t - f.lastT < aliveMs) {
      applyAutoDistance(f.meters);
    }
  }

  /* --------------------------------------------------------------- 오버레이 */
  let ovW = 0, ovH = 0, dpr = 1;
  function fitOverlay() {
    const r = el.stage.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(r.width), h = Math.round(r.height);
    if (w !== ovW || h !== ovH) {
      ovW = w; ovH = h;
      el.overlay.width = Math.round(w * dpr);
      el.overlay.height = Math.round(h * dpr);
    }
    return { w: ovW, h: ovH };
  }
  function mapper(boxW, boxH) {
    const sw = state.sourceW || 1280, sh = state.sourceH || 720;
    const s = Math.max(boxW / sw, boxH / sh);
    const ox = (boxW - sw * s) / 2;
    const oy = (boxH - sh * s) / 2;
    return {
      x: function (px) { return px * s + ox; },
      y: function (py) { return py * s + oy; },
      s: s
    };
  }

  function drawOverlay(t) {
    const box = fitOverlay();
    const ctx = el.overlay.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, box.w, box.h);
    if (meas.open) { drawMeasure(ctx, box); return; }
    const map = mapper(box.w, box.h);

    // 구간 통과 선
    if (state.mode === 'gate') drawGate(ctx, box);

    // AI가 잡은 물체 박스 (거리·속력 라벨까지)
    drawAiTracks(ctx, box, map, t);

    // AI가 속력을 따라가는 중이면 모션 박스는 그리지 않는다 (박스가 겹쳐 보이지 않게)
    if (state.speedSrc === 'ai' && AI.focus) {
      if (state.mode === 'live' && !AI.tracks.length) drawIdleHint(ctx, box);
      return;
    }

    if (!tracker.has || state.kmh < 0.25) {
      if (state.mode === 'live' && state.cameraReady) drawIdleHint(ctx, box);
      return;
    }

    const srcW = proc.width, srcH = proc.height;
    const kx = (state.sourceW || 1280) / srcW;
    const ky = (state.sourceH || 720) / srcH;

    // 궤적
    const trail = tracker.trail;
    if (trail.length > 2) {
      ctx.beginPath();
      for (let i = 0; i < trail.length; i++) {
        const x = map.x(trail[i].x * kx), y = map.y(trail[i].y * ky);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      const grad = ctx.createLinearGradient(0, 0, box.w, 0);
      grad.addColorStop(0, 'rgba(56,224,200,0)');
      grad.addColorStop(1, 'rgba(56,224,200,.85)');
      ctx.strokeStyle = grad;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.stroke();
    }

    // 추적 박스
    const b = tracker.raw;
    const rx = map.x(b.x * kx), ry = map.y(b.y * ky);
    const rw = Math.max(18, map.x((b.x + b.w) * kx) - rx);
    const rh = Math.max(18, map.y((b.y + b.h) * ky) - ry);
    const cx = rx + rw / 2, cy = ry + rh / 2;
    const hot = state.kmh > 60;
    ctx.strokeStyle = hot ? 'rgba(255,120,60,.95)' : 'rgba(56,224,200,.92)';
    ctx.lineWidth = 2;
    const corner = Math.min(14, rw * 0.35, rh * 0.35);
    ctx.beginPath();
    // 네 모서리 브래킷
    ctx.moveTo(rx, ry + corner); ctx.lineTo(rx, ry); ctx.lineTo(rx + corner, ry);
    ctx.moveTo(rx + rw - corner, ry); ctx.lineTo(rx + rw, ry); ctx.lineTo(rx + rw, ry + corner);
    ctx.moveTo(rx + rw, ry + rh - corner); ctx.lineTo(rx + rw, ry + rh); ctx.lineTo(rx + rw - corner, ry + rh);
    ctx.moveTo(rx + corner, ry + rh); ctx.lineTo(rx, ry + rh); ctx.lineTo(rx, ry + rh - corner);
    ctx.stroke();

    // 중심 조준점
    ctx.beginPath();
    ctx.arc(cx, cy, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = hot ? '#ff8a4c' : '#38e0c8';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, 11, 0, Math.PI * 2);
    ctx.strokeStyle = hot ? 'rgba(255,138,76,.45)' : 'rgba(56,224,200,.45)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // AI 박스가 같은 물체를 잡고 있으면 모션 박스 라벨은 겹치므로 생략한다
    ctx.font = '600 10px ui-monospace, monospace';
    let aiOverlap = false;
    for (let i = 0; i < AI.tracks.length; i++) {
      const tr = AI.tracks[i];
      if (t - tr.lastT > 700) continue;
      const ax = map.x(tr.box.x), ay = map.y(tr.box.y);
      const aw = map.x(tr.box.x + tr.box.w) - ax, ah = map.y(tr.box.y + tr.box.h) - ay;
      const ix = Math.max(0, Math.min(rx + rw, ax + aw) - Math.max(rx, ax));
      const iy = Math.max(0, Math.min(ry + rh, ay + ah) - Math.max(ry, ay));
      const inter = ix * iy, uni = rw * rh + aw * ah - inter;
      if (uni > 0 && inter / uni > 0.3) { aiOverlap = true; break; }
    }

    // 속도 라벨
    const label = !aiOverlap && state.kmh >= 1 ? Math.round(state.kmh) + ' km/h' : '';
    if (label) {
      ctx.font = '600 10px ui-monospace, monospace';
      const tw = ctx.measureText(label).width + 10;
      const lx = clamp(cx - tw / 2, 2, box.w - tw - 2);
      const ly = clamp(ry - 19, 2, box.h - 20);
      ctx.fillStyle = 'rgba(6,10,14,.78)';
      ctx.beginPath();
      if (ctx.roundRect) { ctx.roundRect(lx, ly, tw, 15, 4); ctx.fill(); }
      else ctx.fillRect(lx, ly, tw, 15);
      ctx.fillStyle = hot ? '#ffb08a' : '#8ff2e4';
      ctx.fillText(label, lx + 5, ly + 11);
    }
  }

  function drawGate(ctx, box) {
    const A = state.gateA, B = state.gateB;
    const active = gate.state;
    [['A', A, '#ffcc33'], ['B', B, '#38e0c8']].forEach(function (g) {
      const x = g[1] * box.w;
      ctx.save();
      ctx.setLineDash(g[0] === 'A' ? [] : [7, 5]);
      ctx.strokeStyle = g[2];
      ctx.lineWidth = 2;
      ctx.globalAlpha = 0.95;
      ctx.beginPath();
      ctx.moveTo(x, 6);
      ctx.lineTo(x, box.h - 6);
      ctx.stroke();
      ctx.restore();
      // 라벨 + 손잡이
      ctx.beginPath();
      ctx.fillStyle = g[2];
      ctx.globalAlpha = 0.95;
      if (ctx.roundRect) { ctx.roundRect(x - 9, box.h / 2 - 11, 18, 22, 5); ctx.fill(); }
      else ctx.fillRect(x - 9, box.h / 2 - 11, 18, 22);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#0b0f14';
      ctx.font = '800 11px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(g[0], x, box.h / 2 + 4);
      ctx.textAlign = 'left';
    });

    // A~B 영역 표시
    const x1 = Math.min(A, B) * box.w, x2 = Math.max(A, B) * box.w;
    ctx.fillStyle = active === 'running' ? 'rgba(56,224,200,.13)' : 'rgba(255,204,51,.07)';
    ctx.fillRect(x1, 0, x2 - x1, box.h);

    // 거리 배지
    const label = state.gateMeters.toFixed(1) + ' m';
    ctx.font = '700 10px ui-monospace, monospace';
    const tw = ctx.measureText(label).width + 12;
    const mx = (x1 + x2) / 2;
    ctx.fillStyle = 'rgba(8,12,17,.85)';
    ctx.beginPath();
    if (ctx.roundRect) { ctx.roundRect(mx - tw / 2, box.h - 30, tw, 16, 5); ctx.fill(); }
    else ctx.fillRect(mx - tw / 2, box.h - 30, tw, 16);
    ctx.fillStyle = active === 'running' ? '#8ff2e4' : '#e8d9a8';
    ctx.textAlign = 'center';
    ctx.fillText(label, mx, box.h - 18);
    ctx.textAlign = 'left';
  }

  function drawIdleHint(ctx, box) {
    ctx.font = '600 10px ui-monospace, monospace';
    ctx.fillStyle = 'rgba(200,214,232,.5)';
    ctx.textAlign = 'center';
    const msg = AI.status === 'ready'
      ? '사람·자동차를 비추면 거리·속력을 자동으로 잽니다'
      : '움직이는 물체를 비춰 주세요';
    ctx.fillText(msg, box.w / 2, box.h - 46);
    ctx.textAlign = 'left';
  }

  /** AI 트랙 박스 + [사람 · 3.2m · 14 km/h] 라벨 */
  function drawAiTracks(ctx, box, map, t) {
    if (!AI.tracks.length) return;
    AI.tracks.forEach(function (tr) {
      if (t - tr.lastT > 700) return;
      const r = tr.box;
      const x = map.x(r.x), y = map.y(r.y);
      const w = Math.max(10, map.x(r.x + r.w) - x);
      const h = Math.max(10, map.y(r.y + r.h) - y);
      if (x + w < 0 || y + h < 0 || x > box.w || y > box.h) return;
      const focus = !!(AI.focus && tr.id === AI.focus.id);
      const hot = focus && state.speedSrc === 'ai' && tr.kmh > 60;
      const col = hot ? 'rgba(255,138,76,.95)' : focus ? 'rgba(56,224,200,.95)' : 'rgba(120,190,255,.6)';

      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = focus ? 2 : 1.2;
      if (!focus) ctx.setLineDash([5, 4]);
      ctx.strokeRect(x, y, w, h);
      ctx.restore();

      const std = E.objectSize(tr.label);
      const parts = [std ? std.name : (tr.label || '물체')];
      if (tr.distOk) parts.push(tr.meters.toFixed(1) + 'm');
      if (state.autoDist && tr.distOk && tr.kmh >= 1) parts.push(Math.round(tr.kmh) + ' km/h');
      const label = parts.join(' · ');

      ctx.font = '700 9.5px ui-monospace, monospace';
      const tw = Math.min(box.w - 8, ctx.measureText(label).width + 10);
      const lx = clamp(x, 3, box.w - tw - 3);
      // 위쪽 상단 바(모드·AI·최고 배지)와 겹치면 박스 안쪽 위에 그린다
      let ly = y - 15;
      if (ly < 40) ly = Math.min(y + 3, box.h - 16);
      ly = clamp(ly, 3, box.h - 16);
      ctx.fillStyle = focus ? 'rgba(6,10,14,.86)' : 'rgba(6,10,14,.68)';
      ctx.beginPath();
      if (ctx.roundRect) { ctx.roundRect(lx, ly, tw, 14, 4); ctx.fill(); }
      else ctx.fillRect(lx, ly, tw, 14);
      ctx.fillStyle = hot ? '#ffb08a' : focus ? '#8ff2e4' : '#a9c8f0';
      ctx.fillText(label, lx + 5, ly + 10.5);
    });
  }

  /* ============================================================ 📏 거리 재기 */
  /* 폰 기울기(DeviceOrientation)로 바닥 한 점까지 거리를 재는 측정기.
     d = h · tan(내림각).  구간 통과 모드에서는 A·B 두 점을 찍어
     코사인 법칙으로 A↔B 실제 거리를 계산한다. */

  const orient = {
    beta: null, gamma: null, alpha: null, tilt: null,
    at: 0, absolute: false, events: 0
  };
  let orientPermission = 'unknown';   // unknown | granted | denied | unsupported

  function onOrientation(e) {
    if (!e) return;
    if (!e.absolute && orient.absolute) return;   // 절대 방위 센서를 우선
    if (e.beta == null && e.gamma == null) return;
    orient.beta = e.beta;
    orient.gamma = e.gamma;
    orient.alpha = e.alpha;
    orient.absolute = !!e.absolute;
    orient.tilt = E.tiltFromOrientation(e.beta, e.gamma);
    orient.at = performance.now();
    orient.events++;
  }
  window.addEventListener('deviceorientationabsolute', onOrientation, true);
  window.addEventListener('deviceorientation', onOrientation, true);

  /** iOS 는 권한 허용 뒤에 리스너를 다시 붙여야 이벤트가 온다 */
  function rebindOrientation() {
    window.removeEventListener('deviceorientationabsolute', onOrientation, true);
    window.removeEventListener('deviceorientation', onOrientation, true);
    window.addEventListener('deviceorientationabsolute', onOrientation, true);
    window.addEventListener('deviceorientation', onOrientation, true);
  }

  /** iOS 13+ Safari: 사용자 제스처 안에서만 센서 권한을 물어볼 수 있다 */
  function requestOrientation() {
    const D = window.DeviceOrientationEvent;
    if (!D) { orientPermission = 'unsupported'; return Promise.resolve('unsupported'); }
    if (typeof D.requestPermission === 'function') {
      return D.requestPermission().then(function (r) {
        orientPermission = r === 'granted' ? 'granted' : 'denied';
        if (orientPermission === 'granted') rebindOrientation();
        return orientPermission;
      }).catch(function () {
        orientPermission = 'denied';
        return 'denied';
      });
    }
    orientPermission = 'granted';
    return Promise.resolve('granted');
  }

  const meas = {
    open: false,
    kind: 'live',     // live | gate
    step: 'single',   // single | a | b | ready
    height: 1.4,
    zero: 0,          // 영점 보정 오프셋(도)
    sim: false,
    simDeg: 60,
    a: null, b: null, span: null,
    reading: null
  };

  const REASON_TEXT = {
    no_sensor: '센서 값 없음 · 시뮬레이션 켜기',
    too_level: '조금 더 아래 바닥을 조준하세요',
    too_down: '발밑이에요 · 조금 앞 바닥을 조준하세요',
    clamped: '너무 멀어요 (최대 30m)',
    height: '폰 높이를 입력하세요'
  };

  /** 지금 폰이 가리키는 내림각(수직 아래 0°) */
  function liveTilt() {
    if (meas.sim) return { deg: meas.simDeg, source: 'sim' };
    if (orient.tilt == null) {
      return { deg: null, source: orientPermission === 'denied' ? 'denied' : 'none' };
    }
    if (performance.now() - orient.at > 1500) return { deg: null, source: 'stale' };
    return { deg: clamp(orient.tilt + meas.zero, 0, 180), source: 'sensor' };
  }

  function measReading() {
    const t = liveTilt();
    const dist = t.deg == null
      ? { ok: false, meters: 0, raw: 0, reason: 'no_sensor' }
      : E.tiltDistance({ heightM: meas.height, tiltDeg: t.deg });
    return { deg: t.deg, dist: dist, source: t.source };
  }

  function fmtMeters(m) {
    if (!(m > 0)) return '0.0';
    return m >= 10 ? m.toFixed(1) : m.toFixed(2);
  }

  function updateMeasure() {
    if (!meas.open) return;
    const r = measReading();
    meas.reading = r;
    el.mAngle.textContent = r.deg == null ? '--' : String(Math.round(r.deg));
    if (r.dist.ok) {
      el.mDist.textContent = fmtMeters(r.dist.meters);
      el.mDistNote.textContent = REASON_TEXT[r.dist.reason] || '이 거리로 적용할 수 있어요';
      el.mDistNote.className = 'mh-note' + (r.dist.reason ? ' warn' : ' good');
    } else {
      el.mDist.textContent = '--';
      el.mDistNote.textContent = REASON_TEXT[r.dist.reason] || '조준 중';
      el.mDistNote.className = 'mh-note warn';
    }
    // 센서 상태 배지
    let badge = '센서 없음 · 시뮬레이션';
    let cls = 'warn';
    if (r.source === 'sensor') { badge = '센서 연결됨'; cls = 'on'; }
    else if (r.source === 'sim') { badge = '시뮬레이션'; cls = 'on'; }
    else if (r.source === 'denied') { badge = '센서 권한 거부'; }
    else if (r.source === 'stale') { badge = '센서 값 멈춤'; }
    if (el.mSensorBadge.textContent !== badge) el.mSensorBadge.textContent = badge;
    if (el.mSensorBadge.className !== 'mbadge ' + cls) el.mSensorBadge.className = 'mbadge ' + cls;
  }

  function setMeasureHeight(h, silent) {
    const v = clamp(Number(h) || 1.4, 0.3, 2.5);
    meas.height = Math.round(v * 100) / 100;
    state.height = meas.height;
    el.mHeightOut.textContent = meas.height + ' m';
    $('mHeight').value = String(meas.height);
    document.querySelectorAll('#mHeightPresets button').forEach(function (b) {
      b.classList.toggle('on', Math.abs(parseFloat(b.dataset.h) - meas.height) < 0.001);
    });
    if (!silent) { saveStore(); updateMeasure(); }
  }

  function setSim(on) {
    meas.sim = !!on;
    el.btnMeasSim.classList.toggle('on', meas.sim);
    el.btnMeasSim.setAttribute('aria-checked', meas.sim ? 'true' : 'false');
    el.btnMeasSim.textContent = meas.sim ? '켜짐' : '꺼짐';
    el.mSim.classList.toggle('hidden', !meas.sim);
    if (meas.sim) el.mSim.value = String(meas.simDeg);
    updateMeasure();
  }

  function syncMeasureUI() {
    const gate = meas.kind === 'gate';
    el.btnMeasCaptureA.classList.toggle('hidden', !gate || meas.step !== 'a');
    el.btnMeasCaptureB.classList.toggle('hidden', !gate || meas.step !== 'b');
    el.btnMeasApplySingle.classList.toggle('hidden', !gate || meas.step !== 'ready');
    el.btnMeasApply.classList.toggle('hidden', gate && meas.step !== 'ready');

    let guide = '폰을 <b>세로로 들고</b> 바닥 한 점을 화면 중앙 <b>+</b> 에 맞추세요.';
    let note = '';
    let noteShown = false;
    let stepTxt = '';

    if (!gate) {
      el.btnMeasApply.textContent = '✅ 이 거리로 적용';
      stepTxt = '바닥 한 점을 ＋에 맞추고 [적용]';
    } else if (meas.step === 'a') {
      stepTxt = '① A 지점 바닥을 ＋에 맞추고 [A 찍기]';
      guide = 'A 지점 바닥을 조준해 <b>A 찍기</b>. 폰을 B 쪽으로 돌려 B 지점을 찍으면 두 점 사이 거리를 계산합니다.';
    } else if (meas.step === 'b') {
      stepTxt = '② 폰을 B 쪽으로 돌려 B 지점 조준';
      guide = '폰을 <b>B 지점 쪽으로 돌려</b> 바닥을 ＋에 맞추고 <b>B 찍기</b>.';
      note = '① A ' + fmtMeters(meas.a.meters) + 'm 찍음';
      noteShown = true;
    } else if (meas.step === 'ready' && meas.span) {
      stepTxt = 'A↔B ' + meas.span.meters.toFixed(1) + 'm 계산됨';
      el.btnMeasApply.textContent = '✅ A↔B ' + meas.span.meters.toFixed(1) + 'm 적용';
      el.btnMeasApplySingle.textContent = '② ' + fmtMeters(meas.b.meters) + 'm 만 적용';
      guide = meas.span.mode === 'cosine'
        ? '두 점 거리와 방위각 차이로 계산했어요. 맞으면 <b>적용</b>.'
        : '방위각을 못 읽어 두 거리의 <b>차이</b>로 계산했어요. 폰을 돌려 잰 게 아니라면 다시 찍으세요.';
      note = '① ' + fmtMeters(meas.a.meters) + 'm · ② ' + fmtMeters(meas.b.meters) + 'm' +
        (meas.span.yawDelta == null ? ' · 방위각 없음' : ' · 방위 ' + Math.round(meas.span.yawDelta) + '°') +
        ' → ' + meas.span.meters.toFixed(1) + 'm';
      noteShown = true;
    }
    if (meas.zero) guide += ' · 영점 보정 ' + (meas.zero > 0 ? '+' : '') + meas.zero.toFixed(1) + '°';
    if (el.mGuide.innerHTML !== guide) el.mGuide.innerHTML = guide;
    if (el.mStep.textContent !== stepTxt) el.mStep.textContent = stepTxt;
    el.mSpanNote.classList.toggle('hidden', !noteShown);
    if (noteShown && el.mSpanNote.textContent !== note) el.mSpanNote.textContent = note;
  }

  async function openMeasure(kind) {
    const next = kind || (state.mode === 'gate' ? 'gate' : 'live');
    meas.kind = next;
    meas.open = true;
    meas.a = null;
    meas.b = null;
    meas.span = null;
    meas.step = next === 'gate' ? 'a' : 'single';
    el.stage.classList.add('measuring');
    el.measHud.classList.remove('hidden');
    el.measureCtl.classList.remove('hidden');
    el.liveCtl.classList.add('hidden');
    el.gateCtl.classList.add('hidden');
    el.permPanel.classList.add('hidden');   // 조준 화면을 가리지 않게
    setMeasureHeight(meas.height, true);
    syncMeasureUI();
    startLoop();
    updateMeasure();
    const perm = await requestOrientation();
    if (perm === 'denied') toast('센서 권한이 거부됐어요 — 시뮬레이션으로 확인할 수 있어요');
    // 센서가 아예 없으면(데스크탑·권한 거부) 시뮬레이션을 켜 준다
    setTimeout(function () {
      if (meas.open && !meas.sim && orient.tilt == null) {
        setSim(true);
        toast('센서 값을 받지 못했어요 — 각도 시뮬레이션을 켰습니다');
      }
    }, 1300);
  }

  function closeMeasure() {
    meas.open = false;
    el.stage.classList.remove('measuring');
    el.measHud.classList.add('hidden');
    el.measureCtl.classList.add('hidden');
    el.liveCtl.classList.toggle('hidden', state.mode !== 'live');
    el.gateCtl.classList.toggle('hidden', state.mode !== 'gate');
    el.mSim.classList.add('hidden');
    if (state.cameraError && state.source === 'camera') showPerm(true);
    updateReadout();
    drawOverlay(performance.now());
    if (!currentSource()) stopLoop();
  }

  function applyGateMeters(m) {
    const v = clamp(Math.round(m * 10) / 10, 0.3, 30);
    setGateMeters(v);
    return v;
  }

  function applyMeasure() {
    const r = meas.reading || measReading();
    if (meas.kind === 'live') {
      if (!r.dist || !r.dist.ok) { toast(REASON_TEXT[r.dist && r.dist.reason] || '거리를 읽지 못했어요'); return false; }
      const v = clamp(Math.round(r.dist.meters * 10) / 10, 0.3, 20);
      setDistance(v);
      toast('물체까지 거리 ' + v.toFixed(1) + 'm 로 적용');
      closeMeasure();
      return true;
    }
    if (meas.step === 'ready' && meas.span && meas.span.ok) {
      const v = applyGateMeters(meas.span.meters);
      toast('A↔B ' + v.toFixed(1) + 'm 로 적용');
      closeMeasure();
      return true;
    }
    toast('먼저 A 지점과 B 지점을 찍어 주세요');
    return false;
  }

  function applySingle() {
    if (meas.kind !== 'gate' || !meas.b) { toast('먼저 B 지점을 찍어 주세요'); return false; }
    const v = applyGateMeters(meas.b.meters);
    toast('A↔B 거리를 ' + v.toFixed(1) + 'm 로 적용');
    closeMeasure();
    return true;
  }

  function capturePoint(which) {
    const r = measReading();
    if (!r.dist || !r.dist.ok) { toast(REASON_TEXT[r.dist && r.dist.reason] || '거리를 읽지 못했어요'); return null; }
    const pt = {
      meters: r.dist.meters,
      tilt: r.deg,
      alpha: typeof orient.alpha === 'number' && isFinite(orient.alpha) ? orient.alpha : null
    };
    if (which === 'a') {
      meas.a = pt;
      meas.b = null;
      meas.span = null;
      meas.step = 'b';
    } else {
      if (!meas.a) { meas.a = null; meas.step = 'a'; toast('먼저 A 지점을 찍어 주세요'); return null; }
      meas.b = pt;
      const yawDelta = (meas.a.alpha != null && meas.b.alpha != null)
        ? E.normalizeYawDelta(meas.a.alpha, meas.b.alpha) : null;
      meas.span = E.spanDistance({ d1: meas.a.meters, d2: meas.b.meters, yawDeltaDeg: yawDelta });
      meas.span.yawDelta = yawDelta;
      meas.step = 'ready';
    }
    syncMeasureUI();
    updateMeasure();
    return pt;
  }

  function resetMeasurePoints() {
    meas.a = null; meas.b = null; meas.span = null;
    meas.step = meas.kind === 'gate' ? 'a' : 'single';
    syncMeasureUI();
    updateMeasure();
    toast(meas.kind === 'gate' ? 'A 지점부터 다시 찍으세요' : '다시 조준하세요');
  }

  function zeroCalibrate() {
    if (meas.sim) { toast('시뮬레이션에서는 영점이 필요 없어요'); return; }
    if (orient.tilt == null) { toast('센서 값을 받지 못했어요'); return; }
    meas.zero = Math.round((90 - orient.tilt) * 10) / 10;
    saveStore();
    syncMeasureUI();
    updateMeasure();
    toast(meas.zero === 0 ? '영점 OK (오프셋 0°)' : '수직 영점 보정 ' + (meas.zero > 0 ? '+' : '') + meas.zero + '°');
  }

  function drawMeasure(ctx, box) {
    const cx = box.w / 2, cy = box.h / 2;
    const reading = meas.reading;
    const good = !!(reading && reading.dist && reading.dist.ok);
    const col = good ? 'rgba(56,224,200,.95)' : 'rgba(255,204,51,.92)';

    // 뷰파인더 느낌의 비네트
    const rad = Math.min(box.w, box.h) * 0.30;
    const g = ctx.createRadialGradient(cx, cy, rad * 0.6, cx, cy, rad * 1.7);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,.42)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, box.w, box.h);

    // 조준 원
    ctx.strokeStyle = 'rgba(230,240,255,.30)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, rad * 0.62, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = good ? 'rgba(56,224,200,.28)' : 'rgba(255,204,51,.22)';
    ctx.setLineDash([3, 5]);
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // 십자 조준점 (+)
    const s = Math.min(30, box.w * 0.09);
    ctx.strokeStyle = col;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - s, cy); ctx.lineTo(cx - 6, cy);
    ctx.moveTo(cx + 6, cy); ctx.lineTo(cx + s, cy);
    ctx.moveTo(cx, cy - s); ctx.lineTo(cx, cy - 6);
    ctx.moveTo(cx, cy + 6); ctx.lineTo(cx, cy + s);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = col;
    ctx.fill();

    // 바닥 기준 표시 (아래쪽 작은 삼각 눈금)
    ctx.beginPath();
    ctx.moveTo(cx - 5, box.h - 62);
    ctx.lineTo(cx + 5, box.h - 62);
    ctx.lineTo(cx, box.h - 54);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255,255,255,.22)';
    ctx.fill();

    // 찍은 지점 표시
    if (meas.kind === 'gate') {
      const marks = [['A', meas.a], ['B', meas.b]];
      let mx = cx - 26;
      marks.forEach(function (mk) {
        if (!mk[1]) return;
        const label = mk[0] + ' ' + fmtMeters(mk[1].meters) + 'm';
        ctx.font = '700 9px ui-monospace, monospace';
        const tw = ctx.measureText(label).width + 10;
        ctx.fillStyle = 'rgba(6,10,14,.82)';
        ctx.beginPath();
        if (ctx.roundRect) { ctx.roundRect(mx, cy + 40, tw, 15, 4); ctx.fill(); }
        else ctx.fillRect(mx, cy + 40, tw, 15);
        ctx.fillStyle = mk[0] === 'A' ? '#ffcc33' : '#38e0c8';
        ctx.fillText(label, mx + 5, cy + 51);
        mx += tw + 6;
      });
    }
  }

  /* ------------------------------------------------------------------ 데모 씬 */
  const demo = {
    w: 960, h: 540, speed: 1125, x: -140, last: 0, trail: [],
    init: function () {
      el.demoView.width = this.w;
      el.demoView.height = this.h;
    },
    reset: function () {
      this.x = -140; this.last = 0; this.trail = [];
    },
    render: function (t) {
      const ctx = el.demoView.getContext('2d');
      const W = this.w, H = this.h;
      const dt = this.last ? Math.min(0.08, (t - this.last) / 1000) : 0.016;
      this.last = t;
      this.x += this.speed * dt;
      if (this.x > W + 150) this.x = -150;

      // 배경 (정지 화면 — 프레임 차이에 영향 없음)
      const bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, '#0a1520');
      bg.addColorStop(0.55, '#0b1017');
      bg.addColorStop(1, '#05070a');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      // 원근 도로
      ctx.save();
      ctx.strokeStyle = 'rgba(70,110,140,.5)';
      ctx.lineWidth = 2;
      for (let i = 0; i <= 12; i++) {
        const yy = H * 0.62 + Math.pow(i / 12, 1.7) * (H * 0.38);
        ctx.globalAlpha = 0.25 + i * 0.04;
        ctx.beginPath();
        ctx.moveTo(0, yy);
        ctx.lineTo(W, yy);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      // 차선
      ctx.strokeStyle = 'rgba(255,204,51,.28)';
      ctx.setLineDash([40, 34]);
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(0, H * 0.83);
      ctx.lineTo(W, H * 0.83);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      // 거리 표지판
      ctx.fillStyle = 'rgba(120,150,180,.10)';
      ctx.fillRect(W * 0.72, H * 0.60, 120, 96);
      ctx.fillStyle = 'rgba(160,200,230,.18)';
      ctx.font = '700 20px ui-monospace, monospace';
      ctx.fillText('TEST', W * 0.72 + 12, H * 0.60 + 40);
      ctx.fillText('TRACK', W * 0.72 + 12, H * 0.60 + 68);

      // 물체 (움직이는 공)
      const y = H * 0.56;
      const r = 40;
      // 잔상
      for (let i = 10; i >= 1; i--) {
        ctx.globalAlpha = 0.05 * (11 - i) / 10;
        ctx.beginPath();
        ctx.arc(this.x - i * 34, y, r * (0.55 + i * 0.03), 0, Math.PI * 2);
        ctx.fillStyle = '#ff9d2e';
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      const g = ctx.createRadialGradient(this.x - 12, y - 13, 3, this.x, y, r);
      g.addColorStop(0, '#fff4c8');
      g.addColorStop(0.45, '#ffb938');
      g.addColorStop(1, '#c25a00');
      ctx.beginPath();
      ctx.arc(this.x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = g;
      ctx.shadowColor = 'rgba(255,150,20,.85)';
      ctx.shadowBlur = 18;
      ctx.fill();
      ctx.shadowBlur = 0;

      // 바닥 반사
      ctx.globalAlpha = 0.12;
      ctx.beginPath();
      ctx.ellipse(this.x, y + r + 18, r * 1.1, 12, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#ffb938';
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  };

  /* ------------------------------------------------------------------ 소스 */
  function currentSource() {
    if (state.source === 'demo') return { el: el.demoView, w: demo.w, h: demo.h, kind: 'demo' };
    if (!el.cam.videoWidth) return null;
    return { el: el.cam, w: el.cam.videoWidth, h: el.cam.videoHeight, kind: state.source };
  }

  function showBoot(on, text) {
    el.boot.classList.toggle('hidden', !on);
    if (text) el.boot.lastChild.textContent = text;
  }
  function showPerm(on, text) {
    el.permPanel.classList.toggle('hidden', !on);
    if (text) el.permText.innerHTML = text;
  }

  async function startCamera(facing) {
    stopLoop();
    showPerm(false);
    showBoot(true, '카메라 준비 중…');
    el.demoView.classList.add('hidden');
    el.cam.classList.remove('hidden');
    state.source = 'camera';
    syncSourceButtons();
    try {
      if (el.cam.srcObject) {
        el.cam.srcObject.getTracks().forEach(function (tr) { tr.stop(); });
        el.cam.srcObject = null;
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('unsupported');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: facing },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        }
      });
      if (el.cam.getAttribute('src')) {
        el.cam.removeAttribute('src');
        el.cam.load();
      }
      el.cam.srcObject = stream;
      await el.cam.play().catch(function () {});
      if (el.cam.readyState < 2) {
        await new Promise(function (res) {
          el.cam.addEventListener('loadedmetadata', res, { once: true });
          setTimeout(res, 1500);
        });
      }
      state.sourceW = el.cam.videoWidth || 1280;
      state.sourceH = el.cam.videoHeight || 720;
      state.cameraReady = true;
      state.cameraError = false;
      el.cam.classList.toggle('mirror', facing === 'user');
      showBoot(false);
      showPerm(false);
      resetMeasure();
      startLoop();
    } catch (err) {
      state.cameraReady = false;
      state.cameraError = true;
      showBoot(false);
      const name = err && err.name ? err.name : '';
      let msg = '권한이 거부되었거나 카메라가 없습니다.<br>데모로 먼저 확인해 보세요.';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        msg = '카메라 권한이 거부되었습니다.<br>주소창의 자물쇠 → 카메라 허용 후 다시 시도하세요.';
      } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        msg = '사용 가능한 카메라를 찾지 못했습니다.<br>데모나 동영상 파일로 확인할 수 있어요.';
      } else if (name === 'NotReadableError') {
        msg = '다른 앱이 카메라를 쓰고 있습니다.<br>그 앱을 닫고 다시 시도하세요.';
      }
      showPerm(true, msg);
      setSourceButton('camera', false);
      el.srcInfo.textContent = '카메라 없음';
    }
  }

  function startDemo() {
    stopLoop();
    if (el.cam.srcObject) {
      el.cam.srcObject.getTracks().forEach(function (tr) { tr.stop(); });
      el.cam.srcObject = null;
    }
    el.cam.removeAttribute('src');
    el.cam.load();
    el.cam.classList.add('hidden');
    el.demoView.classList.remove('hidden');
    demo.init();
    demo.reset();
    state.source = 'demo';
    state.sourceW = demo.w;
    state.sourceH = demo.h;
    state.cameraReady = true;
    syncFooter();
    showPerm(false);
    showBoot(false);
    syncSourceButtons();
    resetMeasure();
    startLoop();
  }

  function startFile(file) {
    stopLoop();
    if (el.cam.srcObject) {
      el.cam.srcObject.getTracks().forEach(function (tr) { tr.stop(); });
      el.cam.srcObject = null;
    }
    if (state.fileUrl) URL.revokeObjectURL(state.fileUrl);
    state.fileUrl = URL.createObjectURL(file);
    el.demoView.classList.add('hidden');
    el.cam.classList.remove('hidden');
    el.cam.classList.remove('mirror');
    el.cam.src = state.fileUrl;
    el.cam.loop = true;
    state.source = 'file';
    syncSourceButtons();
    showPerm(false);
    showBoot(true, '영상 불러오는 중…');
    el.cam.play().then(function () {
      state.sourceH = el.cam.videoHeight || 720;
      state.sourceW = el.cam.videoWidth || 1280;
      state.cameraReady = true;
      syncFooter();
      showBoot(false);
      resetMeasure();
      startLoop();
    }).catch(function () {
      showBoot(false);
      showPerm(true, '이 동영상을 재생할 수 없습니다.<br>MP4(H.264) 파일을 써 보세요.');
    });
  }

  function syncSourceButtons() {
    document.querySelectorAll('.src').forEach(function (b) {
      b.classList.toggle('on', b.dataset.src === state.source);
    });
  }
  function setSourceButton(kind, on) {
    document.querySelectorAll('.src').forEach(function (b) {
      if (b.dataset.src === kind) b.classList.toggle('on', on);
    });
  }

  /* ------------------------------------------------------------------ 루프 */
  function startLoop() {
    if (!raf) raf = requestAnimationFrame(loop);
  }
  function stopLoop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }
  function resetMeasure() {
    tracker.reset();
    gate.reset();
    AI.tracks = [];
    AI.focus = null;
    AI.srcKey = '';
    AI.tracker.reset();
    state.kmh = 0; state.mps = 0;
    state.gateState = 'idle'; state.gateResult = null;
    detector.reset();
    updateReadout();
  }

  function sensThreshold(s) {
    return Math.round(46 - s * 4);
  }

  function loop(t) {
    raf = requestAnimationFrame(loop);
    const src = currentSource();
    if (meas.open) {
      // 거리 재기 중에는 속력 추적 대신 조준점·거리만 갱신한다
      updateMeasure();
      if (src && src.kind === 'demo') demo.render(t);
      drawOverlay(t);
      return;
    }
    if (!src) { drawOverlay(t); return; }

    // FPS 계산
    fpsStamps.push(t);
    while (fpsStamps.length > 2 && t - fpsStamps[0] > 1000) fpsStamps.shift();
    if (fpsStamps.length > 5) {
      const span = (fpsStamps[fpsStamps.length - 1] - fpsStamps[0]) / 1000;
      if (span > 0.2) el.fpsBadge.textContent = Math.round((fpsStamps.length - 1) / span) + ' FPS';
    }
    if (el.resBadge.textContent !== src.w + '×' + src.h) {
      el.resBadge.textContent = src.w + '×' + src.h;
    }

    // 데모는 매 프레임 그린다
    if (src.kind === 'demo') demo.render(t);

    // 처리용 캔버스 크기를 소스 비율에 맞춤
    const pw = 160;
    const ph = Math.max(48, Math.round((pw * src.h) / src.w));
    if (proc.width !== pw || proc.height !== ph) {
      proc.width = pw; proc.height = ph;
      detector.resize(pw, ph);
      tracker.reset();
    }

    try {
      pctx.drawImage(src.el, 0, 0, pw, ph);
    } catch (e) {
      drawOverlay(t);
      return;
    }
    const img = pctx.getImageData(0, 0, pw, ph);
    const blobs = detector.detect(img.data, sensThreshold(state.sens));

    // 추적 대상 고르기: 이전 위치와 가까운 것 우선
    let target = null;
    if (blobs.length) {
      if (tracker.has) {
        let best = null, bestD = Infinity;
        for (let i = 0; i < blobs.length; i++) {
          const d = Math.hypot(blobs[i].cx - tracker.cx, blobs[i].cy - tracker.cy);
          if (d < bestD) { bestD = d; best = blobs[i]; }
        }
        target = bestD < pw * 0.3 ? best : blobs[0];
      } else {
        target = blobs[0];
      }
    }

    tracker.update(target, t, pw);

    // AI 객체 검출·추적 (모델이 준비되면 주기적으로)
    runAiDetect(t);
    updateAi(t);

    // 픽셀 속도 → 실제 속력 (모션 추적 = AI가 모르는 물체의 폴백)
    const scale = src.w / pw;
    const pxPerSec = tracker.speed() * scale;
    const conv = E.toSpeeds(pxPerSec, {
      distanceM: state.distance,
      fovDeg: state.fov,
      frameWidthPx: src.w
    });
    let kmh = conv.kmh;
    if (!tracker.has || tracker.missing > 3) kmh = 0;
    if (kmh < 0.4) kmh = 0;

    // AI가 물체별로 잡은 속력이 있으면 그쪽을 계기판에 올린다
    let speedSrc = 'motion';
    const focus = AI.focus;
    if (state.autoDist && focus && focus.distOk && focus.kmh >= 0.8 && t - focus.lastT < Math.max(900, AI.intervalMs * 2.2)) {
      kmh = focus.kmh;
      speedSrc = 'ai';
    }
    state.kmh = kmh;
    state.mps = kmh / 3.6;
    state.speedSrc = speedSrc;

    // 최고 속력 + 자동 기록 (실시간 모드에서만)
    if (state.mode === 'live' && kmh > state.peak + 0.05) {
      state.peak = kmh;
      el.peakVal.textContent = String(Math.round(kmh));
      if (kmh > 2 && t - state.lastPeakRec > 1200) {
        state.lastPeakRec = t;
        addRecord('live', kmh, state.mps, { src: speedSrc, label: state.aiLabel, meters: state.distance });
        beep('peak');
      }
    }

    // 구간 통과 게이트
    if (state.mode === 'gate') {
      const box = fitOverlay();
      const map = mapper(box.w, box.h);
      const cxDisp = map.x(tracker.cx * scale);
      const frac = cxDisp / box.w;
      if (tracker.has && tracker.missing < 3 && tracker.speed() * scale > 8) {
        const ev = gate.update(frac, t);
        if (ev && ev.type === 'start') {
          state.gateState = 'running';
          beep('start');
        } else if (ev && ev.type === 'finish') {
          state.gateState = 'done';
          state.gateResult = ev;
          state.kmh = ev.kmh;
          state.mps = ev.mps;
          if (ev.kmh > state.peak) {
            state.peak = ev.kmh;
            el.peakVal.textContent = String(Math.round(ev.kmh));
          }
          addRecord('gate', ev.kmh, ev.mps, { ms: ev.ms, meters: ev.meters });
          beep('peak');
        }
      } else {
        gate.update(null, t);
      }
    }

    updateReadout();
    drawOverlay(t);
  }

  function updateReadout() {
    if (state.mode === 'gate' && state.gateState === 'done' && state.gateResult) {
      el.kmh.textContent = String(Math.round(state.gateResult.kmh));
      el.mps.textContent = state.gateResult.mps.toFixed(2);
      el.gateMsg.textContent = Math.round(state.gateResult.ms) + 'ms · ' + state.gateResult.meters.toFixed(1) + 'm';
      el.readout.classList.add('hot');
      el.readout.classList.remove('slow');
      el.readout.classList.add('flash');
      clearTimeout(updateReadout._flash);
      updateReadout._flash = setTimeout(function () { el.readout.classList.remove('flash'); }, 700);
      return;
    }
    if (state.mode === 'gate') {
      const run = state.gateState === 'running';
      el.kmh.textContent = run ? '—' : '0';
      el.mps.textContent = '0.00';
      el.gateMsg.textContent = run ? '⏱ 측정 중…' : 'A선 앞에서 대기';
      el.readout.classList.remove('hot');
      el.readout.classList.toggle('slow', !run);
      return;
    }
    const k = state.kmh;
    el.kmh.textContent = k >= 10 ? String(Math.round(k)) : k > 0 ? k.toFixed(1) : '0';
    el.mps.textContent = k.toFixed(2);
    if (el.distNow) el.distNow.textContent = state.distance.toFixed(1);
    if (el.distTag) {
      let tag = '수동';
      if (state.autoDist) {
        if (AI.disabled) tag = '수동';
        else if (AI.status === 'ready') tag = 'AI 자동';
        else if (AI.status === 'failed') tag = 'AI 없음';
        else tag = 'AI 대기';
      }
      if (el.distTag.textContent !== tag) el.distTag.textContent = tag;
      el.distTag.classList.toggle('auto', state.autoDist);
    }
    let msg = '움직이는 물체를 비춰 주세요';
    if (state.speedSrc === 'ai' && AI.focus) {
      msg = (state.aiLabel || '물체') + ' 추적 중';
    } else if (k > 0) {
      msg = '추적 중';
    } else if (AI.status === 'ready') {
      msg = '사람·자동차를 비춰 보세요';
    }
    if (el.gateMsg.textContent !== msg) el.gateMsg.textContent = msg;
    el.readout.classList.toggle('hot', k > 60);
    el.readout.classList.toggle('slow', k < 1);
  }

  /* ------------------------------------------------------------------ 모드 */
  function setMode(mode) {
    if (state.mode === mode) return;
    state.mode = mode;
    document.querySelectorAll('#modeSeg button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.mode === mode);
    });
    el.liveCtl.classList.toggle('hidden', mode !== 'live');
    el.gateCtl.classList.toggle('hidden', mode !== 'gate');
    if (el.gateTip) el.gateTip.classList.toggle('hidden', mode !== 'gate');
    gate.A = state.gateA; gate.B = state.gateB; gate.meters = state.gateMeters;
    tracker.reset();
    gate.reset();
    AI.tracks = [];
    AI.focus = null;
    state.gateState = 'idle';
    state.gateResult = null;
    state.kmh = 0; state.mps = 0;
    updateReadout();
  }

  /* ------------------------------------------------------------------ UI 연결 */
  function setDistance(m, opts) {
    const auto = !!(opts && opts.auto);
    state.distance = m;
    const r = $('distRange');
    if (r) r.value = String(m);
    if (el.distOut) {
      el.distOut.textContent = m.toFixed(1) + ' m';
      el.distOut.classList.toggle('auto', auto);
    }
    document.querySelectorAll('#distPresets button').forEach(function (b) {
      b.classList.toggle('on', !auto && Math.abs(parseFloat(b.dataset.d) - m) < 0.001);
    });
    syncFooter();
    updateReadout();
  }

  /** AI가 잡은 거리를 슬라이더·하단 정보줄에 바로 반영 (자동 거리가 켜져 있을 때만) */
  function applyAutoDistance(m) {
    if (!state.autoDist || !(m > 0)) return;
    const v = clamp(Math.round(m * 10) / 10, 0.4, 30);
    state.aiDist = v;
    if (Math.abs(v - state.distance) < 0.05) return;
    setDistance(v, { auto: true });
  }

  /** 「자동 거리(AI)」 토글 — 켜지면 AI가 잡은 거리로 계속 갱신, 끄면 수동 고정 */
  function setAutoDist(on, opts) {
    state.autoDist = !!on;
    if (el.btnAutoDist) {
      el.btnAutoDist.classList.toggle('on', state.autoDist);
      el.btnAutoDist.setAttribute('aria-checked', state.autoDist ? 'true' : 'false');
      el.btnAutoDist.textContent = state.autoDist ? '켜짐' : '꺼짐';
    }
    if (el.distOut) el.distOut.classList.toggle('auto', state.autoDist);
    if (!state.autoDist) {
      state.aiDist = 0;
      setDistance(state.distance);
    } else if (AI.focus && AI.focus.distOk) {
      applyAutoDistance(AI.focus.meters);
    }
    syncFooter();
    updateReadout();
    if (!opts || !opts.silent) saveStore();
  }
  function setFov(v) {
    state.fov = v;
    $('fovRange').value = String(v);
    $('fovOut').textContent = v + '°';
    syncFooter();
  }
  function setSens(v) {
    state.sens = v;
    $('sensRange').value = String(v);
    const names = ['아주 둔감', '아주 둔감', '둔감', '둔감', '보통', '보통', '민감', '민감', '아주 민감', '아주 민감'];
    $('sensOut').textContent = names[v - 1] || '보통';
  }
  function setGateMeters(m) {
    state.gateMeters = m;
    gate.setMeters(m);
    $('gateRange').value = String(m);
    $('gateOut').textContent = m.toFixed(1) + ' m';
    document.querySelectorAll('#gatePresets button').forEach(function (b) {
      b.classList.toggle('on', Math.abs(parseFloat(b.dataset.g) - m) < 0.001);
    });
  }
  function syncFooter() {
    const srcName = state.source === 'demo' ? '데모' : state.source === 'file' ? '동영상' : '카메라';
    el.srcInfo.textContent = srcName + ' · ' + state.sourceW + '×' + state.sourceH;
    const setInfo = document.getElementById('setInfo');
    if (setInfo) {
      const dtag = state.autoDist ? '자동거리(AI)' : '거리';
      setInfo.textContent = '화각 ' + state.fov + '° · ' + dtag + ' ' + state.distance.toFixed(1) + 'm';
    }
  }

  function toast(msg) {
    let t = document.getElementById('toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'toast';
      t.style.cssText = 'position:fixed;left:50%;bottom:22px;transform:translateX(-50%);' +
        'background:rgba(20,24,32,.95);border:1px solid #2b3444;color:#e9eef7;font-size:12px;' +
        'font-weight:700;padding:8px 14px;border-radius:20px;z-index:99;box-shadow:0 8px 24px rgba(0,0,0,.6);' +
        'transition:opacity .25s;pointer-events:none;white-space:nowrap';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.opacity = '1';
    clearTimeout(t._tm);
    t._tm = setTimeout(function () { t.style.opacity = '0'; }, 1600);
  }

  /* ------------------------------------------------------------------ 이벤트 */
  el.modeSeg.addEventListener('click', function (e) {
    const b = e.target.closest('button[data-mode]');
    if (b) setMode(b.dataset.mode);
  });

  document.querySelector('.sourcebar').addEventListener('click', function (e) {
    const b = e.target.closest('button[data-src]');
    if (!b) return;
    const kind = b.dataset.src;
    if (kind === 'camera') startCamera(state.facing);
    else if (kind === 'demo') startDemo();
    else if (kind === 'file') el.fileInput.click();
  });

  el.fileInput.addEventListener('change', function () {
    const f = el.fileInput.files && el.fileInput.files[0];
    if (f) startFile(f);
    el.fileInput.value = '';
  });

  $('btnRetry').addEventListener('click', function () { startCamera(state.facing); });
  $('btnDemo2').addEventListener('click', startDemo);
  $('btnFile2').addEventListener('click', function () { el.fileInput.click(); });

  $('btnFlip').addEventListener('click', function () {
    if (state.source !== 'camera') { toast('카메라 모드에서만 전환됩니다'); return; }
    state.facing = state.facing === 'environment' ? 'user' : 'environment';
    el.btnFlip.classList.add('spin');
    setTimeout(function () { el.btnFlip.classList.remove('spin'); }, 650);
    startCamera(state.facing);
    toast(state.facing === 'environment' ? '후면 카메라' : '전면 카메라');
  });

  el.btnSound.addEventListener('click', function () {
    state.sound = !state.sound;
    el.btnSound.classList.toggle('off', !state.sound);
    el.btnSound.textContent = state.sound ? '🔔' : '🔕';
    if (state.sound) { ensureAudio(); beep('start'); }
    saveStore();
  });

  $('distRange').addEventListener('input', function () {
    if (state.autoDist) { setAutoDist(false); toast('수동 거리로 고정'); }
    setDistance(parseFloat(this.value));
  });
  $('distPresets').addEventListener('click', function (e) {
    const b = e.target.closest('button');
    if (!b) return;
    if (state.autoDist) setAutoDist(false);
    const v = parseFloat(b.dataset.d);
    setDistance(v);
    toast('거리 ' + v.toFixed(1) + 'm 고정 · AI 자동 꺼짐');
  });
  if (el.btnAutoDist) el.btnAutoDist.addEventListener('click', function () {
    setAutoDist(!state.autoDist);
    toast(state.autoDist ? '자동 거리(AI) 켜짐' : '자동 거리 꺼짐 · 수동 거리 사용');
  });
  if (el.aiChip) el.aiChip.addEventListener('click', function () {
    if (AI.disabled) { toast('이 모드에서는 AI를 쓰지 않아요 — 모션 추적만 동작'); return; }
    if (AI.status === 'idle' || AI.status === 'failed') {
      AI.status = 'idle';
      loadAi();
      toast('AI 모델을 다시 불러옵니다');
      return;
    }
    setAutoDist(!state.autoDist);
    toast(state.autoDist ? '자동 거리(AI) 켜짐' : '자동 거리 꺼짐 · 수동 거리 사용');
  });
  $('fovRange').addEventListener('input', function () { setFov(parseInt(this.value, 10)); });
  $('sensRange').addEventListener('input', function () { setSens(parseInt(this.value, 10)); });
  $('gateRange').addEventListener('input', function () { setGateMeters(parseFloat(this.value)); });
  $('gatePresets').addEventListener('click', function (e) {
    const b = e.target.closest('button');
    if (b) setGateMeters(parseFloat(b.dataset.g));
  });

  $('btnClear').addEventListener('click', function () {
    state.records = [];
    state.peak = 0;
    el.peakVal.textContent = '0';
    renderRecords();
    saveStore();
    toast('기록을 비웠습니다');
  });
  $('btnSave').addEventListener('click', function () {
    const k = state.kmh;
    if (!(k > 0.2)) { toast('측정된 속력이 없어요'); return; }
    addRecord(state.mode === 'gate' ? 'gate' : 'live', k, state.mps,
      state.gateResult && state.mode === 'gate' ? state.gateResult : null);
    toast(k.toFixed(1) + ' km/h 저장');
  });

  /* ------------------------------------------------------- 거리 재기 UI */
  $('btnMeasureLive').addEventListener('click', function () { openMeasure('live'); });
  $('btnMeasureGate').addEventListener('click', function () { openMeasure('gate'); });
  $('btnMeasCancel').addEventListener('click', closeMeasure);
  $('btnMeasApply').addEventListener('click', applyMeasure);
  $('btnMeasApplySingle').addEventListener('click', applySingle);
  $('btnMeasCaptureA').addEventListener('click', function () { capturePoint('a'); });
  $('btnMeasCaptureB').addEventListener('click', function () { capturePoint('b'); });
  $('btnMeasRetry').addEventListener('click', resetMeasurePoints);
  $('btnMeasZero').addEventListener('click', zeroCalibrate);
  $('btnMeasSim').addEventListener('click', function () { setSim(!meas.sim); });
  $('mSim').addEventListener('input', function () {
    meas.simDeg = parseFloat(this.value);
    if (!meas.sim) setSim(true);
    updateMeasure();
  });
  $('mHeight').addEventListener('input', function () { setMeasureHeight(parseFloat(this.value)); });
  $('mHeightPresets').addEventListener('click', function (e) {
    const b = e.target.closest('button');
    if (b) setMeasureHeight(parseFloat(b.dataset.h));
  });

  // 구간 선 드래그
  let dragLine = null;
  function stageX(evt) {
    const r = el.stage.getBoundingClientRect();
    return clamp((evt.clientX - r.left) / r.width, 0.02, 0.98);
  }
  function pickLine(x) {
    const dA = Math.abs(x - state.gateA), dB = Math.abs(x - state.gateB);
    if (Math.min(dA, dB) > 0.09) return null;
    return dA <= dB ? 'A' : 'B';
  }
  el.overlay.addEventListener('pointerdown', function (e) {
    ensureAudio();
    if (state.mode !== 'gate') return;
    const x = stageX(e);
    const line = pickLine(x);
    if (!line) return;
    dragLine = line;
    try { el.overlay.setPointerCapture(e.pointerId); } catch (err) { /* 합성 이벤트 등 */ }
    e.preventDefault();
  });
  el.overlay.addEventListener('pointermove', function (e) {
    if (!dragLine) return;
    const x = stageX(e);
    if (dragLine === 'A') state.gateA = clamp(x, 0.02, state.gateB - 0.04);
    else state.gateB = clamp(x, state.gateA + 0.04, 0.98);
    gate.A = state.gateA; gate.B = state.gateB;
    el.gateAOut.textContent = Math.round(state.gateA * 100) + '%';
    el.gateBOut.textContent = Math.round(state.gateB * 100) + '%';
    gate.reset();
    state.gateState = 'idle';
  });
  el.overlay.addEventListener('pointerup', function () { dragLine = null; });
  el.overlay.addEventListener('pointercancel', function () { dragLine = null; });

  document.addEventListener('pointerdown', ensureAudio, { once: true });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stopLoop();
    else if (state.cameraReady) startLoop();
  });

  /* ------------------------------------------------------------------ 시작 */
  loadStore();
  renderRecords();
  el.peakVal.textContent = String(Math.round(state.peak));
  el.btnSound.textContent = state.sound ? '🔔' : '🔕';
  el.btnSound.classList.toggle('off', !state.sound);
  setDistance(state.distance);
  setAutoDist(state.autoDist, { silent: true });
  setFov(state.fov);
  setSens(state.sens);
  setGateMeters(state.gateMeters);
  setMeasureHeight(state.height, true);
  setSim(false);
  el.gateAOut.textContent = Math.round(state.gateA * 100) + '%';
  el.gateBOut.textContent = Math.round(state.gateB * 100) + '%';
  syncFooter();
  updateReadout();
  setAiStatus();

  // 테스트/디버그용 훅
  window.SpeedCam = {
    state: state, gate: gate, tracker: tracker, detector: detector,
    setMode: setMode, setDistance: setDistance, setFov: setFov, setSens: setSens,
    setGateMeters: setGateMeters, startDemo: startDemo, startCamera: startCamera,
    addRecord: addRecord, demo: demo,
    setGates: function (a, b) {
      state.gateA = a; state.gateB = b; gate.A = a; gate.B = b;
      gate.reset();
      state.gateState = 'idle';
      state.gateResult = null;
      el.gateAOut.textContent = Math.round(a * 100) + '%';
      el.gateBOut.textContent = Math.round(b * 100) + '%';
    },
    reading: function () {
      return { kmh: state.kmh, mps: state.mps, peak: state.peak, mode: state.mode, gateState: state.gateState };
    },
    measure: meas,
    orient: orient,
    openMeasure: openMeasure,
    closeMeasure: closeMeasure,
    applyMeasure: applyMeasure,
    applySingle: applySingle,
    capturePoint: capturePoint,
    resetMeasurePoints: resetMeasurePoints,
    zeroCalibrate: zeroCalibrate,
    setMeasureHeight: setMeasureHeight,
    setSim: setSim,
    measReading: measReading,
    // AI 자동 거리
    ai: AI,
    setAutoDist: setAutoDist,
    applyAutoDistance: applyAutoDistance,
    loadAi: loadAi,
    aiDetectFrame: aiDetectFrame,
    runAiDetect: runAiDetect,
    pickAiFocus: pickAiFocus,
    pushDetections: function (dets, when) {
      const src = currentSource() || { w: state.sourceW, h: state.sourceH };
      AI.tracks = AI.tracker.update(dets, when == null ? performance.now() : when, {
        frameWidthPx: src.w, frameHeightPx: src.h, fovDeg: state.fov
      });
      return AI.tracks;
    },
    setAiManual: function (on) { AI.manual = !!on; },
    setAiStatus: setAiStatus,
    aiReading: function () {
      const f = AI.focus;
      return {
        status: AI.status, runs: AI.runs, cdn: AI.cdn, error: AI.error,
        tracks: AI.tracks.map(function (tr) {
          return { id: tr.id, label: tr.label, meters: tr.meters, kmh: tr.kmh, distOk: tr.distOk, seen: tr.seen };
        }),
        focus: f ? { id: f.id, label: f.label, meters: f.meters, kmh: f.kmh, distOk: f.distOk } : null,
        autoDist: state.autoDist, speedSrc: state.speedSrc, distance: state.distance
      };
    }
  };

  // 자동으로 카메라를 켜 본다 (거부되면 데모 패널)
  startCamera(state.facing);

  // AI 모델은 화면이 뜬 뒤 백그라운드로 불러온다 (카메라 시작을 막지 않는다)
  if (!AI.disabled) setTimeout(function () { loadAi(); }, 2500);
})();
