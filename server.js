import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const APP_DIR = dirname(fileURLToPath(import.meta.url));
const MAX_REQUEST_BYTES = 256 * 1024;
const MAX_PROMPT_CHARS = 6000;
const MAX_HTML_CHARS = 180_000;
const DEFAULT_MODEL = 'qwen2.5-coder:3b';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function normalizeOllamaUrl(value) {
  if (!value) return '';
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('OLLAMA_URL must be a valid HTTP(S) URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('OLLAMA_URL must be an HTTP(S) URL without embedded credentials.');
  }
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('OLLAMA_URL must point to a service on this device.');
  }
  return url.href.replace(/\/+$/, '');
}

function normalizePublicHost(value) {
  if (!value) return '';
  const host = value.trim().toLowerCase();
  if (host.length > 253 || host.includes('/') || host.includes(':') || host.includes('@')) {
    throw new Error('PUBLIC_HOST must be a hostname only, without scheme or port.');
  }
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) {
    throw new Error('PUBLIC_HOST must be a valid fully qualified domain name.');
  }
  return host;
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8'
  });
  response.end(JSON.stringify(value));
}

async function readJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'Send this request as application/json.');
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) throw new HttpError(413, 'Request body is too large.');
    chunks.push(chunk);
  }

  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON.');
  }
  if (!value || Array.isArray(value) || typeof value !== 'object') {
    throw new HttpError(400, 'Request body must be a JSON object.');
  }
  return value;
}

function validateSite(body) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const domain = typeof body.domain === 'string' ? body.domain.trim().toLowerCase() : '';
  if (body.html !== undefined && typeof body.html !== 'string') {
    throw new HttpError(400, 'Website HTML must be a string.');
  }
  const html = typeof body.html === 'string' ? body.html : '';

  if (!name || name.length > 60) throw new HttpError(400, 'Website name must be 1–60 characters.');
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) {
    throw new HttpError(400, 'Enter a valid domain name, such as example.com.');
  }
  if (html.length > MAX_HTML_CHARS) throw new HttpError(413, 'Generated page is too large to save.');
  if (html && !/<html[\s>]/i.test(html)) throw new HttpError(400, 'Saved page must contain an HTML document.');
  return { name, domain, html };
}

function siteSummary(row) {
  return {
    id: row.id,
    name: row.name,
    domain: row.domain,
    status: row.status,
    createdAt: row.created_at
  };
}

