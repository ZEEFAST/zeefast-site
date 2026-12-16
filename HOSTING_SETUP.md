# ZEEFASTY Cloud

A Node.js hosting dashboard, SQLite-backed site-draft API, and optional AI website builder. It can run locally or on a free-tier VPS you obtain and configure through a cloud provider. It does not create VPS instances or guarantee a provider's free tier.

## Requirements

- Node.js 22.13 or newer (required for built-in SQLite)
- Ollama is optional; the dashboard and site-draft API work without it

## Run on a computer or Termux

```sh
git clone https://github.com/ZEEFAST/zeefast-site.git
cd zeefast-site
npm test
npm start
```

On Termux, install Node.js and Git before cloning:

```sh
pkg update
pkg install nodejs-lts git
node --version
```

Open <http://127.0.0.1:8080/hosting.html> in a browser on the same device. Keep the Termux session running. Use `Ctrl+C` there to stop the app. Site drafts are stored in `data/zeefasty.sqlite`. To update the app, enter its folder and run `git pull --ff-only`.

The **File manager** creates, edits, uploads, downloads, and deletes text files under `data/files`; it cannot access other paths and does not publish or execute those files. HTML files can be previewed or imported as drafts. Import only pages you own or are authorized to edit. Files are limited to 200 KB each. **Backups** creates SQLite database snapshots under `data/backups`, retains the newest 10, and lets you download them. Copy backups off-device. To restore manually, stop the app, preserve the current `data/zeefasty.sqlite`, then replace it with a verified backup and restart.

The app binds only to localhost. On a VPS, put it behind Caddy with HTTPS and basic authentication as described in the **Run it on a free-tier VPS** section of [README.md](README.md). Set `PUBLIC_HOST` to the exact panel DNS hostname in the service environment; do not expose port 8080. GitHub Pages can serve the static homepage but cannot run this backend.

## Free-tier VPS

Follow the deployment instructions in [README.md](README.md). They use a user-provided Ubuntu 24.04 VPS, systemd for the Node service, and Caddy for HTTPS and password protection. You must create the VPS, domain/DNS, and provider account yourself; eligibility, card requirements, quotas, charges, and uptime depend on the provider. Keep backups of `/var/lib/zeefasty`.

## Enable the open-source AI builder

Install Ollama from <https://ollama.com>, then start the Ollama service and download the Qwen2.5-Coder 3B model:

```sh
ollama pull qwen2.5-coder:3b
```

Start ZEEFASTY with the default local Ollama endpoint:

```sh
OLLAMA_URL=http://127.0.0.1:11434 OLLAMA_MODEL=qwen2.5-coder:3b npm start
```

Ollama and the Qwen2.5-Coder model run locally and do not require a paid API key. Model download and inference require disk space, memory, and CPU/GPU resources; Ollama availability on Android/Termux and free-tier VPSs depends on device/server resources. The app only connects to an Ollama endpoint on the same host. Generated pages are stored as drafts and previewed in a sandboxed frame; they are not published or executed by the server.

## API

- `GET /api/health` — application and storage health
- `GET /api/sites` — list saved drafts
- `POST /api/sites` — save a draft (`name`, `domain`, optional `html`)
- `GET /api/sites/:id` — retrieve a draft
- `PUT /api/sites/:id` — update a saved draft
- `POST /api/sites/:id/duplicate` — duplicate a saved draft you own (`name`, `domain`)
- `GET /api/sites/:id/download` — download the draft as an HTML file
- `DELETE /api/sites/:id` — delete a draft
- `GET /api/files?path=folder` — list a managed folder (omit `path` for root)
- `GET /api/files/content?path=folder/file.txt` — read a text file
- `GET /api/files/download?path=folder/file.txt` — download a text file
- `PUT /api/files` — create or replace a text file (`path`, `content`)
- `DELETE /api/files?path=folder/file.txt` — delete a text file
- `GET /api/backups` — list database snapshots
- `POST /api/backups` — create a SQLite database snapshot
- `GET /api/backups/:id/download` — download a database snapshot
- `GET /api/ai/status` — check the local Ollama model
- `POST /api/ai/generate` — generate a static HTML draft (`prompt`)
- `POST /api/ai/edit` — generate suggested changes for one of your saved drafts (`siteId`, `prompt`)

Run the test suite with `npm test`.
