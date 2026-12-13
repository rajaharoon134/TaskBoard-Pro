# Taskboard

A task manager with accounts, a real database and real-time reminders that reach you
even when the browser is minimized or you are working in another app.

Developed by **Raja Haroon Nazir**.

## What is inside

| Path | Purpose |
| --- | --- |
| `server.js` | Express server: sign up / sign in, tasks API, reminder scheduler, Web Push |
| `db.js`, `db/schema.sql` | SQLite database. Tables: `users`, `tasks`, `push_subscriptions` |
| `data/taskboard.db` | The database file (created automatically if missing) |
| `views/login.html` | Sign in / Create account page |
| `views/app.html` | Dashboard |
| `public/sw.js` | Service worker that shows reminders as system notifications |
| `public/manifest.webmanifest`, `public/icons/` | Makes the app installable on phone and PC |
| `Dockerfile`, `render.yaml`, `railway.json` | Ready-made deploy configs |

## Run it on your computer

```bash
npm install
npm start
```

Open http://localhost:3000, create an account, and click **Enable notifications**.
(`localhost` is treated as secure by browsers, so notifications work locally.)

## Deploy

This app has a server and a database, so it needs a host that runs Node.js.
**GitHub Pages cannot run it** (it only serves static files). Use GitHub to store the code,
and connect the repository to one of these hosts:

### Option A: Render (simple)
1. Push this folder to a GitHub repository.
2. On render.com choose **New + > Blueprint** and select the repository (it reads `render.yaml`).
3. Deploy. Render gives you an `https://...onrender.com` address.

### Option B: Railway
1. Push to GitHub, then **New Project > Deploy from GitHub repo** on railway.com.
2. Add a **Volume** mounted at `/data` and set the variable `DATA_DIR=/data`.
3. Under Settings > Networking click **Generate Domain**.

### Option C: Any server or Docker host (Fly.io, VPS, etc.)
```bash
docker build -t taskboard .
docker run -d -p 3000:3000 -v taskboard-data:/data taskboard
```
Put it behind HTTPS (Caddy, Nginx, or your host's built-in TLS).

### Important for production
- **Persistent storage.** SQLite is a file. Mount a persistent disk/volume and set `DATA_DIR`
  to it, otherwise accounts and tasks are lost when the host redeploys. Free plans without a disk
  will reset the database.
- **Always-on server.** Reminders are sent by the server clock. Hosts that put free apps to sleep
  will miss reminders while asleep. Use a plan that stays awake.
- **HTTPS is required** for notifications (every host above provides it).
- Set `JWT_SECRET` to a long random string. Run `npm run vapid` once and set
  `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` so notification keys survive redeploys.
  See `.env.example`.

## Notifications: how they reach you

1. After signing in, press **Enable notifications** and allow the browser prompt.
2. The server checks reminders every 5 seconds and sends a Web Push at the exact time.
3. The service worker shows the system notification with **Mark done** and **Snooze 10 min**
   buttons. This works when Chrome is minimized, hidden behind other windows, or the tab is closed
   (the browser itself must still be running in the background).
4. On **iPhone/iPad**, open the site in Safari, tap Share > **Add to Home Screen**, open the app
   from the Home Screen, then enable notifications (iOS 16.4 or newer).
5. Use **Send a test reminder** in the sidebar to confirm everything works on your device.

## Database

`db/schema.sql` documents and creates the schema; it is applied on every start, so you never run
migrations by hand. All times are stored as UTC milliseconds, so reminders fire at the right
moment in any time zone. Passwords are stored only as bcrypt hashes. Back up by copying
`data/taskboard.db`.

## Security notes
Sessions use signed, httpOnly cookies (30 days). Sign-in and sign-up are rate limited.
Each user can only read and change their own tasks.