async function getOllamaStatus(ollamaUrl, model) {
  if (!ollamaUrl) {
    return { configured: false, reachable: false, model, message: 'Set OLLAMA_URL to enable local AI.' };
  }
  try {
    const response = await fetch(`${ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!response.ok) {
      return { configured: true, reachable: false, model, message: `Ollama returned HTTP ${response.status}.` };
    }
    const data = await response.json();
    const models = Array.isArray(data.models) ? data.models : [];
    const available = models.some((item) => item?.name === model);
    return {
      configured: true,
      reachable: true,
      model,
      available,
      message: available ? 'Local model is ready.' : `Pull ${model} in Ollama to enable generation.`
    };
  } catch {
    return {
      configured: true,
      reachable: false,
      model,
      message: 'Ollama is not reachable. Start Ollama and try again.'
    };
  }
}

function cleanHtmlDocument(content) {
  const html = content.trim().replace(/^```(?:html)?\s*/i, '').replace(/\s*```$/, '').trim();
  if (html.length > MAX_HTML_CHARS) throw new HttpError(502, 'The AI response exceeded the page size limit.');
  if (!/<html[\s>]/i.test(html)) throw new HttpError(502, 'The AI did not return a complete HTML document. Try a more specific prompt.');
  return html;
}

export function createApp({
  dbPath = resolve(process.env.DATA_DIR ?? resolve(APP_DIR, 'data'), 'zeefasty.sqlite'),
  ollamaUrl = process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434',
  ollamaModel = process.env.OLLAMA_MODEL ?? DEFAULT_MODEL,
  publicHost = process.env.PUBLIC_HOST ?? ''
} = {}) {
  const normalizedOllamaUrl = normalizeOllamaUrl(ollamaUrl);
  const normalizedPublicHost = normalizePublicHost(publicHost);
  if (!/^[\w.:-]{1,120}$/.test(ollamaModel)) throw new Error('OLLAMA_MODEL contains unsupported characters.');

  mkdirSync(dirname(dbPath), { recursive: true });
  const database = new DatabaseSync(dbPath);
  database.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS sites (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      domain TEXT NOT NULL,
      html TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('draft', 'ai-draft')),
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS sites_domain_unique
      ON sites (lower(domain));
  `);

  const server = createServer((request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');

    void (async () => {
      let requestHost;
      try {
        const parsedHost = new URL(`http://${request.headers.host}`);
        if (parsedHost.username || parsedHost.password || parsedHost.pathname !== '/') {
          throw new Error('Invalid request host.');
        }
        requestHost = parsedHost.hostname;
      } catch {
        throw new HttpError(403, 'Invalid request host.');
      }
      if (!['127.0.0.1', 'localhost', '[::1]', normalizedPublicHost].includes(requestHost)) {
        throw new HttpError(403, 'Requests must use localhost or the configured panel hostname.');
      }
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/api/health' && request.method === 'GET') {
        return sendJson(response, 200, { ok: true, storage: 'sqlite', localOnly: true });
      }

      if (url.pathname === '/api/ai/status' && request.method === 'GET') {
        return sendJson(response, 200, await getOllamaStatus(normalizedOllamaUrl, ollamaModel));
      }

      if (url.pathname === '/api/sites' && request.method === 'GET') {
        const rows = database.prepare('SELECT id, name, domain, status, created_at FROM sites ORDER BY created_at DESC').all();
        return sendJson(response, 200, { sites: rows.map(siteSummary) });
      }

      if (url.pathname === '/api/sites' && request.method === 'POST') {
        const site = validateSite(await readJson(request));
        const row = {
          id: randomUUID(),
          ...site,
          status: site.html ? 'ai-draft' : 'draft',
          created_at: new Date().toISOString()
        };
        try {
          database.prepare(`
            INSERT INTO sites (id, name, domain, html, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(row.id, row.name, row.domain, row.html, row.status, row.created_at);
        } catch (error) {
          if (error.code === 'ERR_SQLITE_ERROR' && error.message.includes('UNIQUE constraint failed')) {
            throw new HttpError(409, 'That domain is already in your site list.');
          }
          throw error;
        }
        return sendJson(response, 201, { site: siteSummary(row) });
      }

      const sitePath = url.pathname.match(/^\/api\/sites\/([0-9a-f-]{36})$/i);
      if (sitePath && request.method === 'GET') {
        const row = database.prepare('SELECT * FROM sites WHERE id = ?').get(sitePath[1]);
        if (!row) throw new HttpError(404, 'Website draft not found.');
        return sendJson(response, 200, { site: { ...siteSummary(row), html: row.html } });
      }

      if (sitePath && request.method === 'DELETE') {
        const result = database.prepare('DELETE FROM sites WHERE id = ?').run(sitePath[1]);
        if (result.changes === 0) throw new HttpError(404, 'Website draft not found.');
        response.writeHead(204, { 'Cache-Control': 'no-store' });
        return response.end();
      }

      if (url.pathname === '/api/ai/generate' && request.method === 'POST') {
        const body = await readJson(request);
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        if (!prompt || prompt.length > MAX_PROMPT_CHARS) {
          throw new HttpError(400, `Prompt must be 1–${MAX_PROMPT_CHARS} characters.`);
        }
        if (!normalizedOllamaUrl) {
          throw new HttpError(503, 'Local AI is not configured. Set OLLAMA_URL and restart the app.');
        }

        let responseFromModel;
        try {
          responseFromModel = await fetch(`${normalizedOllamaUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: ollamaModel,
              stream: false,
              messages: [
                {
                  role: 'system',
                  content: 'Create a polished, responsive, accessible static website from the user brief. Return only a complete HTML document. Use inline CSS, no external dependencies, no tracking, no credential collection, and no scripts. Keep the output under 180000 characters.'
                },
                { role: 'user', content: prompt }
              ],
              options: { temperature: 0.25 }
            }),
            signal: AbortSignal.timeout(120_000)
          });
        } catch {
          throw new HttpError(503, 'Could not reach Ollama. Start the local Ollama service and retry.');
        }
        if (!responseFromModel.ok) {
          throw new HttpError(502, `Ollama returned HTTP ${responseFromModel.status}. Check the local model service.`);
        }
        const data = await responseFromModel.json().catch(() => null);
        const content = data?.message?.content;
        if (typeof content !== 'string' || !content.trim()) {
          throw new HttpError(502, 'Ollama returned an empty response.');
        }
        return sendJson(response, 200, { html: cleanHtmlDocument(content), model: ollamaModel });
      }

      const staticFiles = new Map([
        ['/', ['index.html', 'text/html; charset=utf-8']],
        ['/index.html', ['index.html', 'text/html; charset=utf-8']],
        ['/hosting.html', ['hosting.html', 'text/html; charset=utf-8']]
      ]);
      const staticFile = staticFiles.get(url.pathname);
      if (staticFile && request.method === 'GET') {
        let content;
        try {
          content = await readFile(resolve(APP_DIR, staticFile[0]));
        } catch (error) {
          if (error.code === 'ENOENT') throw new HttpError(404, 'Page not found.');
          throw error;
        }
        response.writeHead(200, {
          'Cache-Control': 'no-cache',
          'Content-Type': staticFile[1]
        });
        return response.end(content);
      }

      throw new HttpError(404, 'Route not found.');
    })().catch((error) => {
      if (response.headersSent) {
        response.destroy(error);
        return;
      }
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof HttpError ? error.message : 'Unexpected server error.';
      if (!(error instanceof HttpError)) console.error('Unhandled request error:', error);
      sendJson(response, status, { error: message });
    });
  });

  server.on('close', () => database.close());
  return server;
}

if (process.argv[1] && import.meta.url === new URL(`file://${resolve(process.argv[1])}`).href) {
  const host = process.env.HOST ?? '127.0.0.1';
  if (!['127.0.0.1', '::1', 'localhost'].includes(host)) {
    throw new Error('This unauthenticated MVP only binds to localhost. Do not expose it to a network.');
  }
  const port = Number(process.env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535.');

  const server = createApp();
  server.listen(port, host, () => {
    console.log(`ZEEFASTY Cloud is running at http://${host}:${port}`);
    console.log(`AI model: ${process.env.OLLAMA_MODEL ?? DEFAULT_MODEL} (Ollama is optional)`);
  });
}
