// End-to-end test of the backend using a simulated ESP32 (no hardware needed).
// Run:  npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { FakeDevice } = require('../fake-esp32');

const PORT = 3900 + Math.floor(Math.random() * 90);
const TOKEN = 'test-device-token-0123456789abcdef';
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/device`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

let server, tmp, bearer;

async function api(method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function waitFor(fn, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(50); }
  return false;
}

test.before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-test-'));
  server = spawn(process.execPath, [path.join(__dirname, '..', 'index.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DEVICE_TOKEN: TOKEN,
           ADMIN_USER: 'admin', ADMIN_PASSWORD: 'test-pass', ADMIN_PASSWORD_HASH: '', DB_PATH: path.join(tmp, 'test.db') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', d => { if (String(d).includes('[http] Dashboard')) resolve(); });
    server.on('exit', c => reject(new Error('server exited early: ' + c)));
    setTimeout(() => reject(new Error('server start timeout')), 8000);
  });
  const r = await api('POST', '/api/login', { username: 'admin', password: 'test-pass' });
  bearer = r.body.token;
});

test.after(() => { server.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('admin endpoints need a login', async () => {
  const saved = bearer; bearer = null;
  assert.equal((await api('GET', '/api/cards')).status, 401);
  bearer = saved;
});

test('device with a wrong token is refused', async () => {
  const bad = new FakeDevice({ url: WS_URL, token: 'wrong-token-wrong-token' });
  await bad.connect();
  assert.equal(bad.authed, false);
  assert.equal(bad.closeCode, 4003);
  assert.equal((await api('GET', '/api/status')).body.connected, false);
});

test('full access flow with a simulated ESP32', async () => {
  const d = await new FakeDevice({ url: WS_URL, token: TOKEN, openMs: 1200 }).connect();
  assert.equal(d.authed, true);
  assert.ok(await waitFor(async () => (await api('GET', '/api/status')).body.gate === 'CLOSED'), 'gate state reported by device');
  assert.equal((await api('GET', '/api/status')).body.connected, true);

  // unregistered card -> DENY and logged
  d.scan('a3 b2 91 0f');                       // spaced / lower case is normalised
  assert.ok(await waitFor(() => d.decisions.length === 1));
  assert.equal(d.decisions[0], 'DENY');
  let logs = (await api('GET', '/api/logs')).body;
  assert.equal(logs.rows[0].uid, 'A3B2910F');
  assert.equal(logs.rows[0].reason, 'Unregistered card');

  // register it, scan again -> ALLOW, gate opens (reported by device), closes by itself
  const created = await api('POST', '/api/cards', { uid: 'a3-b2-91-0f', holder_name: 'Test User' });
  assert.equal(created.status, 201);
  assert.equal((await api('POST', '/api/cards', { uid: 'A3B2910F', holder_name: 'Dup' })).status, 409);
  await sleep(1100);                           // outside the 1 s duplicate window
  d.scan('A3B2910F');
  assert.ok(await waitFor(() => d.decisions.length === 2));
  assert.equal(d.decisions[1], 'ALLOW');
  assert.ok(await waitFor(async () => (await api('GET', '/api/status')).body.gate === 'OPEN'));
  assert.ok(await waitFor(async () => (await api('GET', '/api/status')).body.gate === 'CLOSED', 3000));

  // the same card repeated inside one second: same answer, only ONE log row
  const before = (await api('GET', '/api/logs')).body.total;
  d.scan('A3B2910F'); await sleep(100); d.scan('A3B2910F');
  assert.ok(await waitFor(() => d.decisions.length === 4));
  assert.equal((await api('GET', '/api/logs')).body.total, before + 1);

  // revoke -> DENY with reason
  await api('PATCH', `/api/cards/${created.body.id}`, { is_authorized: false });
  await sleep(1100);
  d.scan('A3B2910F');
  assert.ok(await waitFor(() => d.decisions.length === 5));
  assert.equal(d.decisions[4], 'DENY');
  logs = (await api('GET', '/api/logs')).body;
  assert.equal(logs.rows[0].reason, 'Access revoked');
  assert.equal(logs.rows[0].holder_name, 'Test User');

  // malformed UID -> DENY, not logged
  const total = (await api('GET', '/api/logs')).body.total;
  d.scan('ZZ');
  assert.ok(await waitFor(() => d.decisions.length === 6));
  assert.equal(d.decisions[5], 'DENY');
  assert.equal((await api('GET', '/api/logs')).body.total, total);

  // manual open / close are confirmed by the device
  const open = await api('POST', '/api/gate/open');
  assert.equal(open.status, 200);
  assert.equal(open.body.gate, 'OPEN');
  const close = await api('POST', '/api/gate/close');
  assert.equal(close.status, 200);
  assert.equal(close.body.gate, 'CLOSED');

  // delete card
  assert.equal((await api('DELETE', `/api/cards/${created.body.id}`)).status, 200);

  // device disconnects -> offline, gate unknown, manual control refused
  d.disconnect();
  assert.ok(await waitFor(async () => (await api('GET', '/api/status')).body.connected === false));
  assert.equal((await api('GET', '/api/status')).body.gate, 'UNKNOWN');
  assert.equal((await api('POST', '/api/gate/open')).status, 503);

  // reconnect works
  const d2 = await new FakeDevice({ url: WS_URL, token: TOKEN }).connect();
  assert.ok(await waitFor(async () => (await api('GET', '/api/status')).body.connected === true));
  d2.disconnect();
});

test('manual command is not reported as success if the device never confirms', async () => {
  const d = await new FakeDevice({ url: WS_URL, token: TOKEN }).connect();
  d.onMessage = () => {};                      // a "stuck" ESP32 that ignores commands
  assert.ok(await waitFor(async () => (await api('GET', '/api/status')).body.connected === true));
  const r = await api('POST', '/api/gate/open');
  assert.equal(r.status, 504);
  d.disconnect();
});
