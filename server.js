const express = require('express');
const https = require('https');
const http = require('http');
const path = require('path');
const fs = require('fs');

// Core service modules
const { registerStreamRoutes } = require('./src/routes/stream');
const { createChatServer } = require('./src/chat/chat-server');
const { createFun } = require('./src/fun/fun-server');
const { createAdminAuth } = require('./src/admin-auth');

// Optional modular microservices (can be gitignored / toggled independently)
let registerAdminRoutes = null;
try {
  ({ registerAdminRoutes } = require('./modules/admin'));
} catch (e) {
  console.log('[Server] Admin module not loaded or disabled');
}

let createCurationEngine = null;
try {
  ({ createCurationEngine } = require('./modules/curate'));
} catch (e) {
  console.log('[Server] Curation module not loaded or disabled');
}

const app = express();
const PORT = process.env.PORT || 8080;
const AZURACAST_HOST = process.env.AZURACAST_HOST || '192.168.0.53';
const STATION_SHORTCODE = process.env.STATION_SHORTCODE || 'iadt_radio';
const AZURACAST_API_KEY = process.env.AZURACAST_API_KEY || '';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DJ_PASSKEY = process.env.DJ_KEY;
if (!DJ_PASSKEY) {
  console.error('DJ_KEY is not set. Refusing to start (no default admin key).');
  process.exit(1);
}

// The one place an admin/DJ key is checked. 10 wrong tries from an IP lock it
// out for 10 minutes, so the key can't be brute-forced.
const authFails = new Map(); // ip -> { n, since }
const clientIp = (req) => req.headers['cf-connecting-ip'] || req.socket.remoteAddress;
function isAdminKey(key, ip) {
  const f = authFails.get(ip);
  const fresh = f && Date.now() - f.since < 10 * 60 * 1000;
  if (fresh && f.n >= 10) return false;
  const a = Buffer.from(String(key || '')), b = Buffer.from(DJ_PASSKEY);
  const ok = a.length === b.length && require('crypto').timingSafeEqual(a, b);
  if (ok) authFails.delete(ip);
  else {
    if (authFails.size > 5000) authFails.clear();
    authFails.set(ip, fresh ? { n: f.n + 1, since: f.since } : { n: 1, since: Date.now() });
  }
  return ok;
}

// Allow self-signed certs for internal LAN AzuraCast connection
const httpsAgent = new https.Agent({
  rejectUnauthorized: false
});

// Serve static frontend assets with no-cache headers for instant updates
app.use(express.static(path.join(__dirname, 'public'), {
  etag: false,
  maxAge: 0,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html') || filePath.endsWith('.js') || filePath.endsWith('.css')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
  }
}));

// Show videos for the opening night, from data/media (Range requests work, so players can seek)
app.use('/media', express.static(path.join(DATA_DIR, 'media'), { maxAge: '1h', fallthrough: false }));

// CORS headers
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// Body parser for JSON requests
app.use(express.json());

// Admin logins: log in once with the DJ_KEY, the device is remembered for 90 days
const adminAuth = createAdminAuth({ DJ_KEY: DJ_PASSKEY });

// Ensure persistent data directory exists
if (!fs.existsSync(DATA_DIR)) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch (e) {}
}

function getReportsFilePath() {
  const fileInDataDir = path.join(DATA_DIR, 'reports.log');
  const fileInRoot = path.join(__dirname, 'reports.log');
  if (fs.existsSync(fileInDataDir)) return fileInDataDir;
  if (fs.existsSync(fileInRoot) && DATA_DIR === path.join(__dirname, 'data')) return fileInRoot;
  return fileInDataDir;
}

// ─── HTTP SERVER & WEBSOCKET INITIALIZATION ───────────────────────
const server = http.createServer(app);

// Initialize WebSocket Chat Server
const chatService = createChatServer({
  server,
  httpsAgent,
  AZURACAST_HOST,
  STATION_SHORTCODE,
  AZURACAST_API_KEY,
  isAdminKey,
  adminWho: req => adminAuth.loggedIn(req.headers.cookie)
});

// Initialize Audio Streaming & Metadata Caching Proxy Routes
registerStreamRoutes(app, {
  AZURACAST_HOST,
  STATION_SHORTCODE,
  httpsAgent,
  DATA_DIR,
  wss: chatService.wss
});

// FUN window: hearts, notes, doodle wall, crates, archive, films, suggestions
const fun = createFun({ app, httpsAgent, AZURACAST_HOST, STATION_SHORTCODE, AZURACAST_API_KEY, DATA_DIR, chat: chatService });
chatService.setExtraHandler(fun.handle);

