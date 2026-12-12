# ZEEFASTY Cloud (local MVP)

This repository contains a local-first hosting dashboard, a SQLite-backed site-draft API, and an optional AI website builder. It is not a public hosting provider: it does not allocate free VPS resources, register domains, configure DNS, send email, provision TLS certificates, or deploy websites. Those functions require a hosting provider integration.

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

The server binds only to localhost because this MVP does not include user authentication or TLS. Do not expose it to a LAN, public server, tunnel, or reverse proxy. GitHub Pages can serve the static homepage but cannot run this backend.

## Enable the open-source AI builder

Install Ollama from <https://ollama.com>, then start the Ollama service and download the Qwen2.5-Coder 3B model:

```sh
ollama pull qwen2.5-coder:3b
```

Start ZEEFASTY with the default local Ollama endpoint:

```sh
OLLAMA_URL=http://127.0.0.1:11434 OLLAMA_MODEL=qwen2.5-coder:3b npm start
```

Ollama and the Qwen2.5-Coder model run locally and do not require a paid API key. Model download and inference require disk space, memory, and CPU/GPU resources; Ollama availability on Android/Termux depends on the device and supported installation. The app only connects to an Ollama endpoint on the same device. Generated pages are stored as drafts and previewed in a sandboxed frame; they are not published or executed by the server.

## API

- `GET /api/health` — application and storage health
- `GET /api/sites` — list saved drafts
- `POST /api/sites` — save a draft (`name`, `domain`, optional `html`)
- `GET /api/sites/:id` — retrieve a draft
- `DELETE /api/sites/:id` — delete a draft
- `GET /api/ai/status` — check the local Ollama model
- `POST /api/ai/generate` — generate a static HTML draft (`prompt`)

Run the test suite with `npm test`.
