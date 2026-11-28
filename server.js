'use strict';

/* =============================================================================
   SPEED CAM · 가벼운 Node.js + Express 정적 서버
   - public/ 의 정적 파일(HTML·CSS·JS)만 서비스한다. 영상·카메라 처리는 전부 브라우저에서.
   - GET /healthz → 200 { ok:true, ... }  (Railway 헬스 체크용)
   ============================================================================= */

const path = require('path');
const express = require('express');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');
const STARTED_AT = Date.now();
const VERSION = require('./package.json').version;

app.disable('x-powered-by');
app.set('trust proxy', 1);

app.get('/healthz', (req, res) => {
  res.json({
    ok: true,
    name: 'speed-cam-online',
    version: VERSION,
    uptime: Math.round((Date.now() - STARTED_AT) / 1000),
    now: new Date().toISOString()
  });
});

app.use(express.static(PUBLIC_DIR, {
  etag: true,
  lastModified: true,
  maxAge: '1h',
  setHeaders(res, filePath) {
    // HTML 은 항상 최신 (배포 직후 새 화면이 바로 보이도록)
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
  }
}));

app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ ok: false, error: 'not_found' });
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.use((err, req, res, next) => {
  console.error('[error]', err && err.message);
  res.status(500).json({ ok: false, error: 'internal_error' });
});

const server = app.listen(PORT, () => {
  console.log('[speed-cam] listening on http://0.0.0.0:' + PORT);
});

function shutdown(sig) {
  console.log('[speed-cam] ' + sig + ' → shutting down');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

module.exports = app;
