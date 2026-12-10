import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const host = '127.0.0.1';
const port = Number(process.env['FMR_HOST_PORT'] ?? 4173);
const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
]);

const server = createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD' }).end();

    return;
  }

  let pathname;

  try {
    pathname = decodeURIComponent(new URL(request.url ?? '/', `http://${host}:${port}`).pathname);
  } catch {
    response.writeHead(400).end('Bad request');

    return;
  }

  const candidate = resolve(root, `.${pathname}`);

  if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) {
    response.writeHead(403).end('Forbidden');

    return;
  }

  try {
    const body = await readFile(candidate);

    response.writeHead(200, {
      'content-type': contentTypes.get(extname(candidate)) ?? 'application/octet-stream',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  } catch {
    response.writeHead(404).end('Not found');
  }
});

server.listen(port, host, () => {
  process.stdout.write(
    `FMR browser host listening on http://${host}:${port}/examples/browser-host/\n`,
  );
});

function close() {
  server.close(() => process.exit(0));
}

process.once('SIGINT', close);
process.once('SIGTERM', close);
