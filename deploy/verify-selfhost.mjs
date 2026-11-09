#!/usr/bin/env node
/** Read-only HTTP checks; never logs in, creates QR codes, or changes the room. */
const args = process.argv.slice(2);
const allowHTTP = args.includes('--allow-http');
const raw = args.find(value => !value.startsWith('--')) || 'https://otisuki.xyz/music/';
const base = new URL(raw.endsWith('/') ? raw : `${raw}/`);
if (base.username || base.password || base.search || base.hash || (base.protocol !== 'https:' && !(allowHTTP && base.protocol === 'http:'))) throw new Error('Use an HTTPS application base URL; --allow-http is for local checks.');
const results = [];
const visited = new Set();

function withinBase(value, from = base) {
  const url = new URL(value, from);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || url.username || url.password) throw new Error(`Asset escapes the application prefix: ${url.pathname}`);
  return url;
}

async function get(value) {
  let url = withinBase(value);
  for (let hop = 0; hop <= 3; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(url, { redirect: 'manual', signal: controller.signal, headers: { Accept: '*/*' } });
      if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
        response.body?.cancel?.().catch(() => {});
        if (hop === 3) throw new Error('Too many redirects');
        url = withinBase(response.headers.get('location'), url);
        continue;
      }
      const body = await response.text();
      if (body.length > 2 * 1024 * 1024) throw new Error(`Unexpectedly large response: ${url.pathname}`);
      return { url, response, body };
    } finally { clearTimeout(timer); }
  }
}

async function asset(url, expected) {
  const key = url.href;
  if (visited.has(key)) return;
  if (visited.size >= 50) throw new Error('Unexpected asset graph size');
  visited.add(key);
  const result = await get(url);
  const type = result.response.headers.get('content-type') || '';
  if (result.response.status !== 200 || !expected.test(type)) throw new Error(`Wrong asset response: ${url.pathname} (${result.response.status}, ${type})`);
  results.push({ path: url.pathname, status: 200 });
  if (/javascript/.test(type)) {
    const imports = [
      ...[...result.body.matchAll(/^\s*import\s+(?:[^'"\n]+?\s+from\s*)?['"]([^'"]+)['"]/gm)].map(match => match[1]),
      ...[...result.body.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map(match => match[1]),
    ];
    for (const dependency of imports) await asset(withinBase(dependency, result.url), /(?:java|ecma)script/i);
  }
}

try {
  const page = await get(base);
  if (page.response.status !== 200 || !/text\/html/i.test(page.response.headers.get('content-type') || '') || !/id=["']app["']/.test(page.body)) throw new Error('Application entry did not return its HTML');
  results.push({ path: base.pathname, status: 200 });
  const tags = [...page.body.matchAll(/<(?:script|link)\b[^>]*>/gi)].map(match => match[0]);
  let scripts = 0, styles = 0;
  for (const tag of tags) {
    const value = /\b(?:src|href)=["']([^"']+)["']/i.exec(tag)?.[1];
    if (!value) continue;
    const url = withinBase(value, page.url);
    if (/^<script/i.test(tag)) { scripts++; await asset(url, /(?:java|ecma)script/i); }
    else if (/\brel=["']stylesheet["']/i.test(tag)) { styles++; await asset(url, /text\/css/i); }
  }
  if (!scripts || !styles) throw new Error('Missing application scripts/styles');
  const session = await get(new URL('api/session', base));
  let sessionData;
  try { sessionData = JSON.parse(session.body); } catch { throw new Error('Session endpoint returned non-JSON'); }
  if (session.response.status !== 200 || sessionData.user !== null || !Array.isArray(sessionData.whitelist)) throw new Error('Anonymous session endpoint is unhealthy');
  results.push({ path: session.url.pathname, status: 200 });
  for (const path of ['api/bootstrap', 'api/room/events']) {
    const result = await get(new URL(path, base));
    if (result.response.status !== 401 || !/application\/json/i.test(result.response.headers.get('content-type') || '')) throw new Error(`Unauthenticated endpoint was not gated: ${path}`);
    results.push({ path: result.url.pathname, status: 401 });
  }
  for (const path of ['.env', '.local/tongpin.sqlite', 'server/account-vault.js', 'drizzle/0000_wooden_mastermind.sql']) {
    const result = await get(new URL(path, base));
    if (![403, 404].includes(result.response.status)) throw new Error(`Private path may be exposed: ${path} (${result.response.status})`);
    results.push({ path: result.url.pathname, status: result.response.status });
  }
  console.log(JSON.stringify({ ok: true, base: base.href, checks: results.length, results }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ ok: false, base: base.href, completed: results.length, error: error.message }));
  process.exitCode = 1;
}
