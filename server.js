// Taskboard server: accounts, tasks API, SQLite storage and real-time Web Push reminders.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const webpush = require('web-push');
const { db, DATA_DIR } = require('./db');

const PORT = process.env.PORT || 3000;
const PROD = process.env.NODE_ENV === 'production';
const COOKIE = 'tb_session';
const CATEGORIES = ['Work', 'Personal', 'Study', 'Health', 'Finance', 'Family', 'Shopping', 'Travel', 'Projects', 'Meetings', 'Other'];

// ---- secrets (use env vars in production; otherwise generated once and kept in DATA_DIR)
function persisted(file, make) {
  const f = path.join(DATA_DIR, file);
  try { return fs.readFileSync(f, 'utf8').trim(); } catch (e) { /* first run */ }
  const v = make();
  fs.writeFileSync(f, v, { mode: 0o600 });
  return v;
}
const JWT_SECRET = process.env.JWT_SECRET || persisted('.jwt-secret', () => crypto.randomBytes(48).toString('hex'));
const vapid = process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY
  ? { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY }
  : JSON.parse(persisted('vapid.json', () => JSON.stringify(webpush.generateVAPIDKeys())));
webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.com', vapid.publicKey, vapid.privateKey);

// ---- app setup
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
  next();
});
app.use(express.json({ limit: '50kb' }));
app.use(cookieParser());

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 25, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Try again in a few minutes.' } });
const clean = (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const userDTO = (u) => ({ id: u.id, firstName: u.first_name, lastName: u.last_name, username: u.username });
const toTask = (r) => ({ id: r.id, title: r.title, cat: r.category, pri: r.priority, status: r.status, due: r.due_at, remind: r.remind_min, rt: r.remind_at, doneAt: r.done_at, made: r.created_at });

function userFromReq(req) {
  try {
    const { uid } = jwt.verify(req.cookies[COOKIE], JWT_SECRET);
    return db.prepare('SELECT * FROM users WHERE id = ?').get(uid) || null;
  } catch (e) { return null; }
}
function setSession(res, u) {
  res.cookie(COOKIE, jwt.sign({ uid: u.id }, JWT_SECRET, { expiresIn: '30d' }), { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: 30 * 864e5 });
}
function auth(req, res, next) {
  const u = userFromReq(req);
  if (!u) return bad(res, 'Please sign in.', 401);
  req.user = u;
  next();
}

// ---- pages
const view = (n) => path.join(__dirname, 'views', n);
app.get('/', (req, res) => (userFromReq(req) ? res.sendFile(view('app.html')) : res.redirect('/login')));
app.get('/login', (req, res) => (userFromReq(req) ? res.redirect('/') : res.sendFile(view('login.html'))));
app.get('/healthz', (req, res) => res.send('ok'));
app.use(express.static(path.join(__dirname, 'public'), {
  index: false,
  setHeaders: (res, p) => { if (p.endsWith('sw.js')) res.set('Cache-Control', 'no-cache'); }
}));

// ---- auth
app.post('/api/auth/signup', authLimiter, async (req, res) => {
  const b = req.body || {};
  const fn = clean(b.firstName), ln = clean(b.lastName), un = clean(b.username), pw = b.password;
  if (!fn || !ln || fn.length > 40 || ln.length > 40) return bad(res, 'Enter your first and last name.');
  if (!/^[A-Za-z0-9_.]{3,24}$/.test(un)) return bad(res, 'Username must be 3 to 24 characters: letters, numbers, dot or underscore.');
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 72) return bad(res, 'Password must be 8 to 72 characters.');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(un)) return bad(res, 'That username is already taken.', 409);
  const hash = await bcrypt.hash(pw, 11);
  const id = db.prepare('INSERT INTO users (first_name,last_name,username,password_hash,created_at) VALUES (?,?,?,?,?)').run(fn, ln, un, hash, Date.now()).lastInsertRowid;
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  setSession(res, u);
  res.json({ user: userDTO(u) });
});

