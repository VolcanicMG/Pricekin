// H2/H7: a read-tier burst through nginx. One client prefix bursting far past `read` (120/min)
// must get fast 429s (nginx limit_req first, then route()), never 5xx, and the box stays responsive
// for a second, well-behaved user.
//
// k6 run -e BASE=http://localhost -e SESSION=<burst user token> -e SESSION2=<other user token> load/read-burst.js
import http from 'k6/http';
import { check } from 'k6';

const BASE = __ENV.BASE || 'http://localhost';
const PATHS = ['/api/me', '/api/notifications', '/api/items?owner=me', '/api/groups', '/api/watches'];

export const options = {
  scenarios: {
    burst: { executor: 'constant-arrival-rate', exec: 'burst', rate: 300, timeUnit: '1s', duration: __ENV.DURATION || '30s', preAllocatedVUs: 100, maxVUs: 600 },
    bystander: { executor: 'constant-arrival-rate', exec: 'bystander', rate: 1, timeUnit: '1s', duration: __ENV.DURATION || '30s', preAllocatedVUs: 2 },
  },
  thresholds: {
    'checks{scenario:burst}': ['rate==1'],
    'http_req_duration{scenario:burst}': ['p(95)<250'],
    'http_req_duration{scenario:bystander}': ['p(95)<200'],
    'checks{scenario:bystander}': ['rate==1'],
    // Shedding has to actually happen, or the limits aren't on.
    'http_reqs{status:429}': ['count>0'],
  },
};

export function burst() {
  const r = http.get(`${BASE}${PATHS[__ITER % PATHS.length]}`, { headers: { cookie: `__Host-pk_session=${__ENV.SESSION}` } });
  check(r, { '200 or 429, never 5xx': (x) => x.status === 200 || x.status === 429 });
}

export function bystander() {
  const r = http.get(`${BASE}/api/me`, { headers: { cookie: `__Host-pk_session=${__ENV.SESSION2}` } });
  check(r, { 'bystander 200': (x) => x.status === 200 });
}
