# ZEEFASTY Cloud

A local-first hosting dashboard and website-draft builder. It runs in Termux or on a Node.js host, and the dashboard is used from a browser.

## Step-by-step: Termux and your browser

The full app needs Node.js 22.13 or newer. It uses Node's built-in SQLite module and has no npm packages to install.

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
   git clone https://github.com/ZEEFAST/zeefast-site.git
   cd zeefast-site
   ```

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

   Use **Add site draft**, enter a name and a domain label such as `my-site.example`, then save. This label is not a registered domain. The **File manager** can create, edit, upload, download, and delete private workspace text files; HTML files can be previewed in the sandboxed builder or imported as drafts. Import only pages you own or are authorized to edit. Files are not published or executed and are limited to 200 KB each. Use **Backups → Create backup** to save a SQLite snapshot, then download it off-device. The latest 10 snapshots are kept. For AI generation, enter a draft name and domain label in **Local AI website builder**, describe the site, and select **Generate with local AI**. Review the sandboxed preview, then select **Save generated draft**. For a saved HTML draft, choose **Edit with AI** to request changes, **Duplicate** to make a local copy, or **Download HTML** to export it. AI tools use your saved draft and local Ollama; they do not fetch or copy arbitrary third-party websites. Drafts persist on the device in `data/zeefasty.sqlite`.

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

## Run it on a free-tier VPS

ZEEFASTY can run on a free-tier VPS **you obtain from a cloud provider**. Free VM availability, included capacity, payment-card requirements, and regional eligibility are controlled by that provider and are not guaranteed. You will need an Ubuntu 24.04 VM, a domain or subdomain pointed at its public IP, and SSH access.

1. Create an Ubuntu 24.04 VM through a provider's currently available free tier. Keep its firewall closed except SSH, HTTP, and HTTPS. Use SSH keys; restrict SSH to your address when the provider supports it.
2. Create a DNS `A` record such as `panel.example.com` pointing to the VM's public IP. Wait for DNS to resolve.
3. SSH into the VM and install Git, Node.js 22, and Caddy using the official instructions: [Node.js on Debian/Ubuntu](https://github.com/nodesource/distributions#installation-instructions) and [Caddy install](https://caddyserver.com/docs/install).
4. Create a dedicated service account and clone the app:

   ```sh
   sudo adduser --system --group --home /var/lib/zeefasty zeefasty
   sudo git clone https://github.com/ZEEFAST/zeefast-site.git /opt/zeefasty
   sudo chown -R root:root /opt/zeefasty
   sudo chmod -R a-w /opt/zeefasty
   sudo install -d -o zeefasty -g zeefasty /var/lib/zeefasty
   node --version
   ```

   Confirm Node is `v22.13.0` or newer.

5. Create `/etc/zeefasty.env` with your real panel hostname (no scheme or port):

   ```ini
   HOST=127.0.0.1
   PORT=8080
   DATA_DIR=/var/lib/zeefasty
   PUBLIC_HOST=panel.example.com
   OLLAMA_URL=
   ```

   Protect the file: `sudo chown root:zeefasty /etc/zeefasty.env && sudo chmod 640 /etc/zeefasty.env`.

6. Install the systemd service template:

   ```sh
   sudo install -m 644 /opt/zeefasty/deploy/zeefasty.service /etc/systemd/system/zeefasty.service
   ```

   The template resolves Node.js from the service's `PATH`. If you installed Node.js outside the system `PATH`, use `command -v node` and put its absolute path in `ExecStart`.

7. Generate a Caddy password hash with `caddy hash-password` (enter a unique password when prompted). Copy `/opt/zeefasty/deploy/Caddyfile.example` to `/etc/caddy/Caddyfile`, then replace the hostname, username, and hash:

   ```caddy
   panel.example.com {
       basic_auth {
           zeeFAST REPLACE_WITH_CADDY_PASSWORD_HASH
       }
       reverse_proxy 127.0.0.1:8080
   }
   ```

   Keep the password hash private. Caddy obtains and renews HTTPS certificates when DNS and ports 80/443 are reachable.

8. Start both services:

   ```sh
   sudo systemctl daemon-reload
   sudo systemctl enable --now zeefasty
   sudo systemctl reload caddy
   sudo systemctl status zeefasty --no-pager
   ```

9. Visit `https://panel.example.com` in your browser and authenticate with the Caddy username/password. The app listens only on `127.0.0.1`; Caddy provides public HTTPS and authentication. Do not expose port 8080.

To update, back up `/var/lib/zeefasty`, then pull the latest default branch and restart the app:

```sh
sudo git -C /opt/zeefasty pull --ff-only
sudo systemctl restart zeefasty
```

Free-tier servers are not guaranteed: providers can change or withdraw offers, require payment details, enforce quotas, or suspend idle instances. This guide deploys to a VPS you create in your own provider account; it does not provision cloud resources or guarantee zero charges.

## Important limits

ZEEFASTY does not create VPS instances, register domains, configure DNS, provision customer databases, manage email, or publish workspace files. The file manager works only inside its private data folder; backups are downloadable SQLite snapshots of the draft database. The VPS setup above uses Caddy for external login and HTTPS; the app itself has no built-in accounts. Keep it behind Caddy authentication and TLS, do not expose port 8080, and do not forward public Ollama endpoints. Customer hosting tools still need separate provider integrations.

## Run the checks

```sh
npm test
```

See [HOSTING_SETUP.md](HOSTING_SETUP.md) for API routes and additional configuration.
