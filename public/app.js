// Dashboard front end: REST calls with fetch + live events with Socket.IO
const $ = sel => document.querySelector(sel);
let token = sessionStorage.getItem('token');
let socket = null;
let logPage = 1;
let logTotal = 0;
let deviceWasUp = null;
let registering = false;      // waiting for a card to fill the UID field
const LOG_LIMIT = 20;

// ---------- helpers ----------
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
// SQLite stores UTC as "YYYY-MM-DD HH:MM:SS"; show it in local time
function fmtTime(t) {
  const d = new Date(t.includes('T') ? t : t.replace(' ', 'T') + 'Z');
  return isNaN(d) ? t : d.toLocaleString();
}
async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && url !== '/api/login') { logout(); throw new Error('Session expired'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ---------- login / logout ----------
$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  $('#login-error').textContent = '';
  try {
    const r = await api('POST', '/api/login', { username: f.get('username'), password: f.get('password') });
    token = r.token;
    sessionStorage.setItem('token', token);
    start();
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
});

function logout() {
  if (token) fetch('/api/logout', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
  token = null;
  sessionStorage.removeItem('token');
  if (socket) { socket.disconnect(); socket = null; }
  $('#app-view').hidden = true;
  $('#login-view').hidden = false;
}
$('#logout-btn').addEventListener('click', logout);

// ---------- status ----------
function showDevice(d) {
  const pill = $('#device-pill');
  pill.className = 'pill ' + (d.connected ? 'on' : 'off');
  $('#device-text').textContent = d.connected ? `ESP32: connected${d.ip ? ` (${d.ip})` : ''}` : 'ESP32: disconnected';
  $('#open-btn').disabled = $('#close-btn').disabled = !d.connected;
  if (!d.connected) showGate('UNKNOWN');
  if (deviceWasUp !== null && deviceWasUp !== !!d.connected) toast(d.connected ? 'ESP32 connected' : 'ESP32 disconnected', d.connected ? 'ok' : 'bad');
  deviceWasUp = !!d.connected;
}
function showGate(state) {
  const pill = $('#gate-pill');
  pill.className = 'pill ' + (state === 'OPEN' ? 'open' : state === 'CLOSED' ? 'on' : 'off');
  $('#gate-text').textContent = `Gate: ${state === 'OPEN' ? 'open' : state === 'CLOSED' ? 'closed' : 'unknown'}`;
}

// ---------- toast notifications ----------
function toast(text, kind = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = text;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 4000);
}

// ---------- manual gate ----------
async function gate(action) {
  $('#gate-msg').textContent = '';
  try {
    const r = await api('POST', `/api/gate/${action}`);
    toast(`Gate ${r.gate === 'OPEN' ? 'opened' : 'closed'} (confirmed by ESP32)`, 'info');
  } catch (err) { $('#gate-msg').textContent = err.message; }
}
$('#open-btn').addEventListener('click', () => gate('open'));
$('#close-btn').addEventListener('click', () => gate('close'));

// ---------- live feed ----------
function addFeedRow(s) {
  const tb = $('#feed');
  tb.querySelector('.empty')?.remove();
  const tr = document.createElement('tr');
  tr.className = 'flash';
  const canRegister = s.reason === 'Unregistered card';
  tr.innerHTML = `
    <td>${esc(fmtTime(s.time))}</td>
    <td class="mono">${esc(s.uid)}</td>
    <td>${esc(s.holder || '—')}</td>
    <td><span class="badge ${esc(s.status)}">${esc(s.status)}</span></td>
    <td>${esc(s.reason)}</td>
    <td>${canRegister ? `<button class="btn small" data-reg="${esc(s.uid)}">Register</button>` : ''}</td>`;
  tb.prepend(tr);
  while (tb.children.length > 10) tb.lastElementChild.remove();
}
// Registration mode: the next unregistered card that is tapped fills the UID field.
function setRegistering(on) {
  registering = on;
  $('#reg-banner').hidden = !on;
  $('#scan-reg-btn').textContent = on ? 'Cancel' : 'Scan card to fill UID';
}
$('#scan-reg-btn').addEventListener('click', () => setRegistering(!registering));

function onScan(s) {
  addFeedRow(s);
  if (logPage === 1) loadLogs();
  if (s.uid === 'MANUAL') return;
  if (s.status === 'GRANTED') toast(`Access granted: ${s.holder || s.uid}`, 'ok');
  else toast(`Access denied: ${s.holder ? s.holder + ' - ' : ''}${s.reason} (${s.uid})`, 'bad');
  if (registering && s.reason === 'Unregistered card') {
    const form = $('#add-form');
    form.uid.value = s.uid;
    form.holder_name.focus();
    setRegistering(false);
    toast(`Card ${s.uid} read - enter a name and press Add`, 'info');
  }
}

$('#feed').addEventListener('click', e => {
  const uid = e.target.dataset.reg;
  if (!uid) return;
  const form = $('#add-form');
  form.uid.value = uid;
  form.holder_name.focus();
  form.scrollIntoView({ behavior: 'smooth', block: 'center' });
});

// ---------- cards ----------
async function loadCards() {
  const q = $('#card-search').value.trim();
  const cards = await api('GET', '/api/cards?q=' + encodeURIComponent(q));
  const tb = $('#cards');
  if (!cards.length) { tb.innerHTML = `<tr class="empty"><td colspan="5">No cards${q ? ' match' : ' registered yet'}</td></tr>`; return; }
  tb.innerHTML = cards.map(c => `
    <tr>
      <td class="mono">${esc(c.uid)}</td>
      <td>${esc(c.holder_name)}</td>
      <td><span class="badge ${c.is_authorized ? 'yes' : 'no'}">${c.is_authorized ? 'Authorised' : 'Revoked'}</span></td>
      <td>${esc(fmtTime(c.created_at))}</td>
      <td class="actions">
        <button class="btn small" data-act="toggle" data-id="${c.id}" data-auth="${c.is_authorized}">${c.is_authorized ? 'Revoke' : 'Grant'}</button>
        <button class="btn small" data-act="rename" data-id="${c.id}" data-name="${esc(c.holder_name)}">Rename</button>
        <button class="btn small danger" data-act="delete" data-id="${c.id}" data-uid="${esc(c.uid)}">Delete</button>
      </td>
    </tr>`).join('');
}

$('#cards').addEventListener('click', async e => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const id = b.dataset.id;
  try {
    if (b.dataset.act === 'toggle') {
      await api('PATCH', `/api/cards/${id}`, { is_authorized: b.dataset.auth !== '1' });
    } else if (b.dataset.act === 'rename') {
      const name = prompt('New holder name:', b.dataset.name);
      if (name && name.trim()) await api('PATCH', `/api/cards/${id}`, { holder_name: name.trim() });
    } else if (b.dataset.act === 'delete') {
      if (confirm(`Delete card ${b.dataset.uid}? Its past log entries are kept.`)) await api('DELETE', `/api/cards/${id}`);
    }
  } catch (err) { alert(err.message); }
});

