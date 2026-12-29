import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { home } from './config.js';
import { createPanel } from './panel.js';
import { idSchema, replySchema, planSchema } from './plan.js';
import { scrub } from './process.js';

const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('start'), plan: planSchema }),
  ...['cancel', 'retry', 'finish'].map((name) => z.strictObject({ action: z.literal(name), id: idSchema })),
  z.strictObject({ action: z.literal('approve'), id: idSchema, requestId: idSchema, allow: z.boolean() }),
  z.strictObject({ action: z.literal('reply'), id: idSchema, prompt: replySchema }),
  z.strictObject({ action: z.literal('panel') }),
]);

export function message(e) {
  if (e instanceof z.ZodError) {
    const issue = e.issues[0];
    return '输入不符合要求 · ' + issue.path.join('.') + ' · ' + issue.message;
  }
  return scrub(e.message || '操作失败', 550);
}

async function action(engine, panel, req) {
  let size = 0;
  const chunks = [];
  for await (const buf of req) {
    if ((size += buf.length) > 512 * 1024) throw new Error('任务描述过长');
    chunks.push(buf);
  }
  const data = command.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  const { id } = data;
  switch (data.action) {
    case 'start':
      return { id: await engine.start(data.plan) };
    case 'approve':
      engine.approve(id, data.requestId, data.allow);
      break;
    case 'reply':
      engine.reply(id, data.prompt);
      break;
    case 'finish':
      engine.reply(id, null);
      break;
    case 'cancel':
      engine.cancel(id);
      break;
    case 'retry':
      engine.retry(id);
      break;
    case 'panel':
      return { url: await panel.open() };
  }
  return { id };
}

const headers = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
};

export async function web(engine) {
  const panel = createPanel({ directory: engine.config.panelDirectory, snapshot: () => engine.snapshot() });
  const files = new Map(
    [
      ['', 'text/html'],
      ['app.js', 'text/javascript'],
      ['style.css', 'text/css'],
    ].map(([file, type]) => [
      file,
      [type + '; charset=utf-8', readFileSync(join(home, 'public', file || 'index.html'))],
    ])
  );
  const prefix = '/' + randomBytes(24).toString('base64url') + '/';
  const clients = new Set();
  let host, origin, changed;
  const notify = () => {
    if (!changed && clients.size)
      changed = setTimeout(() => {
        changed = undefined;
        for (const res of clients) if (!res.writableNeedDrain) res.write('data: ' + engine.version + '\n\n');
      }, 120);
  };
  const server = createServer({ requestTimeout: 12000, headersTimeout: 8000 }, async (req, res) => {
    const send = (status, type, body) => {
      res.writeHead(status, { ...headers, 'Content-Type': type });
      res.end(body);
    };
    const json = (status, body) => send(status, 'application/json; charset=utf-8', JSON.stringify(body));
    const reject = () => send(404, 'text/plain', 'Not found');
    const h = req.headers;
    if (
      !origin ||
      h.host !== host ||
      (h.origin !== undefined && h.origin !== origin) ||
      !req.url.startsWith(prefix)
    )
      return reject();
    const route = req.url.slice(prefix.length);
    if (req.method === 'GET' && files.has(route)) return send(200, ...files.get(route));
    if (req.method === 'GET' && route === 'events') {
      if (clients.size >= 20) return send(429, 'text/plain', 'Too many live views');
      res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8' });
      clients.add(res);
      res.on('close', () => clients.delete(res));
      res.write('retry: 2000\ndata: ' + engine.version + '\n\n');
      return;
    }
    if (h['x-bridge'] !== '1') return reject();
    if (req.method === 'GET' && route === 'state') {
      const tag = '"v' + engine.version + '"';
      res.setHeader('ETag', tag);
      if (h['if-none-match'] === tag) return send(304, 'application/json', '');
      return json(200, { ...engine.snapshot(), panel: panel.available });
    }
    if (
      req.method !== 'POST' ||
      route !== 'action' ||
      h.origin !== origin ||
      h['content-type']?.split(';')[0].trim() !== 'application/json'
    )
      return reject();
    try {
      json(200, await action(engine, panel, req));
    } catch (e) {
      json(400, { error: message(e) });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  host = '127.0.0.1:' + server.address().port;
  origin = 'http://' + host;
  engine.on('change', notify);
  return {
    url: origin + prefix,
    panel,
    async close() {
      engine.off('change', notify);
      clearTimeout(changed);
      for (const c of clients) c.end();
      await Promise.all([
        panel.close(),
        new Promise((resolve) => {
          server.close(resolve);
          server.closeAllConnections();
        }),
      ]);
    },
  };
}
