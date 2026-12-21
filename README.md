# video.winlab.tw

Lab video portal. Admins upload videos, lab members sign in with Google to
watch them, and the site records where each viewer stopped and how long they
actually watched. Only emails on the allow list can sign in, and videos can be
locked to tags so that only the right people see them. Videos are stored on the lab Nextcloud over WebDAV and
streamed through the app with HTTP Range support, so nothing is reachable
without a signed-in session except `/api/health`. Uploads are transcribed by
[transcribe.winlab.tw](https://transcribe.winlab.tw) and the transcript is
shown next to the player, clickable to seek.

## Stack

| Layer | Choice |
|-------|--------|
| Framework | Next.js (App Router) + TypeScript |
| UI | shadcn/ui + Tailwind CSS |
| Auth | Auth.js (NextAuth v5): password, passkey (WebAuthn), Google or WinLab Keycloak, JWT sessions |
| Database | SQLite via Drizzle ORM (better-sqlite3) |
| Video storage | Nextcloud WebDAV (`video-svc` service account) |
| Thumbnails, duration | ffmpeg / ffprobe on the host, cached under `THUMB_DIR` |
| Transcripts | transcribe.winlab.tw HTTP API, polled in-process |

## Access

- The `users` table is the allow list. Every sign-in method goes through it: an
  email that is not listed is rejected with "This email is not on the allow
  list, ask an admin" on `/login`. Removing someone ends their session on
  their next request.
- Admins are `ADMIN_EMAILS` plus every user with `role = 'admin'`.
  `ADMIN_EMAILS` is the bootstrap source and cannot be demoted from the UI.
- The first migration seeds the allow list from everyone already known to the
  database (viewers in `watch_progress`, uploaders in `videos`) plus
  `ADMIN_EMAILS`, so switching the allow list on locks nobody out. It runs on
  any start that finds the table empty, so clearing the allow list entirely
  brings it back; removing individual users does not.
- Tags (`/admin/tags`) are assigned to users (`/admin/users`) and to videos
  (`/admin/videos/<id>`). A video with no tag is visible to everyone signed
  in; a video locked to tags is visible to admins and to users carrying one of
  those tags. The rule is enforced on the home list, the watch page and the
  stream, thumbnail, transcript and progress APIs, not just in the UI.
- Sign-in methods: **password**, **passkey**, **Google** and **WinLab**
  (Keycloak at `auth.winlab.tw`, realm `winlab`, client `video`). All four end
  in the same allow list check. Keycloak sign-ins also need a verified email,
  because Keycloak users can edit their own address.
- Lab members need no invitation: a verified Keycloak user in `/lab-member` or
  any of its subgroups (alumni included) is added to the allow list as a
  member on WinLab sign-in. The `video` client has its own group mapper that
  puts full paths in the `groups` claim. Leaving the group later does not remove
  the row; an admin removes it on `/admin/users`, and the next WinLab sign-in
  adds it back while the person is still in the group.
- Passwords are hashed with `scrypt` (N=2^15, r=8, p=1, 16-byte salt) from Node
  core, stored as `scrypt$N$r$p$salt$hash` in `users.password_hash`. They must
  be 8 to 128 characters and may not be the email address itself. Ten failed
  attempts pause an email for 15 minutes (`login_attempts`).
- The mailed 6-digit code is **not** a sign-in method. It only proves that
  someone owns an address so they can set or reset a password:
  `POST /api/auth/pin/request` mails it (sha256-hashed in `login_codes`, valid
  10 minutes, one mail per minute per address, 10 per hour, 5 guesses per code)
  and `POST /api/auth/password/reset` exchanges code plus new password.
- Passkeys are discoverable WebAuthn credentials (`@simplewebauthn`). Register
  them on `/account`, sign in with the passkey button or through the browser's
  autofill on `/login`. The relying party id is the hostname from `AUTH_URL`,
  so a passkey registered on `video.winlab.tw` does not work on a preview URL
  or on localhost, and each host needs its own registration. A verified
  assertion hands out a single-use ticket that the `passkey` credentials
  provider exchanges for a session, and the allow list is checked again at that
  moment, so removing a user kills their passkeys too.
- `/account` is where a signed-in user changes their password and adds, renames
  or removes passkeys. `/.well-known/change-password` redirects there for
  password managers. The forms are plain HTML forms with the standard
  `autocomplete` tokens, so 1Password, iCloud Keychain and Chrome fill and
  update them.

## How it works

- `proxy.ts` (the Next.js 16 name for middleware) requires a session on every
  page and API route except `/login`, the auth callbacks, `/api/health` and
  the upload `/api/videos`, which checks the session before it reads the body.
  `/admin` additionally requires an admin. Every API route re-checks the
  session itself.
- Upload (`POST /api/videos`, admin only, 2 GB cap) takes the raw file as the
  body (title and file name in the URI-encoded `X-Video-Title` and
  `X-File-Name` headers, a `Content-Length` is required) and streams it to
  Nextcloud at `files/video-svc/videos/<id>-<name>`, records metadata in
  SQLite, then in the background probes the duration with ffprobe, renders a
  thumbnail, and submits the file to transcribe.winlab.tw. Set
  `TRANSCRIBE_SA_TOKEN` (transcribe service-account credential, `sa_…`);
  it is required for every submission, which carries an `Idempotency-Key` and
  is tried up to 3 times in total (network error, 5xx, 409 with Retry-After,
  429) with that same key. If a concurrency-cap 429 persists after the tries,
  the video is marked error and an admin resubmits it.
  `TRANSCRIBE_TOKEN` (`tk_…`) is optional and read-only: a fallback for jobs
  submitted with it before the service account existed.
- Thumbnails (`GET /api/thumb/:id`) are generated on first request with
  ffmpeg reading straight from WebDAV and cached as JPEG under `THUMB_DIR`.
  A failed render is remembered for 24 h so a broken file cannot spawn
  ffmpeg on every page view.
- Transcripts: `instrumentation.ts` starts a poller that, every 5 minutes,
  asks transcribe for every `pending` video and imports finished segments in
  one SQLite transaction. The admin pages and the watch page's 15 s poll go
  through the same guarded path, so an import never runs twice at once.
- Admin (`/admin`) lists videos with live transcript status and who they are
  visible to, `/admin/users` manages the allow list, roles and user tags, and
  `/admin/tags` manages tags. Each video page offers rename, tag locks, delete (removes the file, thumbnail, transcript and
  everyone's progress), resubmit, and a link to the transcribe job.
- `GET /api/health` (public) reports `db`, `transcriptSync`, `thumbnails`,
  `nextcloud` and `transcribe` checks. It returns 503 only when the database
  or the poller is broken; dependency outages show as `degraded` with 200.
- Playback (`GET /api/stream/:id`) proxies WebDAV and forwards the `Range`
  header, so seeking works without downloading the whole file.
- The player posts a heartbeat to `POST /api/progress` every 10 seconds and on
  pause/leave: current position plus seconds actually watched (seeks are not
  counted). The server clamps position to the probed duration and watched
  time to the wall-clock gap since the previous heartbeat, so a forged client
  cannot inflate the stats. The admin page shows per-viewer position, watch
  time, and last activity.

## Deploy

Production runs on the Carrel VM `video` (tenant winfra) as the Carrel app `winfra/video`.
ci builds the image on every pull request and smoke-tests it ([deploy/smoke.sh](deploy/smoke.sh)).
A push to `main` retags that image and deploys it ([.github/workflows/release.yml](.github/workflows/release.yml),
through the shared workflows in `zyx1121/.github`). carrel-deployd on the machine runs
[deploy/carrel-start.sh](deploy/carrel-start.sh), which starts the Compose stack in `/opt/video`
and rolls back if the container is unhealthy. The unit needs `Type=notify` and `NotifyAccess=all`.
The data stays in `/opt/video/data`, mounted at `/data`.

Password set and reset mails need `SMTP_USER` and `SMTP_PASS` (and optionally
`SMTP_HOST`, `SMTP_PORT`, `MAIL_FROM`) in `/srv/apps/video/env` (the container reads it), and `AUTH_URL`
must be the public URL because passkeys are bound to its hostname. Without SMTP
credentials the app refuses to hand out codes in production.

## Development

```sh
bun install
cp .env.example .env.local  # fill in values
bun dev
```

Google OAuth needs `http://localhost:3000/api/auth/callback/google` (and the
production URL) registered as an authorized redirect URI.

## Moving existing videos from Nextcloud

`scripts/migrate-storage.ts` copies every file named in the `videos` table
from Nextcloud into `VIDEO_DIR`. It only reads from Nextcloud and never
deletes there. Files that already exist locally with the same size are skipped,
so it is safe to run again. It exits non-zero if any file failed.

```sh
# with DATABASE_PATH, VIDEO_DIR and the NEXTCLOUD_* variables set
bun scripts/migrate-storage.ts --dry-run   # list what would be copied
bun scripts/migrate-storage.ts             # copy for real
```

Running it on production moves every existing video, so get the owner's
approval first. Merging the script does not run it.

## Notes

- Videos should be H.264 MP4 with the moov atom up front for instant
  progressive playback: `ffmpeg -i in.mp4 -c copy -movflags +faststart out.mp4`.
- Upload is capped at 2 GB (`lib/limits.ts`). The route checks the session
  and the declared size before it reads the body, and `POST /api/videos` is
  left out of the proxy matcher in `proxy.ts`, because the proxy buffers the
  body of every request it matches (up to the 10 MB default) before it checks
  the session. For larger files upload directly to the Nextcloud folder and
  insert the metadata row manually.
- The host needs `ffmpeg` and `ffprobe` (7.0 or newer, for `-/headers`).
- SQLite lives at `DATABASE_PATH` (default `./data/app.db`); the schema is
  created automatically on first run.