let searchTimer;
$('#card-search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(loadCards, 250); });

$('#add-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  const msg = $('#add-msg');
  msg.textContent = '';
  msg.className = 'error';
  try {
    const c = await api('POST', '/api/cards', {
      uid: f.uid.value, holder_name: f.holder_name.value, is_authorized: f.is_authorized.checked,
    });
    msg.className = 'ok-msg';
    msg.textContent = `Registered ${c.uid} for ${c.holder_name}`;
    setRegistering(false);
    f.uid.value = ''; f.holder_name.value = ''; f.is_authorized.checked = true;
  } catch (err) { msg.textContent = err.message; }
});

// ---------- logs ----------
function logQuery() {
  const f = $('#log-filter');
  const p = new URLSearchParams({ page: logPage, limit: LOG_LIMIT });
  if (f.status.value) p.set('status', f.status.value);
  if (f.uid.value.trim()) p.set('uid', f.uid.value.trim());
  if (f.from.value) p.set('from', new Date(f.from.value + 'T00:00:00').toISOString());
  if (f.to.value) p.set('to', new Date(f.to.value + 'T23:59:59').toISOString());
  return p.toString();
}
async function loadLogs() {
  const r = await api('GET', '/api/logs?' + logQuery());
  logTotal = r.total;
  const tb = $('#logs');
  tb.innerHTML = r.rows.length ? r.rows.map(l => `
    <tr>
      <td>${esc(fmtTime(l.timestamp))}</td>
      <td class="mono">${esc(l.uid)}</td>
      <td>${esc(l.holder_name || (l.uid === 'MANUAL' ? 'Administrator' : '—'))}</td>
      <td><span class="badge ${esc(l.access_status)}">${esc(l.access_status)}</span></td>
      <td>${esc(l.reason)}</td>
    </tr>`).join('') : '<tr class="empty"><td colspan="5">No records</td></tr>';
  const pages = Math.max(1, Math.ceil(logTotal / LOG_LIMIT));
  $('#log-info').textContent = `${logTotal} record(s) · page ${logPage} of ${pages}`;
  $('#prev-page').disabled = logPage <= 1;
  $('#next-page').disabled = logPage >= pages;
}
$('#log-filter').addEventListener('submit', e => { e.preventDefault(); logPage = 1; loadLogs(); });
$('#prev-page').addEventListener('click', () => { logPage--; loadLogs(); });
$('#next-page').addEventListener('click', () => { logPage++; loadLogs(); });

// ---------- start ----------
async function start() {
  $('#login-view').hidden = true;
  $('#app-view').hidden = false;
  try {
    const st = await api('GET', '/api/status');
    showDevice(st);
    showGate(st.gate);
    await Promise.all([loadCards(), loadLogs()]);
  } catch (err) { return; }

  socket = io({ auth: { token } });
  socket.on('connect_error', err => { if (err.message === 'unauthorized') logout(); });
  socket.on('device', showDevice);
  socket.on('gate', g => showGate(g.state));
  socket.on('scan', onScan);
  socket.on('cards_changed', loadCards);
  socket.on('disconnect', () => showDevice({ connected: false }));
}

if (token) start();
