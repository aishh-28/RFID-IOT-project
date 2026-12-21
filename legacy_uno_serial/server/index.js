// IoT-Based Smart Access Control System - backend
// Owns the serial port (Arduino), the SQLite database and the web dashboard.
const path = require('path');

// Load .env (Node >= 20.12) before anything reads process.env
try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* no .env file - use defaults */ }

const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { SerialPort } = require('serialport');
const { ReadlineParser } = require('@serialport/parser-readline');

const store = require('./db');
const auth = require('./auth');

auth.init();

const HTTP_PORT = parseInt(process.env.PORT, 10) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const BAUD = parseInt(process.env.BAUD_RATE, 10) || 9600;

// USB vendor IDs of genuine Arduinos and common clone USB-serial chips
const KNOWN_VIDS = ['2341', '2a03', '1a86', '0403', '10c4'];

// ---------------------------------------------------------------- web server
const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

// ---------------------------------------------------------------- device state
let port = null;          // open SerialPort, or null
let portPath = null;
let ready = false;        // port open AND firmware said READY
let gateState = 'CLOSED';
let lastLineAt = 0;
let readyTimer = null;
let reconnectTimer = null;
let lastStatusMsg = '';

function status() {
  return { connected: ready, port: ready ? portPath : null, gate: gateState };
}

function logOnce(msg) {               // avoid printing the same message every 3 s
  if (msg !== lastStatusMsg) { console.log(msg); lastStatusMsg = msg; }
}

function send(cmd) {
  if (!port || !ready) return false;
  port.write(cmd + '\n');
  return true;
}

function setGate(state) {
  gateState = state;
  io.emit('gate', { state });
}

function markReady() {
  clearTimeout(readyTimer);
  if (ready || !port) return;
  ready = true;
  logOnce(`[serial] Arduino ready on ${portPath}`);
  io.emit('device', status());
  send('STATUS');                     // ask for current gate state
}

function scheduleReconnect() {
  if (!reconnectTimer) reconnectTimer = setTimeout(connectSerial, 3000);
}

function onDisconnect() {
  clearTimeout(readyTimer);
  const wasReady = ready;
  port = null;
  ready = false;
  if (wasReady) logOnce('[serial] Arduino disconnected - retrying every 3 s');
  io.emit('device', status());
  scheduleReconnect();
}

async function findPortPath() {
  const configured = process.env.SERIAL_PATH;
  if (configured && configured.toLowerCase() !== 'auto') return configured;
  const ports = await SerialPort.list();
  const p = ports.find(x => x.vendorId && KNOWN_VIDS.includes(x.vendorId.toLowerCase()));
  return p ? p.path : null;
}

async function connectSerial() {
  reconnectTimer = null;
  let p = null;
  try { p = await findPortPath(); } catch (e) { /* listing failed, retry later */ }
  if (!p) {
    logOnce('[serial] No Arduino found (plug it in, or set SERIAL_PATH in .env). Retrying...');
    return scheduleReconnect();
  }

  const sp = new SerialPort({ path: p, baudRate: BAUD, autoOpen: false });
  sp.open(err => {
    if (err) {
      logOnce(`[serial] Cannot open ${p}: ${err.message}  (close the Arduino IDE Serial Monitor if it is open)`);
      return scheduleReconnect();
    }
    port = sp;
    portPath = p;
    lastLineAt = Date.now();
    logOnce(`[serial] Opened ${p} at ${BAUD} baud, waiting for READY...`);
    // Opening the port resets the Uno; it prints READY ~2 s later.
    readyTimer = setTimeout(markReady, 4000);   // fallback if READY was missed

    const parser = sp.pipe(new ReadlineParser({ delimiter: '\n' }));
    parser.on('data', handleLine);
    sp.on('close', onDisconnect);
  });
  sp.on('error', err => console.error('[serial] error:', err.message));
}

// Heartbeat: PING every 5 s; if the Arduino has been silent for 15 s, reopen.
setInterval(() => {
  if (!port || !ready) return;
  if (Date.now() - lastLineAt > 15000) {
    console.warn('[serial] No reply to PING for 15 s - reconnecting');
    port.close(() => {});
    return;
  }
  send('PING');
}, 5000);

// ---------------------------------------------------------------- serial protocol
function handleLine(raw) {
  lastLineAt = Date.now();
  const line = String(raw).trim();
  if (!line) return;

  const i = line.indexOf(':');
  const cmd = i === -1 ? line : line.slice(0, i);
  const arg = i === -1 ? '' : line.slice(i + 1).trim();

  switch (cmd) {
    case 'READY':   markReady(); break;
    case 'SCAN':    if (!ready) markReady(); handleScan(arg); break;
    case 'TIMEOUT': handleTimeout(arg); break;
    case 'GATE':    if (arg === 'OPEN' || arg === 'CLOSED') setGate(arg); break;
    case 'PONG':    break;
    case 'INFO':    console.log(`[arduino] ${arg}`); break;
    default:        console.warn(`[serial] Ignored malformed line: ${JSON.stringify(line)}`);
  }
}

// Access validation (Module 6)
function handleScan(rawUid) {
  const uid = store.normalizeUid(rawUid);
  if (!store.UID_RE.test(uid)) {
    console.warn(`[scan] Malformed UID ${JSON.stringify(rawUid)} - denied`);
    send('DENY');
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

  send(status === 'GRANTED' ? 'ALLOW' : 'DENY');
  console.log(`[scan] ${uid} ${holder ? `(${holder}) ` : ''}-> ${status} (${reason})`);
  io.emit('scan', { uid, holder, status, reason, time: new Date().toISOString() });
}

// The Arduino gave up waiting for our answer (e.g. the server was busy).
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

function manualGate(cmd, reason) {
  return (req, res) => {
    if (!send(cmd)) return res.status(503).json({ error: 'Arduino not connected' });
    store.addLog('MANUAL', 'GRANTED', reason);
    io.emit('scan', { uid: 'MANUAL', holder: 'Administrator', status: 'GRANTED', reason, time: new Date().toISOString() });
    res.json({ ok: true });
  };
}
app.post('/api/gate/open', manualGate('OPEN', 'Manual open'));
app.post('/api/gate/close', manualGate('CLOSE', 'Manual close'));

app.use((err, req, res, next) => {
  console.error('[http] error:', err.message);
  res.status(500).json({ error: 'Server error' });
});

// ---------------------------------------------------------------- Socket.IO
io.use((socket, next) => {
  if (auth.isValidToken(socket.handshake.auth?.token)) return next();
  next(new Error('unauthorized'));
});
io.on('connection', socket => {
  socket.emit('device', status());
  socket.emit('gate', { state: gateState });
});

// ---------------------------------------------------------------- start
server.listen(HTTP_PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' ? 'localhost' : HOST;
  console.log(`[http] Dashboard: http://${shown}:${HTTP_PORT}`);
  connectSerial();
});
