// Temporary (#618): serve the built fixture on 8618 and append each page
// beacon to <out>/page.jsonl.
//   node server.mjs <dist> <out>
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const dist = path.resolve(process.argv[2]);
const out = path.resolve(process.argv[3]);
fs.mkdirSync(out, { recursive: true });
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1:8618');
  if (url.pathname === '/log' && request.method === 'POST') {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      fs.appendFileSync(path.join(out, 'page.jsonl'), `${body.trim()}\n`);
      response.writeHead(204).end();
    });
    return;
  }
  let file = path.resolve(dist, `.${decodeURIComponent(url.pathname)}`);
  if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html');
  response.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(response);
}).listen(8618, '127.0.0.1', () => console.log('fixture on 8618'));
