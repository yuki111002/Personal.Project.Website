import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;

try { process.loadEnvFile(path.join(ROOT, '.env.local')); } catch {}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

const apiHandlers = {
  '/api/chat': () => import('./api/chat.js'),
  '/api/parse-date': () => import('./api/parse-date.js'),
  '/api/reviews': () => import('./api/reviews.js'),
  '/api/reservations': () => import('./api/reservations.js'),
};

function readRawBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (apiHandlers[urlPath]) {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
        req.body = await readRawBody(req);
      }
      const mod = await apiHandlers[urlPath]();
      await mod.default(req, res);
    } catch (error) {
      console.error(`[dev-server] ${urlPath} failed:`, error);
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ success: false, message: 'Local API server error.' }));
    }
    return;
  }

  let decodedRel;
  try {
    decodedRel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath.replace(/^\/+/, ''));
  } catch {
    res.statusCode = 400;
    res.end('Bad request');
    return;
  }

  const segments = decodedRel.split(/[\\/]/).filter(Boolean);
  if (segments.some((seg) => seg.startsWith('.')) || segments[0]?.toLowerCase() === 'api') {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }

  const filePath = path.resolve(ROOT, decodedRel);
  if (
    !filePath.startsWith(ROOT + path.sep) ||
    !fs.existsSync(filePath) ||
    fs.statSync(filePath).isDirectory()
  ) {
    res.statusCode = 404;
    res.end('Not found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Igbobolo dev server running at http://127.0.0.1:${PORT}`);
});
