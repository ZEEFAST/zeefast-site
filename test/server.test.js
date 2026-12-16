import assert from 'node:assert/strict';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { createApp } from '../server.js';

let app;
let ollama;
let baseUrl;
let ollamaUrl;
let tempDirectory;

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

function getWithHost(url, host) {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      hostname: target.hostname,
      port: target.port,
      path: target.pathname,
      headers: { Host: host }
    }, (response) => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
    });
    request.once('error', reject);
    request.end();
  });
}

before(async () => {
  tempDirectory = mkdtempSync(join(tmpdir(), 'zeefasty-test-'));
  ollama = createHttpServer((request, response) => {
    if (request.url === '/api/tags') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ models: [{ name: 'qwen2.5-coder:3b' }] }));
      return;
    }
    if (request.url === '/api/chat') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ message: { content: '<!doctype html><html><body><h1>Generated page</h1></body></html>' } }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  ollamaUrl = await listen(ollama);
  app = createApp({
    dbPath: join(tempDirectory, 'test.sqlite'),
    ollamaUrl,
    ollamaModel: 'qwen2.5-coder:3b'
  });
  baseUrl = await listen(app);
});

after(async () => {
  await close(app);
  await close(ollama);
  rmSync(tempDirectory, { recursive: true, force: true });
});

test('serves the panel and reports local health', async () => {
  const [pageResponse, healthResponse, faviconResponse] = await Promise.all([
    fetch(`${baseUrl}/hosting.html`),
    fetch(`${baseUrl}/api/health`),
    fetch(`${baseUrl}/favicon.svg`)
  ]);
  assert.equal(pageResponse.status, 200);
  assert.match(await pageResponse.text(), /ZEEFASTY Cloud/);
  assert.equal(faviconResponse.status, 200);
  assert.match(faviconResponse.headers.get('content-type'), /image\/svg\+xml/);
  assert.deepEqual(await healthResponse.json(), {
    ok: true,
    storage: 'sqlite',
    localOnly: true,
    publicHostConfigured: false
  });
});

test('requires JSON request bodies and rejects non-local Host headers', async () => {
  const wrongContentType = await fetch(`${baseUrl}/api/sites`, {
    method: 'POST',
    body: 'name=bad'
  });
  assert.equal(wrongContentType.status, 415);

  assert.equal(await getWithHost(`${baseUrl}/api/health`, 'example.com'), 403);
});

test('limits request size and accepts saved pages larger than 64 KiB', async () => {
  const oversized = await fetch(`${baseUrl}/api/sites`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Too large',
      domain: 'large.example',
      html: '<html>' + 'a'.repeat(300_000) + '</html>'
    })
  });
  assert.equal(oversized.status, 413);

  const html = '<!doctype html><html><body>' + 'a'.repeat(70_000) + '</body></html>';
  const saved = await fetch(`${baseUrl}/api/sites`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Large draft', domain: 'large.example', html })
  });
  assert.equal(saved.status, 201);
  const { site } = await saved.json();
  await fetch(`${baseUrl}/api/sites/${site.id}`, { method: 'DELETE' });
});

test('creates, lists, reads, and deletes website drafts', async () => {
  const createResponse = await fetch(`${baseUrl}/api/sites`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Personal page',
      domain: 'personal.example',
      html: '<!doctype html><html><body>Draft</body></html>'
    })
  });
  assert.equal(createResponse.status, 201);
  const { site } = await createResponse.json();
  assert.equal(site.status, 'ai-draft');

  const listResponse = await fetch(`${baseUrl}/api/sites`);
  assert.equal((await listResponse.json()).sites[0].id, site.id);

  const readResponse = await fetch(`${baseUrl}/api/sites/${site.id}`);
  assert.match((await readResponse.json()).site.html, /Draft/);

  const deleteResponse = await fetch(`${baseUrl}/api/sites/${site.id}`, { method: 'DELETE' });
  assert.equal(deleteResponse.status, 204);
  assert.deepEqual((await (await fetch(`${baseUrl}/api/sites`)).json()).sites, []);
});

