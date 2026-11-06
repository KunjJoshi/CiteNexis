// Serves the demo e-filing page at http://localhost:8080 for trying the extension.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const page = fileURLToPath(new URL('./mock-portal.html', import.meta.url));
const port = Number(process.env.PORT) || 8080;

createServer(async (req, res) => {
  if (req.url !== '/' && req.url !== '/index.html') {
    res.writeHead(404).end('Not found');
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(await readFile(page));
}).listen(port, '127.0.0.1', () => {
  console.log(`Demo e-filing page: http://localhost:${port}`);
});
