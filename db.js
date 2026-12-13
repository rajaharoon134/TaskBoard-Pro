const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

// DATA_DIR lets you point the database at a persistent disk/volume in production.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'taskboard.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(path.join(__dirname, 'db', 'schema.sql'), 'utf8'));

module.exports = { db, DATA_DIR };