const DUMMY = bcrypt.hashSync('not-a-real-password', 11);
app.post('/api/auth/login', authLimiter, async (req, res) => {
  const { username, password } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(clean(username));
  const ok = await bcrypt.compare(typeof password === 'string' ? password : '', u ? u.password_hash : DUMMY);
  if (!u || !ok) return bad(res, 'Wrong username or password.', 401);
  setSession(res, u);
  res.json({ user: userDTO(u) });
});
app.post('/api/auth/logout', (req, res) => { res.clearCookie(COOKIE); res.json({ ok: true }); });

app.get('/api/me', auth, (req, res) => res.json({ user: userDTO(req.user) }));
app.patch('/api/me', auth, async (req, res) => {
  const b = req.body || {}, u = req.user;
  const fn = clean(b.firstName ?? u.first_name), ln = clean(b.lastName ?? u.last_name), un = clean(b.username ?? u.username);
  if (!fn || !ln || fn.length > 40 || ln.length > 40) return bad(res, 'Enter your first and last name.');
  if (!/^[A-Za-z0-9_.]{3,24}$/.test(un)) return bad(res, 'Username must be 3 to 24 characters: letters, numbers, dot or underscore.');
  const taken = db.prepare('SELECT id FROM users WHERE username = ? AND id != ?').get(un, u.id);
  if (taken) return bad(res, 'That username is already taken.', 409);
  let hash = u.password_hash;
  if (b.newPassword) {
    if (typeof b.newPassword !== 'string' || b.newPassword.length < 8 || b.newPassword.length > 72) return bad(res, 'New password must be 8 to 72 characters.');
    if (!(await bcrypt.compare(String(b.currentPassword || ''), u.password_hash))) return bad(res, 'Current password is incorrect.', 403);
    hash = await bcrypt.hash(b.newPassword, 11);
  }
  db.prepare('UPDATE users SET first_name=?, last_name=?, username=?, password_hash=? WHERE id=?').run(fn, ln, un, hash, u.id);
  res.json({ user: userDTO(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id)) });
});

// ---- tasks
function readTask(b) {
  const title = clean(b.title);
  if (!title || title.length > 120) return { error: 'Enter a task title (up to 120 characters).' };
  const due = b.due === null || b.due === undefined || b.due === '' ? null : Number(b.due);
  if (due !== null && !Number.isFinite(due)) return { error: 'Invalid due date.' };
  let remind = Number.isInteger(b.remind) ? b.remind : -1;
  if (remind < -1 || remind > 10080) remind = -1;
  if (due === null) remind = -1;
  return {
    title, due, remind,
    cat: CATEGORIES.includes(b.cat) ? b.cat : 'Other',
    pri: ['High', 'Medium', 'Low'].includes(b.pri) ? b.pri : 'Medium',
    rt: due !== null && remind >= 0 ? due - remind * 60000 : null
  };
}
const ownTask = (req) => db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);