test('duplicates saved drafts, applies local AI edits, updates, and exports HTML', async () => {
  const create = await fetch(`${baseUrl}/api/sites`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Owned portfolio',
      domain: 'owned-portfolio.example',
      html: '<!doctype html><html><body><h1>Original</h1></body></html>'
    })
  });
  assert.equal(create.status, 201);
  const { site: source } = await create.json();

  const duplicateResponse = await fetch(`${baseUrl}/api/sites/${source.id}/duplicate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Portfolio copy', domain: 'portfolio-copy.example' })
  });
  assert.equal(duplicateResponse.status, 201);
  const { site: duplicate } = await duplicateResponse.json();
  assert.notEqual(duplicate.id, source.id);
  assert.equal(duplicate.status, 'ai-draft');
  const duplicateRead = await fetch(`${baseUrl}/api/sites/${duplicate.id}`);
  assert.match((await duplicateRead.json()).site.html, /Original/);

  const missingEdit = await fetch(`${baseUrl}/api/ai/edit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ siteId: '00000000-0000-0000-0000-000000000000', prompt: 'Change the heading.' })
  });
  assert.equal(missingEdit.status, 404);

  const editResponse = await fetch(`${baseUrl}/api/ai/edit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ siteId: source.id, prompt: 'Change the page heading.' })
  });
  assert.equal(editResponse.status, 200);
  const edited = await editResponse.json();
  assert.match(edited.html, /Generated page/);
  const beforeSave = await fetch(`${baseUrl}/api/sites/${source.id}`);
  assert.match((await beforeSave.json()).site.html, /Original/);

  const updateResponse = await fetch(`${baseUrl}/api/sites/${source.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ html: edited.html })
  });
  assert.equal(updateResponse.status, 200);
  assert.equal((await updateResponse.json()).site.status, 'ai-draft');

  const download = await fetch(`${baseUrl}/api/sites/${source.id}/download`);
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition'), /attachment; filename="zeefasty-[0-9a-f-]+\.html"/);
  assert.match(await download.text(), /Generated page/);

  await Promise.all([
    fetch(`${baseUrl}/api/sites/${source.id}`, { method: 'DELETE' }),
    fetch(`${baseUrl}/api/sites/${duplicate.id}`, { method: 'DELETE' })
  ]);
});

test('manages text files under the isolated data directory', async () => {
  assert.equal(statSync(join(tempDirectory, 'files')).mode & 0o777, 0o700);
  const create = await fetch(`${baseUrl}/api/files`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: 'public/index.html', content: '<h1>Hello</h1>' })
  });
  assert.equal(create.status, 201);
  assert.equal(statSync(join(tempDirectory, 'files', 'public', 'index.html')).mode & 0o777, 0o600);

  const root = await (await fetch(`${baseUrl}/api/files`)).json();
  assert.equal(root.files[0].path, 'public');
  assert.equal(root.files[0].type, 'directory');

  const read = await fetch(`${baseUrl}/api/files/content?path=public%2Findex.html`);
  assert.deepEqual(await read.json(), { path: 'public/index.html', content: '<h1>Hello</h1>' });

  const download = await fetch(`${baseUrl}/api/files/download?path=public%2Findex.html`);
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-type'), /text\/plain/);
  assert.match(download.headers.get('content-disposition'), /filename="index\.html"/);
  assert.equal(await download.text(), '<h1>Hello</h1>');

  const update = await fetch(`${baseUrl}/api/files`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: 'public/index.html', content: '<h1>Updated</h1>' })
  });
  assert.equal(update.status, 200);

  const remove = await fetch(`${baseUrl}/api/files?path=public%2Findex.html`, { method: 'DELETE' });
  assert.equal(remove.status, 204);
  const folder = await (await fetch(`${baseUrl}/api/files?path=public`)).json();
  assert.deepEqual(folder.files, []);
});

test('rejects file traversal, hidden paths, oversized files, and symlinks', async () => {
  for (const path of ['../outside.txt', '.secret', 'folder/../../outside.txt']) {
    const response = await fetch(`${baseUrl}/api/files`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, content: 'nope' })
    });
    assert.equal(response.status, 400, path);
  }

  const oversized = await fetch(`${baseUrl}/api/files`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: 'too-big.txt', content: 'x'.repeat(200 * 1024 + 1) })
  });
  assert.equal(oversized.status, 413);

  const outsidePath = join(tempDirectory, 'outside.txt');
  writeFileSync(outsidePath, 'private');
  symlinkSync(outsidePath, join(tempDirectory, 'files', 'leak.txt'));
  const symlinkRead = await fetch(`${baseUrl}/api/files/content?path=leak.txt`);
  assert.equal(symlinkRead.status, 400);
  const symlinkDownload = await fetch(`${baseUrl}/api/files/download?path=leak.txt`);
  assert.equal(symlinkDownload.status, 400);
});

