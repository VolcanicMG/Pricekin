// H3: during a 50 rps login flood, p95 of GET /api/me for a signed-in user stays under 200 ms.
// The flood can't starve normal traffic: the scrypt semaphore (≤2 concurrent, queue ≤16) sheds
// overflow with an immediate 503, and lockout/rate checks run before hashing.
//
// Run against the stack: k6 run -e BASE=http://localhost -e SESSION=<token> load/login-flood.js
// SESSION is a raw session token for an active user (seed one with load/seed-session.sh).
// Every login carries a distinct X-Real-IP only when hitting the app directly; through nginx the
// flood comes from one prefix, which is the realistic single-attacker case.
import http from 'k6/http';
import { check } from 'k6';

const BASE = __ENV.BASE || 'http://localhost';
const ORIGIN = __ENV.ORIGIN || BASE;

export const options = {
  scenarios: {
    flood: {
      executor: 'constant-arrival-rate',
      exec: 'flood',
      rate: 50,
      timeUnit: '1s',
      duration: __ENV.DURATION || '60s',
      preAllocatedVUs: 100,
      maxVUs: 400,
    },
    me: {
      executor: 'constant-arrival-rate',
      exec: 'me',
      rate: 2, // under the read tier (120/min per user)
      timeUnit: '1s',
      duration: __ENV.DURATION || '60s',
      preAllocatedVUs: 5,
      startTime: '5s',
    },
  },
  thresholds: {
    'http_req_duration{scenario:me}': ['p(95)<200'],
    'checks{scenario:me}': ['rate==1'],
    // Every flood response is a clean refusal, never a 5xx other than the 503 shed.
    'checks{scenario:flood}': ['rate==1'],
  },
};

export function flood() {
  const r = http.post(
    `${BASE}/api/auth/login`,
    JSON.stringify({ email: `flood-${__VU}-${__ITER}@load.invalid`, password: 'not the password at all' }),
    { headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-pricekin': '1' }, tags: { name: 'login' } },
  );
  check(r, { 'login refused cleanly (401/423/429/503)': (x) => [401, 423, 429, 503].includes(x.status) });
}

export function me() {
  const r = http.get(`${BASE}/api/me`, { headers: { cookie: `__Host-pk_session=${__ENV.SESSION}` }, tags: { name: 'me' } });
  check(r, { '/api/me 200': (x) => x.status === 200 });
}
