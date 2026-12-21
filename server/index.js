// IoT-Based Smart Access Control System - backend
// The ESP32 connects to this server over Wi-Fi (WebSocket, path /device).
// The admin dashboard uses REST (/api/...) and Socket.IO for live updates.
const path = require('path');
const os = require('os');
const crypto = require('crypto');

// Load .env (Node >= 20.12) before anything reads process.env
try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* no .env file - use defaults */ }

const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { WebSocketServer } = require('ws');

const store = require('./db');
const auth = require('./auth');

auth.init();

const HTTP_PORT = parseInt(process.env.PORT, 10) || 3000;
const HOST = process.env.HOST || '0.0.0.0';       // must be reachable from the ESP32 on the Wi-Fi

// Shared secret that the ESP32 sends as its first message. No default: if it is
// not set (or still the example value) every device connection is refused.
const DEVICE_TOKEN = process.env.DEVICE_TOKEN || '';
const DEVICE_TOKEN_OK = DEVICE_TOKEN.length >= 16 && !/^change-me/i.test(DEVICE_TOKEN);
if (!DEVICE_TOKEN_OK) {
  console.warn('[auth] DEVICE_TOKEN is missing, too short (<16) or still the example value in .env - ' +
               'the ESP32 will be REFUSED. Create one with: npm run device-token');
}

const GATE_ACK_TIMEOUT_MS = 3000;   // wait for the ESP32 to confirm a manual command
const AUTH_TIMEOUT_MS     = 5000;   // device must authenticate within 5 s of connecting
const HEARTBEAT_MS        = 10000;  // WebSocket ping interval (dead link detected within ~20 s)
const DUPLICATE_MS        = 1000;   // identical scan inside this window re-uses the last decision

// ---------------------------------------------------------------- web server
const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

// ---------------------------------------------------------------- device state
let dev = null;                 // the authenticated ESP32 connection, or null
let gateState = 'UNKNOWN';      // OPEN | CLOSED, as REPORTED by the ESP32 (UNKNOWN while offline)
let pendingGate = null;         // manual command waiting for the ESP32's acknowledgement
let lastDecision = { uid: '', cmd: '', at: 0 };

function status() {
  return {
    connected: !!dev,
    ip: dev ? dev.ip : null,
    since: dev ? dev.since : null,
    gate: dev ? gateState : 'UNKNOWN',
  };
}

function send(cmd) {
  if (!dev || dev.ws.readyState !== 1) return false;
  dev.ws.send(cmd);
  return true;
}

function setGate(state) {
  gateState = state;
  io.emit('gate', { state });
  if (pendingGate && pendingGate.want === state) {
    clearTimeout(pendingGate.timer);
    const done = pendingGate.resolve;
    pendingGate = null;
    done(true);
  }
}

// Send a command and resolve true only when the ESP32 reports the expected gate state.
function sendAndAwaitGate(cmd, want) {
  return new Promise(resolve => {
    const timer = setTimeout(() => { pendingGate = null; resolve(false); }, GATE_ACK_TIMEOUT_MS);
    pendingGate = { want, resolve, timer };
    if (!send(cmd)) { clearTimeout(timer); pendingGate = null; resolve(false); }
  });
}

function onDeviceAuthed(conn) {
  if (dev && dev !== conn) dev.ws.close(4000, 'replaced by a new connection');
  conn.authed = true;
  conn.since = new Date().toISOString();
  dev = conn;
  gateState = 'UNKNOWN';
  conn.ws.send('AUTHOK');
  console.log(`[device] ESP32 connected from ${conn.ip}`);
  io.emit('device', status());
  io.emit('gate', { state: gateState });
  send('STATUS');               // ask the ESP32 for its real gate state
}

function onDeviceGone(conn) {
  if (dev !== conn) return;     // an older, replaced connection closing
  dev = null;
  gateState = 'UNKNOWN';
  if (pendingGate) { clearTimeout(pendingGate.timer); const done = pendingGate.resolve; pendingGate = null; done(false); }
  console.log('[device] ESP32 disconnected');
  io.emit('device', status());
  io.emit('gate', { state: gateState });
}

function tokenMatches(candidate) {
  if (!DEVICE_TOKEN_OK) return false;
  const h = v => crypto.createHash('sha256').update(String(v)).digest();
  return crypto.timingSafeEqual(h(candidate), h(DEVICE_TOKEN));
}

