# ZEEFASTY Cloud

A local-first hosting dashboard and website-draft builder. It runs in Termux or on a Node.js host, and the dashboard is used from a browser.

## Requirements

- Node.js 22.13 or newer (the app uses Node's built-in SQLite module)
- Ollama is optional and only needed for AI page generation

## Run on Linux, macOS, or Termux

In Termux:

```sh
pkg update
pkg install nodejs-lts git
git clone https://github.com/ZEEFAST/zeefast-site.git
cd zeefast-site
node --version
npm start
```

Open `http://127.0.0.1:8080/hosting.html` in the same device's browser. The app binds to localhost and stores drafts in `data/zeefasty.sqlite`.

The backend is required for saved drafts and AI generation. GitHub Pages can serve the static website, but cannot run this Node.js backend.

## Enable local AI

Install Ollama from <https://ollama.com> on a supported host, then download the open Qwen2.5-Coder model:

```sh
ollama pull qwen2.5-coder:3b
OLLAMA_URL=http://127.0.0.1:11434 OLLAMA_MODEL=qwen2.5-coder:3b npm start
```

The AI builder sends prompts to the configured Ollama service and saves generated HTML as a draft. The preview runs in a sandboxed iframe with scripts disabled. Ollama/model availability on Android depends on device support and resources; the hosting dashboard and SQLite draft API work without AI.

## Important limits

This is a local MVP, not a public hosting provider. It does not create free VPS instances, register domains, configure DNS, provision customer databases, manage email, issue certificates, or publish generated websites. Those features need a provider integration. The app has no user login or TLS and must not be exposed beyond localhost.

## Checks

```sh
npm test
```

See [HOSTING_SETUP.md](HOSTING_SETUP.md) for API routes and additional configuration.
