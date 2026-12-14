// Local preview server for the static site. Node built-ins only, no install needed.
// Usage: node scripts/serve.mjs  -> http://localhost:5173
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PORT = 5173;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

const server = createServer(async (req, res) => {
  const send = (code, body = `${code}`) => {
    res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  // Only our own origins: blocks DNS rebinding from other hostnames that resolve to 127.0.0.1.
  if (req.headers.host !== `localhost:${PORT}` && req.headers.host !== `127.0.0.1:${PORT}`) return send(421);
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(405);
  let path;
  try {
    path = decodeURIComponent(req.url.split(/[?#]/)[0]);
  } catch {
    return send(400);
  }
  if (path.includes('\0')) return send(400);
  // Refuse any dot-led segment (..\, ../, .git, .env) before URL normalisation can hide it.
  if (path.includes('\\') || path.split('/').some((seg) => seg.startsWith('.'))) return send(403);
  try {
    const file = resolve(ROOT, '.' + (path.endsWith('/') ? `${path}index.html` : path));
    if (file !== ROOT && !file.startsWith(ROOT + sep)) return send(403);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) return send(404);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : await readFile(file));
  } catch {
    send(500);
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Serving ${ROOT} at http://localhost:${PORT} (Ctrl+C to stop)`);
});
