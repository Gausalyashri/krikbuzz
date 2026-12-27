# Krikbuzz Live

Real-time mobile-first cricket match centre built for live fan engagement, reliable WebSocket replay, over predictions, moderated fan chat, and grounded AI commentary/Q&A.

- **Live Demo:** https://krikbuzz-5bjc.onrender.com
- **Health Check:** https://krikbuzz-5bjc.onrender.com/api/health
- **Repository:** https://github.com/Gausalyashri/krikbuzz

## Features Implemented
- **M1 Auth & Roles:** Email/password signup & login (`bcryptjs`, 7-day JWT Bearer auth) with server-enforced `fan` and `admin` roles.
- **M2 Live Feed & Scorecard:** Always-live looping `demo` match (India vs Australia) bowling every 2.5s; sequenced balls stored in Postgres/PGlite with legal-ball overs, runs, wickets, run rate, target, and required run rate.
- **M3 Realtime & Replay:** WebSocket hub (`/ws?matchId=demo&since=<seq>`) queues live events during replay to deliver every missed ball in strict order without duplicates. Supports >300-ball cursor replay.
- **M4 Predictions & Leaderboard:** Predict next-over run bucket (`0-5`, `6-10`, `11+`), locked atomically via PostgreSQL transaction + advisory lock when the over starts, scored (`10` exact / `3` adjacent), live leaderboard with exact-hit counts and tie-breaking.
- **M5 Fan Chat:** Realtime chat with sliding-window rate limit (`5` msgs / `10s` -> HTTP `429`), local obfuscation filter + LLM moderation (HTTP `422` on abuse; fails closed if `LLM_API_KEY` is missing or unavailable).
- **M6 AI Features:** Non-blocking one-line commentary grounded against structured ball facts (`groundedBall()`), plus "Ask the match" computing stats strictly from stored data with refusal for unanswerable questions and multi-intent/surname disambiguation.
- **M7 Product Quality:** Mobile-first responsive dark broadcast UI, loading/offline/reconnect states, keyboard focus & ARIA live regions, and YouTube Live Chat-style bottom-to-top commentary scrolling.
- **G1 Multi-Instance Scaling:** Two app instances (`:3000`, `:3001`) sharing PostgreSQL and Redis pub/sub (`docker-compose.yml`) with atomic Lua `sim:lock` / `sim:step` coordination and Redis reconnect catch-up.
- **G2 Innings Summary:** Grounded summary with 3 highlights emitted when an innings completes, tagged with `{ seq, game, innings }`.
- **Bonus:** VAPID Web Push wicket alerts (`sw.js`), offline PWA shell + cached scorecard (`kb3`), and Voice "Ask the match" (`SpeechRecognition`).

## API Contract
- `GET /api/health` -> `{ "status": "ok" }` (verifies DB connectivity)
- `POST /api/auth/signup` `{ email, password, name }` -> `{ token, user }`
- `POST /api/auth/login` `{ email, password }` -> `{ token, user }`
- `GET /api/matches`
- `GET /api/matches/:id`
- `GET /api/matches/:id/balls?since=<seq>` -> `{ balls }`
- `WS /ws?matchId=<id>&since=<seq>` (ball messages carry `"type": "ball"` and increasing `"seq"`)
- `POST /api/matches/:id/predictions` `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`)
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat` `{ text }`
- `POST /api/matches/:id/ask` `{ question }` -> `{ answer }`
- `POST /api/matches/:id/simulate` (admin only; bowls one ball)
- `GET /api/push/public-key` & `POST /api/push/subscribe` (authenticated)

## Run Locally
```bash
npm install
npm start
```
Open http://localhost:3000 (uses embedded PGlite database, no setup required). Set `LLM_API_KEY` in `.env` if testing fan chat (moderation fails closed without it).

Two instances with PostgreSQL and Redis: copy `.env.example` to `.env`, fill in all required variables (including `POSTGRES_PASSWORD`), then run:
```bash
docker compose up --build
```

## Verification
- **Tests:** `node --test --test-concurrency=1 test/app.test.js` -> **13/13 passed, 0 failed**.
- **50-client live load test (`node scripts/load.js https://krikbuzz-5bjc.onrender.com`):**
  - `clients`: 50, `opened`: 50, `errors`: 0
  - `balls`: 10, `reachedAllClients`: 10, `duplicates`: 0, `outOfOrder`: 0
  - `p50Ms`: 786 ms, `p95Ms`: 976 ms, `p99Ms`: 987 ms, `maxMs`: 988 ms

## Environment Variables
- **Required in production:** `DATABASE_URL`, `JWT_SECRET` (16+ chars), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`
- **Required for fan chat:** `LLM_API_KEY` (defaults to Groq `llama-3.1-8b-instant`)
- **Required for Docker Compose:** `POSTGRES_PASSWORD`
- **Optional:** `PORT`, `REDIS_URL`, `VAPID_SUBJECT`, `LLM_URL`, `LLM_MODEL`

## Deploy
Deploy with the included `Dockerfile` on any always-on, WebSocket-capable host with HTTPS (Render, Railway, Fly.io, or a VPS). Set the environment variables above and configure health check path `/api/health`. Note that Render's free tier spins down after inactivity, so wake the URL before live testing.

## Walkthrough Answers
- **Reconnect:** The client sends its last `seq`. The socket queues live messages while reading stored balls after `seq` from the database, then drains the queue without duplicates.
- **No invented stats:** Commentary is validated against the structured ball object (`groundedBall()`) and summaries against computed facts (`grounded()`). "Ask the match" computes all numbers in code; unsupported questions are refused.
- **100,000 fans:** Chat fan-out and single-node WebSocket limits break first. Next steps: batch chat messages, scale horizontally behind a load balancer with Redis pub/sub, and serve replay batches from a cache.

## Design Choices & Limits
- `public/stadium.jpg` is included in the repository as the match card hero background.
- "Next one" prediction scoring means the adjacent bucket (`3` points vs `10` for exact).
- The `demo` match loops continuously between innings/games; `seq` always increases and each loop increments `game`.
- Chat moderation fails closed if `LLM_API_KEY` is missing or the LLM provider times out/errors/returns an unexpected verdict.
- Alerts use VAPID Web Push via `public/sw.js` with in-page browser notification fallback.
