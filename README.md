# ZEEFASTY Cloud

A local-first hosting dashboard and website-draft builder. It runs in Termux or on a Node.js host, and the dashboard is used from a browser.

## Step-by-step: Termux and your browser

The full app needs Node.js 22.13 or newer. It uses Node's built-in SQLite module and has no npm packages to install. If you are using this before pull request #1 is merged, clone its feature branch:

1. Install **Termux from F-Droid or its official GitHub release**, then open Termux.
2. Install Node.js and Git:

   ```sh
   pkg update
   pkg upgrade
   pkg install nodejs-lts git
   node --version
   ```

   Confirm the version is `v22.13.0` or newer.

3. Download this app:

   ```sh
   git clone --branch copilot/zeefasty-cloud-fullstack --single-branch https://github.com/ZEEFAST/zeefast-site.git
   cd zeefast-site
   ```

   After the pull request is merged, you can instead use `git clone https://github.com/ZEEFAST/zeefast-site.git` to get the default branch.

4. Run its checks, then start the server:

   ```sh
   npm test
   npm start
   ```

   Keep this Termux session open while using the app. It should print that ZEEFASTY is running at `http://127.0.0.1:8080`.

5. On the **same Android phone**, open Chrome, Firefox, or another browser and visit:

   ```text
   http://127.0.0.1:8080/hosting.html
   ```

   Use **Add site draft**, enter a name and a domain label such as `my-site.example`, then save. This label is not a registered domain. For AI generation, enter a draft name and domain label in **Local AI website builder**, describe the site, and select **Generate with local AI**. Review the sandboxed preview, then select **Save generated draft**. Drafts persist on the device in `data/zeefasty.sqlite`; use **Preview** or **Delete** beside a saved draft to manage it.

6. To stop the server, return to Termux and press **Ctrl+C**. Start it again later with `cd zeefast-site && npm start`.

If port 8080 is already occupied, stop the other local server or start ZEEFASTY on another port with `PORT=8081 npm start`; then open `http://127.0.0.1:8081/hosting.html`.

The browser dashboard and draft API work without AI. GitHub Pages can serve the static homepage, but cannot run this Node.js backend. A browser on another device cannot access this localhost-only service.

## Enable local AI

AI generation is optional and uses Ollama plus the open Qwen2.5-Coder model on a supported host. Install Ollama from <https://ollama.com> and download the model:

```sh
ollama pull qwen2.5-coder:3b
OLLAMA_URL=http://127.0.0.1:11434 OLLAMA_MODEL=qwen2.5-coder:3b npm start
```

Keep Ollama running in the background while ZEEFASTY is open. The AI builder sends prompts to this local Ollama service and saves generated HTML as a draft. The preview runs in a sandboxed iframe with scripts disabled. Ollama is not included in Termux; Android availability depends on device support and resources. The hosting dashboard and SQLite draft API work without AI.

## Important limits

This is a local MVP, not a public hosting provider. It does not create free VPS instances, register domains, configure DNS, provision customer databases, manage email, issue certificates, or publish generated websites. Those features need a provider integration. The app has no user login or TLS and must not be exposed beyond localhost.

## Run the checks

```sh
npm test
```

See [HOSTING_SETUP.md](HOSTING_SETUP.md) for API routes and additional configuration.
