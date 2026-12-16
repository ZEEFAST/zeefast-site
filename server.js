import { createServer } from 'node:http';
import { chmodSync, constants, lstatSync, mkdirSync } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const APP_DIR = dirname(fileURLToPath(import.meta.url));
const MAX_REQUEST_BYTES = 256 * 1024;
const MAX_FILE_BYTES = 200 * 1024;
const MAX_BACKUPS = 10;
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

async function generateWithOllama(ollamaUrl, model, systemPrompt, userPrompt) {
  if (!ollamaUrl) {
    throw new HttpError(503, 'Local AI is not configured. Set OLLAMA_URL and restart the app.');
  }
  let responseFromModel;
  try {
    responseFromModel = await fetch(`${ollamaUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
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
  return { html: cleanHtmlDocument(content), model };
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

function validateFilePath(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 240) {
    throw new HttpError(400, 'File path must be 1–240 characters.');
  }
  const segments = value.split('/');
  if (segments.some((segment) => (
    !segment ||
    segment === '.' ||
    segment === '..' ||
    segment.startsWith('.') ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,99}$/.test(segment)
  ))) {
    throw new HttpError(400, 'Use simple file and folder names; hidden, dot, and parent paths are not allowed.');
  }
  return segments;
}

async function assertNoSymlinkPath(root, segments, { createDirectories = false, includeLast = true } = {}) {
  let current = root;
  const end = includeLast ? segments.length : Math.max(segments.length - 1, 0);
  for (let index = 0; index < end; index += 1) {
    current = join(current, segments[index]);
    if (createDirectories) {
      try {
        await mkdir(current, { mode: 0o700 });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    let info;
    try {
      info = await lstat(current);
    } catch (error) {
      if (error.code === 'ENOENT') throw new HttpError(404, 'File or folder not found.');
      throw error;
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new HttpError(400, 'Symbolic links and non-directory path components are not allowed.');
    }
  }
  const resolved = resolve(root, ...segments.slice(0, end));
  const fromRoot = relative(root, resolved);
  if (fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || resolve(resolved) !== resolved) {
    throw new HttpError(400, 'File path is outside the managed files directory.');
  }
  return resolve(root, ...segments);
}

function backupName(id) {
  return `zeefasty-${id}.sqlite`;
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
  const dataDirectory = dirname(resolve(dbPath));
  const filesDirectory = resolve(dataDirectory, 'files');
  const backupsDirectory = resolve(dataDirectory, 'backups');
  const dataDirectoryInfo = lstatSync(dataDirectory);
  if (dataDirectoryInfo.isSymbolicLink() || !dataDirectoryInfo.isDirectory()) {
    throw new Error(`Data path must be a real directory: ${dataDirectory}`);
  }
  chmodSync(dataDirectory, 0o700);
  mkdirSync(filesDirectory, { recursive: true, mode: 0o700 });
  mkdirSync(backupsDirectory, { recursive: true, mode: 0o700 });
  for (const directory of [filesDirectory, backupsDirectory]) {
    const info = lstatSync(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(`Managed data path must be a real directory: ${directory}`);
    }
    chmodSync(directory, 0o700);
  }
  const database = new DatabaseSync(dbPath);
  chmodSync(dbPath, 0o600);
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
        return sendJson(response, 200, {
          ok: true,
          storage: 'sqlite',
          localOnly: !normalizedPublicHost,
          publicHostConfigured: Boolean(normalizedPublicHost)
        });
      }

      if (url.pathname === '/api/ai/status' && request.method === 'GET') {
        return sendJson(response, 200, await getOllamaStatus(normalizedOllamaUrl, ollamaModel));
      }

      if (url.pathname === '/api/files' && request.method === 'GET') {
        const path = url.searchParams.get('path') ?? '';
        const segments = path ? validateFilePath(path) : [];
        const directory = await assertNoSymlinkPath(filesDirectory, segments);
        const directoryInfo = await lstat(directory);
        if (!directoryInfo.isDirectory()) throw new HttpError(400, 'Requested file path is not a folder.');
        const entries = await readdir(directory, { withFileTypes: true });
        if (entries.length > 500) throw new HttpError(413, 'This folder has too many entries; split it into smaller folders.');
        const files = [];
        for (const entry of entries) {
          if (entry.name.startsWith('.') || !/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,99}$/.test(entry.name)) continue;
          const entryPath = join(directory, entry.name);
          const info = await lstat(entryPath);
          if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) continue;
          files.push({
            name: entry.name,
            path: path ? `${path}/${entry.name}` : entry.name,
            type: info.isDirectory() ? 'directory' : 'file',
            size: info.isFile() ? info.size : null,
            updatedAt: info.mtime.toISOString()
          });
        }
        files.sort((first, second) => (
          first.type === second.type
            ? first.name.localeCompare(second.name)
            : first.type === 'directory' ? -1 : 1
        ));
        return sendJson(response, 200, { path, files });
      }

      if (url.pathname === '/api/files/content' && request.method === 'GET') {
        const segments = validateFilePath(url.searchParams.get('path'));
        const filePath = await assertNoSymlinkPath(filesDirectory, segments, { includeLast: false });
        const fileInfo = await lstat(filePath).catch((error) => {
          if (error.code === 'ENOENT') throw new HttpError(404, 'File not found.');
          throw error;
        });
        if (!fileInfo.isFile() || fileInfo.size > MAX_FILE_BYTES) {
          throw new HttpError(fileInfo.isFile() ? 413 : 400, `Only regular text files up to ${MAX_FILE_BYTES} bytes can be opened.`);
        }
        const fileHandle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
          return sendJson(response, 200, {
            path: segments.join('/'),
            content: await fileHandle.readFile({ encoding: 'utf8' })
          });
        } finally {
          await fileHandle.close();
        }
      }

      if (url.pathname === '/api/files/download' && request.method === 'GET') {
        const segments = validateFilePath(url.searchParams.get('path'));
        const filePath = await assertNoSymlinkPath(filesDirectory, segments, { includeLast: false });
        const fileInfo = await lstat(filePath).catch((error) => {
          if (error.code === 'ENOENT') throw new HttpError(404, 'File not found.');
          throw error;
        });
        if (!fileInfo.isFile() || fileInfo.size > MAX_FILE_BYTES) {
          throw new HttpError(fileInfo.isFile() ? 413 : 400, `Only regular text files up to ${MAX_FILE_BYTES} bytes can be downloaded.`);
        }
        const fileHandle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
          const openedFile = await fileHandle.stat();
          if (!openedFile.isFile() || openedFile.size > MAX_FILE_BYTES) {
            throw new HttpError(openedFile.isFile() ? 413 : 400, `Only regular text files up to ${MAX_FILE_BYTES} bytes can be downloaded.`);
          }
          const content = await fileHandle.readFile();
          response.writeHead(200, {
            'Cache-Control': 'no-store',
            'Content-Disposition': `attachment; filename="${basename(segments.at(-1))}"`,
            'Content-Length': content.length,
            'Content-Type': 'text/plain; charset=utf-8'
          });
          return response.end(content);
        } finally {
          await fileHandle.close();
        }
      }

      if (url.pathname === '/api/files' && request.method === 'PUT') {
        const body = await readJson(request);
        const segments = validateFilePath(body.path);
        if (typeof body.content !== 'string') throw new HttpError(400, 'File content must be text.');
        if (Buffer.byteLength(body.content, 'utf8') > MAX_FILE_BYTES) {
          throw new HttpError(413, `Text files are limited to ${MAX_FILE_BYTES} bytes.`);
        }
        const filePath = await assertNoSymlinkPath(filesDirectory, segments, {
          createDirectories: true,
          includeLast: false
        });
        let isNew = false;
        try {
          const existing = await lstat(filePath);
          if (existing.isSymbolicLink() || !existing.isFile()) {
            throw new HttpError(400, 'Only regular files can be replaced.');
          }
        } catch (error) {
          if (error.code === 'ENOENT') isNew = true;
          else throw error;
        }
        const tempPath = join(dirname(filePath), `.${basename(filePath)}-${randomUUID()}.tmp`);
        const fileHandle = await open(tempPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
        try {
          await fileHandle.writeFile(body.content, 'utf8');
          await fileHandle.sync();
        } catch (error) {
          await fileHandle.close();
          await unlink(tempPath).catch(() => {});
          throw error;
        }
        await fileHandle.close();
        await rename(tempPath, filePath);
        return sendJson(response, isNew ? 201 : 200, { path: segments.join('/') });
      }

      if (url.pathname === '/api/files' && request.method === 'DELETE') {
        const segments = validateFilePath(url.searchParams.get('path'));
        const filePath = await assertNoSymlinkPath(filesDirectory, segments, { includeLast: false });
        const info = await lstat(filePath).catch((error) => {
          if (error.code === 'ENOENT') throw new HttpError(404, 'File not found.');
          throw error;
        });
        if (info.isSymbolicLink() || !info.isFile()) throw new HttpError(400, 'Only regular files can be deleted.');
        await unlink(filePath);
        response.writeHead(204, { 'Cache-Control': 'no-store' });
        return response.end();
      }

      if (url.pathname === '/api/backups' && request.method === 'GET') {
        const entries = await readdir(backupsDirectory, { withFileTypes: true });
        const backups = [];
        for (const entry of entries) {
          const match = entry.name.match(/^zeefasty-([0-9a-f-]{36})\.sqlite$/i);
          if (!match || !entry.isFile()) continue;
          const info = await lstat(join(backupsDirectory, entry.name));
          if (!info.isFile() || info.isSymbolicLink()) continue;
          backups.push({ id: match[1], size: info.size, createdAt: info.mtime.toISOString() });
        }
        backups.sort((first, second) => second.createdAt.localeCompare(first.createdAt));
        return sendJson(response, 200, { backups });
      }

      if (url.pathname === '/api/backups' && request.method === 'POST') {
        const id = randomUUID();
        const filePath = join(backupsDirectory, backupName(id));
        const temporaryPath = join(backupsDirectory, `.zeefasty-${id}.tmp`);
        try {
          database.exec(`VACUUM INTO '${temporaryPath.replaceAll("'", "''")}'`);
          chmodSync(temporaryPath, 0o600);
          await rename(temporaryPath, filePath);
        } catch (error) {
          await unlink(temporaryPath).catch(() => {});
          throw error;
        }
        const existing = [];
        for (const entry of await readdir(backupsDirectory, { withFileTypes: true })) {
          if (!/^zeefasty-[0-9a-f-]{36}\.sqlite$/i.test(entry.name) || !entry.isFile()) continue;
          const entryPath = join(backupsDirectory, entry.name);
          const entryInfo = await lstat(entryPath);
          if (entryInfo.isFile() && !entryInfo.isSymbolicLink()) {
            existing.push({ path: entryPath, modifiedAt: entryInfo.mtimeMs });
          }
        }
        existing.sort((first, second) => first.modifiedAt - second.modifiedAt);
        for (const expired of existing.slice(0, Math.max(0, existing.length - MAX_BACKUPS))) {
          await unlink(expired.path);
        }
        const info = await lstat(filePath);
        return sendJson(response, 201, { backup: { id, size: info.size, createdAt: info.mtime.toISOString() } });
      }

      const backupPath = url.pathname.match(/^\/api\/backups\/([0-9a-f-]{36})\/download$/i);
      if (backupPath && request.method === 'GET') {
        const filePath = join(backupsDirectory, backupName(backupPath[1]));
        const info = await lstat(filePath).catch((error) => {
          if (error.code === 'ENOENT') throw new HttpError(404, 'Backup not found.');
          throw error;
        });
        if (!info.isFile() || info.isSymbolicLink()) throw new HttpError(404, 'Backup not found.');
        const snapshot = await readFile(filePath);
        response.writeHead(200, {
          'Cache-Control': 'no-store',
          'Content-Disposition': `attachment; filename="${backupName(backupPath[1])}"`,
          'Content-Length': snapshot.length,
          'Content-Type': 'application/vnd.sqlite3'
        });
        return response.end(snapshot);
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

      const duplicateSitePath = url.pathname.match(/^\/api\/sites\/([0-9a-f-]{36})\/duplicate$/i);
      if (duplicateSitePath && request.method === 'POST') {
        const source = database.prepare('SELECT * FROM sites WHERE id = ?').get(duplicateSitePath[1]);
        if (!source) throw new HttpError(404, 'Website draft not found.');
        const body = await readJson(request);
        const site = validateSite({ ...body, html: source.html });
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

      if (sitePath && request.method === 'PUT') {
        const existing = database.prepare('SELECT * FROM sites WHERE id = ?').get(sitePath[1]);
        if (!existing) throw new HttpError(404, 'Website draft not found.');
        const site = validateSite({ ...existing, ...await readJson(request) });
        const status = site.html ? 'ai-draft' : 'draft';
        try {
          database.prepare(`
            UPDATE sites SET name = ?, domain = ?, html = ?, status = ? WHERE id = ?
          `).run(site.name, site.domain, site.html, status, sitePath[1]);
        } catch (error) {
          if (error.code === 'ERR_SQLITE_ERROR' && error.message.includes('UNIQUE constraint failed')) {
            throw new HttpError(409, 'That domain is already in your site list.');
          }
          throw error;
        }
        return sendJson(response, 200, {
          site: siteSummary({ ...existing, ...site, status })
        });
      }

      const siteDownloadPath = url.pathname.match(/^\/api\/sites\/([0-9a-f-]{36})\/download$/i);
      if (siteDownloadPath && request.method === 'GET') {
        const site = database.prepare('SELECT id, html FROM sites WHERE id = ?').get(siteDownloadPath[1]);
        if (!site) throw new HttpError(404, 'Website draft not found.');
        if (!site.html) throw new HttpError(409, 'This draft has no HTML to download.');
        const filename = `zeefasty-${site.id}.html`;
        response.writeHead(200, {
          'Cache-Control': 'no-store',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Content-Length': Buffer.byteLength(site.html),
          'Content-Type': 'text/html; charset=utf-8'
        });
        return response.end(site.html);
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
        const result = await generateWithOllama(
          normalizedOllamaUrl,
          ollamaModel,
          'Create a polished, responsive, accessible static website from the user brief. Return only a complete HTML document. Use inline CSS, no external dependencies, no tracking, no credential or payment collection, no scripts, and no impersonation of real third-party services. Keep the output under 180000 characters.',
          prompt
        );
        return sendJson(response, 200, result);
      }

      if (url.pathname === '/api/ai/edit' && request.method === 'POST') {
        const body = await readJson(request);
        if (typeof body.siteId !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.siteId)) {
          throw new HttpError(400, 'Select one of your saved website drafts to edit.');
        }
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        if (!prompt || prompt.length > MAX_PROMPT_CHARS) {
          throw new HttpError(400, `Change request must be 1–${MAX_PROMPT_CHARS} characters.`);
        }
        const source = database.prepare('SELECT html FROM sites WHERE id = ?').get(body.siteId);
        if (!source) throw new HttpError(404, 'Website draft not found.');
        if (!source.html) throw new HttpError(409, 'This draft has no HTML to edit.');
        const result = await generateWithOllama(
          normalizedOllamaUrl,
          ollamaModel,
          'Edit only the user-provided HTML draft according to the requested changes. Return one complete HTML document. Keep the existing purpose and content unless asked otherwise. Use inline CSS, no external dependencies, tracking, credential or payment collection, scripts, or third-party impersonation. Do not fetch or reproduce unrelated websites. Keep output under 180000 characters.',
          `Requested changes:\n${prompt}\n\nExisting saved HTML draft:\n${source.html}`
        );
        return sendJson(response, 200, result);
      }

      const staticFiles = new Map([
        ['/', ['index.html', 'text/html; charset=utf-8']],
        ['/index.html', ['index.html', 'text/html; charset=utf-8']],
        ['/hosting.html', ['hosting.html', 'text/html; charset=utf-8']],
        ['/favicon.svg', ['favicon.svg', 'image/svg+xml']]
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
