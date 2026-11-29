// security S0-2 (v0.5): compose networks isolate tiers. The worker can't reach the app, nginx can't
// reach Postgres, and the app port isn't published (H6: only nginx reaches Next). No browser needed.
import { expect, test } from '@playwright/test';
import { compose } from './lib';

/** Exit status of a command inside a running service container. */
function exitCode(service: string, ...cmd: string[]): number {
  try {
    compose('exec', '-T', service, ...cmd);
    return 0;
  } catch (e) {
    return (e as { status?: number }).status ?? 1;
  }
}
const nodeConnect = (host: string, port: number) =>
  `const s=require('net').connect(${port},'${host}');s.setTimeout(3000);s.on('connect',()=>process.exit(0));s.on('error',()=>process.exit(2));s.on('timeout',()=>process.exit(3));`;

test('positive control: nginx reaches app:3000 and the worker reaches db:5432', () => {
  expect(exitCode('nginx', 'sh', '-c', 'nc -z -w 3 app 3000')).toBe(0);
  expect(exitCode('worker', 'node', '-e', nodeConnect('db', 5432))).toBe(0);
});

test('worker cannot reach app:3000', () => {
  expect(exitCode('worker', 'node', '-e', nodeConnect('app', 3000))).not.toBe(0);
});

test('nginx cannot reach db:5432', () => {
  expect(exitCode('nginx', 'sh', '-c', 'nc -z -w 3 db 5432')).not.toBe(0);
});

test('only nginx publishes a host port', () => {
  const ports = compose('ps', '--format', '{{.Service}} {{.Publishers}}')
    .split('\n')
    .filter((l) => /PublishedPort:[1-9]/.test(l) || /:\d+->/.test(l))
    .map((l) => l.split(' ')[0]);
  expect(ports.filter((s) => s !== 'nginx' && s !== 'db-test')).toEqual([]);
});