test('creates downloadable SQLite snapshots of the saved site drafts', async () => {
  assert.equal(statSync(join(tempDirectory, 'test.sqlite')).mode & 0o777, 0o600);
  const siteResponse = await fetch(`${baseUrl}/api/sites`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Backup site', domain: 'backup.example' })
  });
  assert.equal(siteResponse.status, 201);

  let latestBackup;
  for (let index = 0; index < 11; index += 1) {
    const create = await fetch(`${baseUrl}/api/backups`, { method: 'POST' });
    assert.equal(create.status, 201);
    latestBackup = (await create.json()).backup;
  }

  const list = await (await fetch(`${baseUrl}/api/backups`)).json();
  assert.equal(list.backups.length, 10);
  assert.equal(list.backups[0].id, latestBackup.id);
  assert.equal(statSync(join(tempDirectory, 'backups', `zeefasty-${latestBackup.id}.sqlite`)).mode & 0o777, 0o600);

  const download = await fetch(`${baseUrl}/api/backups/${latestBackup.id}/download`);
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-type'), /sqlite3/);
  const snapshotPath = join(tempDirectory, 'downloaded.sqlite');
  writeFileSync(snapshotPath, Buffer.from(await download.arrayBuffer()), { mode: 0o600 });
  const snapshot = new DatabaseSync(snapshotPath);
  assert.equal(snapshot.prepare('SELECT name FROM sites WHERE domain = ?').get('backup.example').name, 'Backup site');
  snapshot.close();
});

test('refuses symlinked file and backup workspace roots', () => {
  const linkedData = join(tempDirectory, 'linked-data');
  symlinkSync(tempDirectory, linkedData, 'dir');
  assert.throws(() => createApp({
    dbPath: join(linkedData, 'database.sqlite'),
    ollamaUrl: ''
  }), /Data path must be a real directory/);
});

test('refuses Ollama endpoints outside loopback', () => {
  assert.throws(() => createApp({
    dbPath: join(tempDirectory, 'invalid.sqlite'),
    ollamaUrl: 'https://example.com'
  }), /must point to a service on this device/);
});

test('allows only a configured public proxy hostname and validates it', async () => {
  const publicApp = createApp({
    dbPath: join(tempDirectory, 'public-host.sqlite'),
    ollamaUrl: '',
    publicHost: 'panel.example.com'
  });
  const publicUrl = await listen(publicApp);
  try {
    assert.equal(await getWithHost(`${publicUrl}/api/health`, 'panel.example.com'), 200);
    assert.equal(await getWithHost(`${publicUrl}/api/health`, 'attacker.example.com'), 403);
    const health = await fetch(`${publicUrl}/api/health`, { headers: { Host: 'panel.example.com' } });
    assert.deepEqual(await health.json(), {
      ok: true,
      storage: 'sqlite',
      localOnly: false,
      publicHostConfigured: true
    });
  } finally {
    await close(publicApp);
  }

  assert.throws(() => createApp({
    dbPath: join(tempDirectory, 'invalid-host.sqlite'),
    ollamaUrl: '',
    publicHost: 'https://panel.example.com'
  }), /PUBLIC_HOST must be a hostname only/);
});

test('rejects invalid and duplicate domains', async () => {
  const invalidHtml = await fetch(`${baseUrl}/api/sites`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Invalid HTML', domain: 'invalid-html.example', html: 12 })
  });
  assert.equal(invalidHtml.status, 400);

  const invalid = await fetch(`${baseUrl}/api/sites`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Bad domain', domain: 'not a domain' })
  });
  assert.equal(invalid.status, 400);

  const body = JSON.stringify({ name: 'Unique site', domain: 'unique.example' });
  const first = await fetch(`${baseUrl}/api/sites`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body
  });
  assert.equal(first.status, 201);
  const duplicate = await fetch(`${baseUrl}/api/sites`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Duplicate', domain: 'UNIQUE.example' })
  });
  assert.equal(duplicate.status, 409);
});

test('reports local Ollama and generates a complete HTML draft', async () => {
  const statusResponse = await fetch(`${baseUrl}/api/ai/status`);
  const status = await statusResponse.json();
  assert.equal(status.available, true);

  const generateResponse = await fetch(`${baseUrl}/api/ai/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'A simple personal portfolio page' })
  });
  assert.equal(generateResponse.status, 200);
  const generated = await generateResponse.json();
  assert.match(generated.html, /Generated page/);
  assert.equal(generated.model, 'qwen2.5-coder:3b');
});