// ---------------------------------------------------------------- ESP32 WebSocket
const wss = new WebSocketServer({ server, path: '/device', maxPayload: 1024 });

wss.on('connection', (ws, req) => {
  const conn = { ws, ip: (req.socket.remoteAddress || '').replace(/^::ffff:/, ''), authed: false, since: null };
  ws.isAlive = true;
  const authTimer = setTimeout(() => { if (!conn.authed) ws.close(4001, 'authentication timeout'); }, AUTH_TIMEOUT_MS);

  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (data, isBinary) => {
    ws.isAlive = true;
    if (isBinary) return;
    const line = data.toString().trim();
    if (!line) return;

    if (!conn.authed) {
      if (line.startsWith('AUTH:') && tokenMatches(line.slice(5))) {
        clearTimeout(authTimer);
        onDeviceAuthed(conn);
      } else {
        console.warn(`[device] Rejected connection from ${conn.ip}: bad or missing device token`);
        ws.close(4003, 'unauthorized');
      }
      return;
    }
    handleLine(line);
  });
  ws.on('close', () => { clearTimeout(authTimer); onDeviceGone(conn); });
  ws.on('error', err => console.warn('[device] socket error:', err.message));
});

// Heartbeat: drop connections that stop answering pings (Wi-Fi lost, ESP32 reset, power off).
setInterval(() => {
  wss.clients.forEach(ws => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, HEARTBEAT_MS);

// ---------------------------------------------------------------- device protocol
// ESP32 -> server: AUTH:<token> | READY | SCAN:<UID> | TIMEOUT:<UID> | GATE:OPEN | GATE:CLOSED | PONG | INFO:<text>
// server -> ESP32: AUTHOK | ALLOW | DENY | OPEN | CLOSE | PING | STATUS
function handleLine(line) {
  const i = line.indexOf(':');
  const cmd = i === -1 ? line : line.slice(0, i);
  const arg = i === -1 ? '' : line.slice(i + 1).trim();

  switch (cmd) {
    case 'READY':   break;
    case 'SCAN':    handleScan(arg); break;
    case 'TIMEOUT': handleTimeout(arg); break;
    case 'GATE':    if (arg === 'OPEN' || arg === 'CLOSED') setGate(arg); break;
    case 'PONG':    break;
    case 'INFO':    console.log(`[esp32] ${arg.slice(0, 200)}`); break;
    default:        console.warn(`[device] Ignored malformed message: ${JSON.stringify(line.slice(0, 80))}`);
  }
}

// Access validation
function handleScan(rawUid) {
  const uid = store.normalizeUid(rawUid);
  if (!store.UID_RE.test(uid)) {
    console.warn(`[scan] Malformed UID ${JSON.stringify(rawUid.slice(0, 40))} - denied`);
    send('DENY');
    return;
  }

  // The same card reported again within a second: answer the same way, do not log twice.
  const now = Date.now();
  if (lastDecision.uid === uid && now - lastDecision.at < DUPLICATE_MS) {
    send(lastDecision.cmd);
    return;
  }

  let status = 'DENIED';
  let reason = 'Unregistered card';
  let holder = null;
  try {
    const card = store.findCard(uid);
    if (card) {
      holder = card.holder_name;
      if (card.is_authorized) { status = 'GRANTED'; reason = 'Authorized'; }
      else reason = 'Access revoked';
    }
    store.addLog(uid, status, reason);
  } catch (e) {
    console.error('[db] error during scan:', e.message);
    status = 'DENIED';
    reason = 'Database error';
  }

  const cmd = status === 'GRANTED' ? 'ALLOW' : 'DENY';
  lastDecision = { uid, cmd, at: now };
  send(cmd);
  console.log(`[scan] ${uid} ${holder ? `(${holder}) ` : ''}-> ${status} (${reason})`);
  io.emit('scan', { uid, holder, status, reason, time: new Date().toISOString() });
}

// The ESP32 gave up waiting for our answer.
function handleTimeout(rawUid) {
  const uid = store.normalizeUid(rawUid) || 'UNKNOWN';
  try { store.addLog(uid, 'DENIED', 'Timeout'); } catch (e) { /* ignore */ }
  const card = store.UID_RE.test(uid) ? store.findCard(uid) : null;
  io.emit('scan', { uid, holder: card ? card.holder_name : null, status: 'DENIED', reason: 'Timeout', time: new Date().toISOString() });
}

// ---------------------------------------------------------------- REST API
app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  const r = auth.login(username, password, req.ip);
  if (r.error) return res.status(r.status).json({ error: r.error });
  res.json({ token: r.token });
});

