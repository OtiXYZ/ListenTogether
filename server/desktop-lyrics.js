import { spawn } from 'node:child_process';
import { randomBytes, hash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const executable = fileURLToPath(new URL('../.local/desktop-lyrics', import.meta.url));
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

// Never use a proxy's assertion of locality. Only an explicitly enabled,
// loopback-bound player can create a child. The panel has no listening port.
export function allowsDesktopLyrics(request, address) {
  const { headers, socket } = request;
  const origin = 'http://127.0.0.1:' + address?.port;
  return address?.address === '127.0.0.1' && socket.remoteAddress === '127.0.0.1'
    && request.method === 'POST' && headers.host === origin.slice(7)
    && headers.origin === origin && headers['sec-fetch-site'] === 'same-origin'
    && headers['content-type'] === 'application/json' && Boolean(headers.cookie)
    && !Object.keys(headers).some(key => key.startsWith('x-forwarded-') || ['forwarded', 'x-real-ip'].includes(key));
}

export function validFrame(frame) {
  return frame && typeof frame.text === 'string' && frame.text.length <= 1024
    && typeof frame.translation === 'string' && frame.translation.length <= 1024
    && Number.isInteger(frame.highlight) && frame.highlight >= 0 && frame.highlight <= frame.text.length
    && Number.isInteger(frame.size) && frame.size >= 18 && frame.size <= 52
    && typeof frame.color === 'string' && /^#[0-9a-f]{6}$/i.test(frame.color)
    && ['pinned', 'locked', 'pass'].every(key => typeof frame[key] === 'boolean')
    && Object.keys(frame).length === 8;
}

export function createDesktopLyrics(launch = () => spawn(executable, [], { stdio: ['pipe', 'pipe', 'ignore'], env: {} })) {
  let active;
  function close() {
    if (!active) return;
    clearTimeout(active.expiry);
    active.child.stdin.end();
    active = null;
  }

  async function handle(request, readBody, authenticate) {
    const owner = hash('sha256', request.headers.cookie);
    const token = request.headers['x-desktop-lyrics'];
    if (token === 'open') {
      try { if (String(await readBody(request, 64)) !== '{}') return json({}, 400); }
      catch { return json({}, 400); }
      if (active) return json({}, 409);
      if (!await authenticate()) return json({}, 401);
      if (active) return json({}, 409);
      const child = launch();
      const session = { child, owner, token: randomBytes(32).toString('hex') };
      active = session;
      const disconnected = () => { if (active === session) close(); };
      child.once('exit', disconnected);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', value => {
        for (const event of value.trim().split('\n')) {
          if (event === 'lock' || event === 'unlock') session.locked = event === 'lock';
        }
      });
      child.stdin.on('error', disconnected);
      const started = await new Promise(resolve => {
        child.once('spawn', () => resolve(true));
        child.once('error', () => { disconnected(); resolve(false); });
      });
      if (!started || active !== session) return json({}, 503);
      session.expiry = setTimeout(disconnected, 10000);
      return json({ token: session.token });
    }
    if (!active || active.owner !== owner || token !== active.token) return json({}, 403);
    const session = active;
    let frame;
    try { frame = JSON.parse(await readBody(request, 16384)); }
    catch { return json({}, 400); }
    if (session !== active) return json({}, 410);
    if (frame?.close === true) {
      close();
      return json({});
    }
    if (!validFrame(frame)) return json({}, 400);
    if (session.child.stdin.writableNeedDrain) return json({}, 503);
    session.expiry.refresh();
    const locked = session.locked;
    delete session.locked;
    if (locked !== undefined) frame.locked = locked;
    session.child.stdin.write(JSON.stringify(frame) + '\n');
    return json({ locked });
  }
  return { handle, close };
}
