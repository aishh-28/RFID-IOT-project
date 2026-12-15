// Database module: SQLite schema and prepared queries (better-sqlite3)
const path = require('path');
const Database = require('better-sqlite3');

// relative paths are taken from the project folder
const DB_PATH = path.resolve(__dirname, '..', process.env.DB_PATH || 'gate.db');
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS cards (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  uid           TEXT NOT NULL UNIQUE,
  holder_name   TEXT NOT NULL,
  is_authorized INTEGER NOT NULL DEFAULT 1 CHECK (is_authorized IN (0,1)),
  created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS access_logs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  uid           TEXT NOT NULL,
  access_status TEXT NOT NULL CHECK (access_status IN ('GRANTED','DENIED')),
  reason        TEXT,
  timestamp     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_logs_time ON access_logs(timestamp);
`);

const UID_RE = /^[0-9A-F]{8,20}$/;

// "a3 b2:91-0f" -> "A3B2910F"
function normalizeUid(raw) {
  return String(raw || '').toUpperCase().replace(/[^0-9A-F]/g, '');
}

const q = {
  findByUid:   db.prepare('SELECT * FROM cards WHERE uid = ?'),
  findById:    db.prepare('SELECT * FROM cards WHERE id = ?'),
  listCards:   db.prepare(`SELECT * FROM cards
                           WHERE uid LIKE @q OR holder_name LIKE @q
                           ORDER BY created_at DESC, id DESC`),
  insertCard:  db.prepare('INSERT INTO cards (uid, holder_name, is_authorized) VALUES (?, ?, ?)'),
  updateCard:  db.prepare(`UPDATE cards SET holder_name = @holder_name, is_authorized = @is_authorized,
                           updated_at = CURRENT_TIMESTAMP WHERE id = @id`),
  deleteCard:  db.prepare('DELETE FROM cards WHERE id = ?'),
  insertLog:   db.prepare('INSERT INTO access_logs (uid, access_status, reason) VALUES (?, ?, ?)'),
};

function findCard(uid)        { return q.findByUid.get(uid); }
function getCard(id)          { return q.findById.get(id); }
function listCards(search)    { return q.listCards.all({ q: `%${search || ''}%` }); }
function deleteCard(id)       { return q.deleteCard.run(id).changes > 0; }
function addLog(uid, status, reason) { q.insertLog.run(uid, status, reason); }

function addCard(uid, holderName, authorized = true) {
  const info = q.insertCard.run(uid, holderName, authorized ? 1 : 0);
  return getCard(info.lastInsertRowid);
}

function updateCard(id, fields) {
  const card = getCard(id);
  if (!card) return null;
  q.updateCard.run({
    id,
    holder_name: fields.holder_name ?? card.holder_name,
    is_authorized: fields.is_authorized === undefined ? card.is_authorized : (fields.is_authorized ? 1 : 0),
  });
  return getCard(id);
}

// Filtered, paginated access history. Dates are ISO strings (UTC).
function listLogs({ status, uid, from, to, page = 1, limit = 25 }) {
  const where = [];
  const params = {};
  if (status === 'GRANTED' || status === 'DENIED') { where.push('l.access_status = @status'); params.status = status; }
  if (uid)  { where.push('(l.uid LIKE @uid OR c.holder_name LIKE @uid)'); params.uid = `%${uid}%`; }
  if (from) { where.push('l.timestamp >= datetime(@from)'); params.from = from; }
  if (to)   { where.push('l.timestamp <= datetime(@to)');   params.to = to; }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';

  limit = Math.min(Math.max(parseInt(limit, 10) || 25, 1), 200);
  page  = Math.max(parseInt(page, 10) || 1, 1);

  const total = db.prepare(`SELECT COUNT(*) AS n FROM access_logs l LEFT JOIN cards c ON c.uid = l.uid ${w}`).get(params).n;
  const rows = db.prepare(`SELECT l.*, c.holder_name FROM access_logs l LEFT JOIN cards c ON c.uid = l.uid
                           ${w} ORDER BY l.id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`).all(params);
  return { total, page, limit, rows };
}

module.exports = {
  db, UID_RE, normalizeUid,
  findCard, getCard, listCards, addCard, updateCard, deleteCard, addLog, listLogs,
};