app.use('/api', auth.requireAuth);   // everything below needs a login

app.post('/api/logout', (req, res) => { auth.logout(req.token); res.json({ ok: true }); });

app.get('/api/status', (req, res) => res.json(status()));

app.get('/api/cards', (req, res) => res.json(store.listCards(req.query.q)));

app.post('/api/cards', (req, res) => {
  const uid = store.normalizeUid(req.body?.uid);
  const name = String(req.body?.holder_name || '').trim();
  const authorized = req.body?.is_authorized !== false;
  if (!store.UID_RE.test(uid)) return res.status(400).json({ error: 'UID must be 8-20 hex characters, e.g. A3B2910F' });
  if (!name || name.length > 100) return res.status(400).json({ error: 'Holder name is required (max 100 characters)' });
  try {
    const card = store.addCard(uid, name, authorized);
    io.emit('cards_changed');
    res.status(201).json(card);
  } catch (e) {
    if (String(e.code).startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({ error: `Card ${uid} is already registered` });
    throw e;
  }
});

app.patch('/api/cards/:id', (req, res) => {
  const fields = {};
  if (req.body?.holder_name !== undefined) {
    fields.holder_name = String(req.body.holder_name).trim();
    if (!fields.holder_name || fields.holder_name.length > 100) return res.status(400).json({ error: 'Invalid holder name' });
  }
  if (req.body?.is_authorized !== undefined) fields.is_authorized = !!req.body.is_authorized;
  const card = store.updateCard(Number(req.params.id), fields);
  if (!card) return res.status(404).json({ error: 'Card not found' });
  io.emit('cards_changed');
  res.json(card);
});

app.delete('/api/cards/:id', (req, res) => {
  if (!store.deleteCard(Number(req.params.id))) return res.status(404).json({ error: 'Card not found' });
  io.emit('cards_changed');
  res.json({ ok: true });
});

app.get('/api/logs', (req, res) => res.json(store.listLogs(req.query)));

// Manual gate control. Succeeds only when the ESP32 confirms the new gate state.
function manualGate(cmd, want, reason) {
  return async (req, res) => {
    if (!dev) return res.status(503).json({ error: 'ESP32 is not connected' });
    if (pendingGate) return res.status(409).json({ error: 'Another gate command is still in progress' });
    const acked = await sendAndAwaitGate(cmd, want);
    if (!acked) return res.status(504).json({ error: 'ESP32 did not confirm the command' });
    store.addLog('MANUAL', 'GRANTED', reason);
    io.emit('scan', { uid: 'MANUAL', holder: 'Administrator', status: 'GRANTED', reason, time: new Date().toISOString() });
    res.json({ ok: true, gate: gateState });
  };
}
app.post('/api/gate/open', manualGate('OPEN', 'OPEN', 'Manual open'));
app.post('/api/gate/close', manualGate('CLOSE', 'CLOSED', 'Manual close'));

app.use((err, req, res, next) => {
  console.error('[http] error:', err.message);
  res.status(500).json({ error: 'Server error' });
});

// ---------------------------------------------------------------- Socket.IO (dashboard)
io.use((socket, next) => {
  if (auth.isValidToken(socket.handshake.auth?.token)) return next();
  next(new Error('unauthorized'));
});
io.on('connection', socket => {
  socket.emit('device', status());
  socket.emit('gate', { state: status().gate });
});

// ---------------------------------------------------------------- start
server.listen(HTTP_PORT, HOST, () => {
  const lan = Object.values(os.networkInterfaces()).flat()
    .filter(n => n && n.family === 'IPv4' && !n.internal).map(n => n.address);
  console.log(`[http] Dashboard:  http://localhost:${HTTP_PORT}`);
  if (lan.length) console.log(`[http] ESP32 should connect to: ${lan.join(' or ')} port ${HTTP_PORT} (path /device)`);
});
