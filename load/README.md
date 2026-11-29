# Load (k6)

Run against the full compose stack through nginx. Set `APP_ORIGIN` in `.env` to the `BASE` you use.

```sh
docker compose up -d --build
S1=$(load/seed-session.sh); S2=$(load/seed-session.sh)
k6 run -e BASE=http://localhost -e SESSION=$S1 load/login-flood.js   # H3: /api/me p95 < 200 ms under a 50 rps login flood
k6 run -e BASE=http://localhost -e SESSION=$S1 -e SESSION2=$S2 load/read-burst.js   # H2/H7: burst gets 429s, never 5xx
```

`DURATION` (default 60 s / 30 s) shortens a run. Seeded users are throwaway (`*@load.invalid`); `docker compose down -v` clears them.