// Bug report endpoint (public listener feedback)
// Public, so capped: 5 reports per IP per hour, short fields, and the log file
// stops growing at 5MB (it lives on the home server's shared disk).
const reportTimes = new Map(); // ip -> [timestamps]
// Video sync telemetry (?debug only): browsers post timing events, appended to data/vlog.jsonl (5MB cap)
app.post('/api/vlog', (req, res) => {
  const file = path.join(DATA_DIR, 'vlog.jsonl');
  try {
    const events = Array.isArray(req.body) ? req.body.slice(0, 300) : [];
    if (events.length && !(fs.existsSync(file) && fs.statSync(file).size > 5e6)) {
      const rx = Date.now();
      fs.appendFileSync(file, events.map(e => JSON.stringify(Object.assign({}, e, { rx }))).join('\n') + '\n');
    }
  } catch (e) {}
  res.status(204).end();
});

app.post('/api/report', (req, res) => {
  const ip = clientIp(req);
  const recent = (reportTimes.get(ip) || []).filter(t => Date.now() - t < 3600 * 1000);
  if (recent.length >= 5) return res.status(429).json({ status: 'error', message: 'Too many reports, try again later.' });
  if (reportTimes.size > 5000) reportTimes.clear();
  reportTimes.set(ip, [...recent, Date.now()]);
  const { category, description, userAgent } = req.body || {};
  const report = {
    category: String(category || 'General').slice(0, 40),
    description: String(description || '').slice(0, 2000),
    userAgent: String(userAgent || req.headers['user-agent'] || '').slice(0, 300),
    timestamp: new Date().toISOString(),
    ip
  };
  const reportsFile = getReportsFilePath();
  let size = 0;
  try { size = fs.statSync(reportsFile).size; } catch (e) {}
  if (size < 5 * 1024 * 1024) {
    fs.promises.appendFile(reportsFile, JSON.stringify(report) + '\n')
      .catch(err => console.error('Failed to log report:', err.message));
  }
  console.log('[BUG REPORT]', report.category);
  res.json({ status: 'ok', message: 'Report submitted successfully. Thank you!' });
});

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'ok', station: STATION_SHORTCODE, timestamp: new Date().toISOString() });
});

// Admin Authentication Middleware
// Key comes from the x-admin-key header, or the HttpOnly cookie set at login
// (so <audio>/<img> requests never need the key in a URL).
function checkAdminAuth(req, res, next) {
  if (adminAuth.loggedIn(req.headers.cookie)) return next();
  const cookie = /(?:^|;\s*)dlxr_admin=([^;]+)/.exec(req.headers.cookie || '');
  const key = req.headers['x-admin-key'] || (cookie && decodeURIComponent(cookie[1])) || req.body?.key;
  if (isAdminKey(key, clientIp(req))) {
    return next();
  }
  return res.status(401).json({ error: 'Unauthorized: invalid admin key' });
}

adminAuth.routes(app);

// Skip the song on air: the same as AzuraCast's "Skip song" button
app.post('/api/admin/skip', checkAdminAuth, (req, res) => {
  const up = https.request(`https://${AZURACAST_HOST}/api/station/${STATION_SHORTCODE}/backend/skip`, {
    method: 'POST', agent: httpsAgent, headers: { 'X-API-Key': AZURACAST_API_KEY }, timeout: 8000,
  }, (r) => {
    let body = '';
    r.on('data', c => { body += c; });
    r.on('end', () => {
      let data = {};
      try { data = JSON.parse(body); } catch (e) { /* not json */ }
      if (r.statusCode === 200 && data.success !== false) return res.json({ success: true });
      res.status(502).json({ error: data.message || `AzuraCast said ${r.statusCode}` });
    });
  });
  up.on('timeout', () => up.destroy(new Error('AzuraCast took too long')));
  up.on('error', e => { if (!res.headersSent) res.status(502).json({ error: e.message }); });
  up.end();
});

// Register Admin Microservice (if present)
if (typeof registerAdminRoutes === 'function') {
  registerAdminRoutes(app, {
    checkAdminAuth,
    adminAuth,
    isAdminKey,
    clientIp,
    STATION_SHORTCODE,
    DATA_DIR,
    wss: chatService.wss,
    chatHistory: chatService.chatHistory,
    mutedSessions: chatService.mutedSessions,
    getOnlineRoster: chatService.getOnlineRoster,
    broadcast: chatService.broadcast,
    fun
  });
}

// Register Curation & Auto-Intake Microservice (if present)
if (typeof createCurationEngine === 'function') {
  createCurationEngine({
    app,
    httpsAgent,
    checkAdminAuth,
    AZURACAST_HOST,
    STATION_SHORTCODE,
    AZURACAST_API_KEY,
    DATA_DIR
  });
}

// Anything else is a real 404 (JSON for the API, a page for people)
app.use((req, res) => {
  res.status(404);
  if (req.path.startsWith('/api/')) return res.json({ error: 'Not found' });
  res.sendFile(path.join(__dirname, 'public', '404.html'));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Radio Visualizer Frontend server running on http://0.0.0.0:${PORT}`);
});
