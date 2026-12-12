# ZEEFASTY Cloud

A Node.js hosting dashboard, SQLite-backed site-draft API, and optional AI website builder. It can run locally or on a free-tier VPS you obtain and configure through a cloud provider. It does not create VPS instances or guarantee a provider's free tier.

## Requirements

- Node.js 22.13 or newer (required for built-in SQLite)
- Ollama is optional; the dashboard and site-draft API work without it

## Run on a computer or Termux

```sh
git clone --branch copilot/zeefasty-cloud-fullstack --single-branch https://github.com/ZEEFAST/zeefast-site.git
cd zeefast-site
npm start
```

On Termux, install Node.js and Git before cloning:

```sh
pkg update
pkg install nodejs-lts git
node --version
```

Open <http://127.0.0.1:8080/hosting.html> in a browser on the same device. Keep the Termux session running. Use `Ctrl+C` there to stop the app. Site drafts are stored in `data/zeefasty.sqlite`. Use `npm test` to run the backend checks. After the pull request is merged, clone the default branch without the `--branch` option.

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
- `DELETE /api/sites/:id` — delete a draft
- `GET /api/ai/status` — check the local Ollama model
- `POST /api/ai/generate` — generate a static HTML draft (`prompt`)

Run the test suite with `npm test`.
