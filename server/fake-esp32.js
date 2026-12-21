// Software simulation of the ESP32 firmware, for testing the backend and dashboard
// WITHOUT hardware. It speaks the same protocol as firmware/esp32_gate.
//
//   npm run fake-device                 -> connects and waits (use the dashboard buttons)
//   npm run fake-device -- A3B2910F     -> also "scans" that UID once connected
//
// Uses SERVER_URL and DEVICE_TOKEN from .env (or the environment).
const path = require('path');
const WebSocket = require('ws');

class FakeDevice {
  constructor({ url, token, openMs = 3000 }) {
    this.url = url; this.token = token; this.openMs = openMs;
    this.gate = 'CLOSED';
    this.decisions = [];          // every ALLOW / DENY received
    this.closeCode = null;
    this.authed = false;
    this.closeTimer = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.on('open', () => this.ws.send(`AUTH:${this.token}`));
      this.ws.on('message', data => {
        const m = data.toString().trim();
        if (m === 'AUTHOK') { this.authed = true; this.ws.send('READY'); this.ws.send(`GATE:${this.gate}`); resolve(this); }
        else this.onMessage(m);
      });
      this.ws.on('close', code => { this.closeCode = code; this.authed = false; clearTimeout(this.closeTimer); resolve(this); });
      this.ws.on('error', reject);
    });
  }

  onMessage(m) {
    if (m === 'ALLOW' || m === 'DENY') {
      this.decisions.push(m);
      if (m === 'ALLOW') this.open();
    } else if (m === 'OPEN') this.open();
    else if (m === 'CLOSE') this.close();
    else if (m === 'STATUS') this.ws.send(`GATE:${this.gate}`);
    else if (m === 'PING') this.ws.send('PONG');
  }

  open() {
    this.gate = 'OPEN';
    this.ws.send('GATE:OPEN');
    clearTimeout(this.closeTimer);
    this.closeTimer = setTimeout(() => this.close(), this.openMs);
  }

  close() {
    clearTimeout(this.closeTimer);
    this.gate = 'CLOSED';
    if (this.ws.readyState === 1) this.ws.send('GATE:CLOSED');
  }

  scan(uid) { this.ws.send(`SCAN:${uid}`); }
  disconnect() { this.ws.close(); }
}

module.exports = { FakeDevice };

if (require.main === module) {
  try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* ignore */ }
  const url = process.env.SERVER_URL || `ws://localhost:${process.env.PORT || 3000}/device`;
  const d = new FakeDevice({ url, token: process.env.DEVICE_TOKEN || '' });
  d.connect().then(() => {
    if (!d.authed) return console.log(`Connection refused (close code ${d.closeCode}). Check DEVICE_TOKEN.`);
    console.log(`Fake ESP32 connected to ${url}`);
    const uid = process.argv[2];
    if (uid) setTimeout(() => { console.log(`Scanning ${uid}`); d.scan(uid); }, 500);
  }).catch(e => console.error('Cannot connect:', e.message));
  const origMsg = d.onMessage.bind(d);
  d.onMessage = m => { console.log('<-', m); origMsg(m); };
}
