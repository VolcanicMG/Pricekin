import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const entrypoint = path.join(root, 'deploy/searxng/entrypoint.sh');

describe('deploy/searxng/entrypoint.sh (review L4/L5)', () => {
  it('refuses to start when the generated key is not 64 hex characters', () => {
    const bin = mkdtempSync(path.join(tmpdir(), 'pk-sx-'));
    // a broken `od` yields a non-hex key
    writeFileSync(path.join(bin, 'od'), '#!/bin/sh\necho "zz zz"\n');
    chmodSync(path.join(bin, 'od'), 0o755);
    const r = spawnSync('sh', [entrypoint], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/refusing to start/);
  });

  it('a good key gets past validation to the image entrypoint (absent here, so exec fails with 127)', () => {
    const r = spawnSync('sh', [entrypoint], { env: process.env, encoding: 'utf8' });
    expect(r.stderr).not.toMatch(/refusing to start/);
    expect(r.status).toBe(127);
  });

  it('keeps the key in memory only: no volume, runs as the searxng uid', () => {
    const c = readFileSync(path.join(root, 'deploy/searxng/compose.yml'), 'utf8');
    expect(c).not.toMatch(/^volumes:/m);
    expect(c).toMatch(/user: "977:977"/);
    expect(c).toMatch(/- \/etc\/searxng$/m);
  });
});

describe('docker-compose.yml (review: opt-in profile; v0.21: SearXNG env for app + worker only)', () => {
  const c = readFileSync(path.join(root, 'docker-compose.yml'), 'utf8');
  const service = (name: string) => c.slice(c.indexOf(`\n  ${name}:\n`), c.indexOf('\n\n', c.indexOf(`\n  ${name}:\n`)));
  it('searxng is behind the `search` profile and the worker tolerates its absence', () => {
    expect(service('searxng')).toMatch(/profiles: \[search\]/);
    expect(service('worker')).toMatch(/searxng: \{ condition: service_healthy, required: false \}/);
  });
  it('v0.21: .env.search (SEARXNG_URL/SEARXNG_TOKEN) reaches the app and worker, never .env.app or other services', () => {
    expect(service('worker')).toMatch(/\.env\.search/);
    expect(service('app')).toMatch(/\.env\.search/);
    for (const s of ['db', 'migrate', 'nginx', 'searxng']) expect(service(s)).not.toMatch(/\.env\.search|SEARXNG_TOKEN/);
    expect(readFileSync(path.join(root, '.env.app.example'), 'utf8')).not.toMatch(/SEARXNG/);
    expect(readFileSync(path.join(root, '.env.search.example'), 'utf8')).toMatch(/^SEARXNG_URL=$/m);
  });
  it('v0.21: search_net (internal) joins app, worker and searxng only', () => {
    expect(c).toMatch(/search_net: \{ internal: true \}/);
    for (const s of ['app', 'worker', 'searxng']) expect(service(s)).toMatch(/networks: \[[^\]]*search_net/);
    for (const s of ['db', 'migrate', 'nginx']) expect(service(s)).not.toMatch(/search_net/);
  });
  it('the config is valid without and with the profile (when docker is available)', () => {
    try {
      execFileSync('docker', ['compose', 'version'], { stdio: 'ignore' });
    } catch {
      return;
    }
    execFileSync('docker', ['compose', 'config', '-q'], { cwd: root });
    execFileSync('docker', ['compose', '--profile', 'search', 'config', '-q'], { cwd: root });
  });
});