app.get('/api/tasks', auth, (req, res) => {
  res.json({ now: Date.now(), tasks: db.prepare('SELECT * FROM tasks WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id).map(toTask) });
});
app.post('/api/tasks', auth, (req, res) => {
  const t = readTask(req.body || {});
  if (t.error) return bad(res, t.error);
  const status = ['todo', 'doing', 'done'].includes(req.body.status) ? req.body.status : 'todo';
  const id = db.prepare('INSERT INTO tasks (user_id,title,category,priority,status,due_at,remind_min,remind_at,notified,done_at,created_at) VALUES (?,?,?,?,?,?,?,?,0,?,?)')
    .run(req.user.id, t.title, t.cat, t.pri, status, t.due, t.remind, t.rt, status === 'done' ? Date.now() : null, Date.now()).lastInsertRowid;
  res.json({ task: toTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)) });
});
app.put('/api/tasks/:id', auth, (req, res) => {
  if (!ownTask(req)) return bad(res, 'Task not found.', 404);
  const t = readTask(req.body || {});
  if (t.error) return bad(res, t.error);
  db.prepare('UPDATE tasks SET title=?,category=?,priority=?,due_at=?,remind_min=?,remind_at=?,notified=0 WHERE id=?').run(t.title, t.cat, t.pri, t.due, t.remind, t.rt, Number(req.params.id));
  res.json({ task: toTask(ownTask(req)) });
});
app.patch('/api/tasks/:id/status', auth, (req, res) => {
  if (!ownTask(req)) return bad(res, 'Task not found.', 404);
  const s = req.body && req.body.status;
  if (!['todo', 'doing', 'done'].includes(s)) return bad(res, 'Invalid status.');
  db.prepare('UPDATE tasks SET status=?, done_at=? WHERE id=?').run(s, s === 'done' ? Date.now() : null, Number(req.params.id));
  res.json({ task: toTask(ownTask(req)) });
});
app.post('/api/tasks/:id/snooze', auth, (req, res) => {
  if (!ownTask(req)) return bad(res, 'Task not found.', 404);
  db.prepare("UPDATE tasks SET remind_at=?, notified=0, status=CASE WHEN status='done' THEN 'todo' ELSE status END WHERE id=?").run(Date.now() + 10 * 60000, Number(req.params.id));
  res.json({ task: toTask(ownTask(req)) });
});
app.delete('/api/tasks/:id', auth, (req, res) => {
  db.prepare('DELETE FROM tasks WHERE id = ? AND user_id = ?').run(Number(req.params.id), req.user.id);
  res.json({ ok: true });
});

// ---- push notifications
app.get('/api/push/key', (req, res) => res.json({ key: vapid.publicKey }));
app.post('/api/push/subscribe', auth, (req, res) => {
  const s = req.body || {};
  if (!s.endpoint || !s.keys || !s.keys.p256dh || !s.keys.auth) return bad(res, 'Invalid subscription.');
  db.prepare('INSERT INTO push_subscriptions (user_id,endpoint,p256dh,auth,created_at) VALUES (?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, p256dh=excluded.p256dh, auth=excluded.auth')
    .run(req.user.id, s.endpoint, s.keys.p256dh, s.keys.auth, Date.now());
  res.json({ ok: true });
});
app.post('/api/push/unsubscribe', auth, (req, res) => {
  db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(String((req.body || {}).endpoint || ''), req.user.id);
  res.json({ ok: true });
});
async function sendToUser(userId, payload) {
  const subs = db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?').all(userId);
  let sent = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 3600, urgency: 'high' });
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(s.id);
      else console.error('push failed:', e.statusCode || e.message);
    }
  }));
  return sent;
}
app.post('/api/push/test', auth, async (req, res) => {
  const sent = await sendToUser(req.user.id, { title: 'Test reminder', body: 'Notifications are working on this device.', taskId: 0, rt: Date.now() });
  res.json({ sent });
});

// Reminder scheduler: checks every 5 seconds and pushes at the exact reminder time.
const dueStmt = db.prepare("SELECT * FROM tasks WHERE notified = 0 AND status != 'done' AND remind_at IS NOT NULL AND remind_at <= ?");
let scanning = false;
async function scan() {
  if (scanning) return;
  scanning = true;
  try {
    const now = Date.now();
    for (const t of dueStmt.all(now)) {
      db.prepare('UPDATE tasks SET notified = 1 WHERE id = ?').run(t.id);
      if (now - t.remind_at > 30 * 60000) continue; // too old to be useful
      const body = t.remind_min > 0 ? `Due in ${t.remind_min >= 60 ? t.remind_min / 60 + ' h' : t.remind_min + ' min'}` : 'Due now';
      await sendToUser(t.user_id, { title: t.title, body, taskId: t.id, rt: t.remind_at });
    }
  } catch (e) { console.error('scan error:', e.message); }
  scanning = false;
}
setInterval(scan, 5000);

app.use((err, req, res, next) => bad(res, 'Bad request.'));
app.listen(PORT, () => console.log(`Taskboard running on http://localhost:${PORT}`));
