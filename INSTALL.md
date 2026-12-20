# Installing the panel

One command on a fresh Debian 12/13 or Ubuntu 22.04/24.04 box, as root, from the repo root:

```bash
sudo ./install.sh --domain panel.example.com --admin-email you@example.com
```

Or without a domain (Cloudflare quick tunnel, URL rotates — fine for trying it out):

```bash
sudo ./install.sh --tunnel --admin-email you@example.com
```

What it does:

1. Installs Node 24, Postgres, Caddy (domain mode) or cloudflared (tunnel mode), and Incus (`incus admin init --auto`, unless `--no-incus`).
2. Creates a `panel` Postgres role + database (or uses `--db-url`).
3. Installs JS dependencies and builds the web UI.
4. Creates `/etc/solstice/api.env` (keeps an existing file) with the database URL, admin email, and `TRUST_PROXY=1`. Install metadata lives in `/etc/solstice/install.env`.
5. Installs and starts `solstice-api.service` (plus `solstice-web.service` + `solstice-tunnel.service` in tunnel mode).
6. With the default domain proxy, imports `/etc/caddy/solstice.caddy` from `/etc/caddy/Caddyfile`: static build + `/api` reverse proxy (console WebSockets included) with automatic TLS.
7. Records the public URL in settings (`app_url`, `webauthn_origin`, `webauthn_rp_id`). In tunnel mode a supervisor keeps these in sync across URL rotations.

Then:

1. Open the printed URL and **register with your admin email** — you're admin immediately, no restart needed.
2. Check your inbox for the sign-in code. With filesystem delivery, look for `.eml` files in `/var/lib/solstice/mail/`.
3. As admin, review Settings: name/tagline, mail provider, captcha, legal URLs.

Notes:

- Incus must be local — the API talks to `/var/lib/incus/unix.socket` (`INCUS_SOCKET_PATH` overrides).
- The tunnel URL changes on every restart; domain mode is the real deployment.
- Block external access to the API port (default 8788) on IPv4 and IPv6. For `--proxy none`, serve `apps/web/dist`, proxy `/api/` including WebSockets, strip `CF-Connecting-IP`, and replace `X-Forwarded-For` with the client address.
- Schedule `scripts/backup-db.sh [backup-directory]` separately as root. It defaults to `/var/backups/solstice`; see [maintenance](DOCS-INSTALL.md#backup--maintenance).
