// Administrator authentication: scrypt password hash + random session tokens
const crypto = require('crypto');

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;   // 12 hours
const tokens = new Map();                   // token -> expiry time

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const [algo, saltHex, hashHex] = String(stored).split('$');
  if (algo !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

// Called once at server start-up (after .env is loaded).
let ADMIN_USER = 'admin';
let ADMIN_HASH = null;
function init() {
  ADMIN_USER = process.env.ADMIN_USER || 'admin';
  ADMIN_HASH = process.env.ADMIN_PASSWORD_HASH;
  if (!ADMIN_HASH) {
    const plain = process.env.ADMIN_PASSWORD || 'admin123';
    if (!process.env.ADMIN_PASSWORD) {
      console.warn('[auth] No ADMIN_PASSWORD_HASH / ADMIN_PASSWORD in .env - using default login admin / admin123');
    }
    ADMIN_HASH = hashPassword(plain);
  }
}

// Simple rate limit: max 5 failed logins per IP per minute.
const failures = new Map();
function tooManyFailures(ip) {
  const f = failures.get(ip);
  if (!f) return false;
  if (Date.now() - f.since > 60_000) { failures.delete(ip); return false; }
  return f.count >= 5;
}
function recordFailure(ip) {
  const f = failures.get(ip);
  if (!f || Date.now() - f.since > 60_000) failures.set(ip, { count: 1, since: Date.now() });
  else f.count++;
}

function login(username, password, ip) {
  if (tooManyFailures(ip)) return { error: 'Too many attempts, wait a minute', status: 429 };
  if (username !== ADMIN_USER || !verifyPassword(password || '', ADMIN_HASH)) {
    recordFailure(ip);
    return { error: 'Invalid username or password', status: 401 };
  }
  failures.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  tokens.set(token, Date.now() + TOKEN_TTL_MS);
  return { token };
}

function isValidToken(token) {
  const exp = token && tokens.get(token);
  if (!exp) return false;
  if (Date.now() > exp) { tokens.delete(token); return false; }
  return true;
}

function logout(token) { tokens.delete(token); }

// Express middleware: requires "Authorization: Bearer <token>"
function requireAuth(req, res, next) {
  const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!isValidToken(token)) return res.status(401).json({ error: 'Not logged in' });
  req.token = token;
  next();
}

module.exports = { init, hashPassword, login, logout, isValidToken, requireAuth };
