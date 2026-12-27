<div align="center">

# Krikbuzz Live

**Sub-second real-time cricket match centre built for fans, flaky mobile networks, and scale.**

[![Live Demo](https://img.shields.io/badge/Live%20Demo-krikbuzz--5bjc.onrender.com-22c55e?style=for-the-badge)](https://krikbuzz-5bjc.onrender.com)
[![Health Check](https://img.shields.io/badge/Health-/api%2Fhealth-1565d8?style=for-the-badge)](https://krikbuzz-5bjc.onrender.com/api/health)
[![Tests](https://img.shields.io/badge/Tests-13%2F13%20Passing-2fbf71?style=for-the-badge)](#verified-results)
[![Load Test](https://img.shields.io/badge/50--Client%20WS-max%20988%20ms%20%7C%200%20loss-ffc83d?style=for-the-badge)](#verified-results)

Node.js 20+ · Express · Native WebSockets (`ws`) · PostgreSQL / PGlite · Redis Pub/Sub · VAPID Web Push · PWA

</div>

---

## Why It Stands Out

- **Zero missed balls on reconnect** — WebSockets queue live broadcasts while replaying persisted `seq > since` history in batches of 300+, then flush without duplicates.
- **Verified live under 1 second** — 50 concurrent WebSocket clients on the deployed Render URL received `10/10` balls with `0` errors, `0` duplicates, `0` out-of-order events, and `988 ms` max latency.
- **Atomic predictions & scoring** — `POST /predictions` and ball settlement share a single PostgreSQL transaction + `pg_advisory_xact_lock(1001)`. No double entries, no late predictions after an over starts.
- **Zero-hallucination AI** — Commentary is validated against the **structured ball object** (`runs`, `bat`, `extra`, `wicket`, `dismissal`, `batter`, `bowler`); *Ask the Match* computes every number strictly in code and refuses unanswerable questions.
- **Fail-closed safety** — Chat moderation blocks abuse (HTTP `422`), rate-limits at `5 / 10s` (HTTP `429`), handles disguised/leetspeak abuse locally, and **fails closed** if `LLM_API_KEY` is missing or the LLM errors/times out.
- **Broadcast mobile-first UX** — Dark stadium UI, 3-column Scorecard + Run Rate gauge, YouTube Live Chat–style scrolling commentary, offline PWA shell, Voice Ask (`en-IN`), and VAPID Web Push wicket alerts.

---

## Verified Results

### Automated Test Suite
```bash
node --test --test-concurrency=1 test/app.test.js
# tests 13 | pass 13 | fail 0 | skipped 0
```
Covers cricket math (wides, no-balls, strike rotation, run-outs, 4-over bowler cap, 20th-over extras), `openOver()` locking, auth/JWT expiry, safe admin bootstrap, concurrent prediction races, leaderboard tie-breaking, `>300`-ball WS replay, invalid WS cursors/tokens, `pg.Pool` dedicated-client transactions, two-instance Redis pub/sub reconnect catch-up, fail-closed moderation, structured AI grounding, multi-intent Ask disambiguation, and PWA asset HTTP `200` checks.

### 50-Client Live Load Test (`scripts/load.js`)
Executed against the live deployment (`https://krikbuzz-5bjc.onrender.com`):

| Metric | Result | Target |
| :--- | :---: | :---: |
| Concurrent WebSocket clients | **50 / 50 opened** | 50 |
| Errors / Duplicates / Out-of-order | **0 / 0 / 0** | 0 |
| Balls delivered to all 50 clients | **10 / 10 (100%)** | 100% |
| Latency — P50 / P95 / P99 / **Max** | **786 / 976 / 987 / 988 ms** | **< 1,000 ms** |

> Run it yourself: `node scripts/load.js https://krikbuzz-5bjc.onrender.com`

---

## Architecture

```mermaid
flowchart LR
  C["Mobile / Desktop PWA\n(sw.js + localStorage)"] <-->|HTTPS + WSS /ws| LB["App Instance 1 (:3000)\nApp Instance 2 (:3001)"]
  LB <-->|Tx + Advisory Locks| PG["PostgreSQL / PGlite\n(users, balls, predictions, chat, push)"]
  LB <-->|Pub/Sub + Lua Locks\n+ Rate Limit| R["Redis 7\n(sim:lock, sim:step, live)"]
  LB -.->|Async, non-blocking| AI["LLM Provider\n(Groq / OpenAI-compatible)"]
  LB -.->|Async on wicket| WP["Web Push\n(VAPID / Service Worker)"]
```

- **Database is the source of truth:** Every ball is persisted with a strictly increasing integer `seq` inside a transaction before being published.
- **Non-blocking AI & Push:** Commentary, innings summaries, and wicket pushes execute *after* the ball is committed and broadcast so they never delay live delivery.
- **Single-leader simulation:** Multi-instance deployments coordinate via Redis Lua locks (`sim:lock`, `sim:step` with keepalive) backed by PostgreSQL advisory lock `1001`.

---

## Rubric Coverage

| Requirement | Status | Implementation |
| :--- | :---: | :--- |
| **M1** Auth & roles | Done | `bcryptjs` hashing, 7d JWT Bearer auth, server-enforced `fan`/`admin`, safe admin bootstrap (never promotes existing fans) |
| **M2** Live feed & scorecard | Done | Always-live looping `demo` match (2.5s tick), legal-ball overs, runs, wickets, RR, target & RRR (`src/game.js`) |
| **M3** Realtime & replay | Done | `/ws?matchId=demo&since=<seq>` gapless queue + >300-ball replay; `50/50` clients `< 1s` verified live |
| **M4** Predictions & leaderboard | Done | `0-5`, `6-10`, `11+` locked atomically on over start; `10` exact / `3` adjacent pts; exact-hit counts + tie-breaking |
| **M5** Fan chat | Done | Realtime WS broadcast, `5 msgs / 10s` sliding-window limit (`429`), obfuscation filter + fail-closed LLM moderation (`422`) |
| **M6** Grounded AI | Done | Structured `groundedBall()` commentary + deterministic `ask()` with innings isolation, surname collision & multi-intent disambiguation |
| **M7** Product quality | Done | Mobile-first responsive dark UI, loading/offline/reconnect banners, ARIA live regions, focus rings, reduced-motion support |
| **G1** Multi-instance Redis | Done | 2 instances in `docker-compose.yml` sharing Postgres + Redis pub/sub, Lua locks, and `sub.on('ready')` catch-up |
| **G2** Innings summary | Done | Grounded summary + 3 highlights tagged with `{ seq, game, innings }` on innings completion |
| **Bonus** Push / PWA / Voice | Done | Authenticated VAPID Web Push wicket alerts, offline PWA shell (`kb3`), Voice Ask (`SpeechRecognition` `en-IN`) |

---

## API & WebSocket Contract

| Method | Endpoint | Auth | Notes |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/health` | Public | `{ "status": "ok" }` (runs `SELECT 1` DB check; `503` on failure) |
| `POST` | `/api/auth/signup` | Public | `{ email, password, name }` → `{ token, user }` (`role: "fan"`) |
| `POST` | `/api/auth/login` | Public | `{ email, password }` → `{ token, user }` |
| `GET` | `/api/matches` | Public | Lists live match (`id: "demo"`) |
| `GET` | `/api/matches/:id` | Public | Match metadata, replay cursor `since`, `open` over, recent chat |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Public | `{ balls }` after `seq` (ordered by `seq`) |
| `WS` | `/ws?matchId=<id>&since=<seq>` | Optional header | JSON `{ "type": "ball", "seq": <int>, ... }` (URL `?token=` rejected) |
| `POST` | `/api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`) |
| `GET` | `/api/matches/:id/leaderboard` | Public | Ranked by `points DESC, correct DESC, name ASC` |
| `POST` | `/api/matches/:id/chat` | Bearer | `{ text }` (`5 / 10s` -> `429`, abuse -> `422`) |
| `POST` | `/api/matches/:id/ask` | Bearer | `{ question }` → `{ answer }` (stored data only) |
| `POST` | `/api/matches/:id/simulate` | Admin | Bowls one ball using the distributed lock |
| `GET` | `/api/push/public-key` | Public | Returns VAPID public key |
| `POST` | `/api/push/subscribe` | Bearer | Stores validated `https://` Web Push subscription |

---

## Quick Start

### Local (zero setup, embedded PGlite)
```bash
npm install
npm start
# Open http://localhost:3000
```
> Set `LLM_API_KEY` in your environment to enable clean fan chat messages (moderation fails closed without it).

### Two Instances + PostgreSQL + Redis (Docker Compose)
```bash
cp .env.example .env   # fill in all values below
docker compose up --build
# app1 -> http://localhost:3000 | app2 -> http://localhost:3001
```

### Environment Variables
| Scope | Variables |
| :--- | :--- |
| **Required in production** | `DATABASE_URL`, `JWT_SECRET` (16+ chars), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` |
| **Required for fan chat** | `LLM_API_KEY` (defaults to Groq `llama-3.1-8b-instant`) |
| **Required for Docker Compose** | `POSTGRES_PASSWORD` |
| **Optional** | `PORT`, `REDIS_URL`, `VAPID_SUBJECT`, `LLM_URL`, `LLM_MODEL` |

---

## Engineering Walkthrough Answers

- **How does reconnect never miss a ball?** The client sends its last `seq`. The server attaches `ws.queue = []` *before* querying `balls WHERE seq > since`, sends history in batches of 300+, then drains queued live events with `seq > seen`.
- **How are hallucinated stats prevented?** Commentary is validated against the structured ball object (`groundedBall()`) checking exact numbers, outcomes, dismissal types, and roster names. *Ask the Match* computes every stat deterministically in JavaScript; the LLM only classifies an intent keyword against an allowlist.
- **What breaks first at 100,000 fans?** Unbatched chat fan-out and single-node WebSocket limits. Next steps: batch/throttle chat broadcasts, scale WS instances horizontally behind a load balancer with Redis pub/sub, and serve replay batches from a read cache.
- **Design choices & limits:** The `demo` match loops India vs Australia forever with monotonically increasing `seq` and `game` numbers. Adjacent-bucket scoring awards `3` pts (`10` for exact). `public/stadium.jpg` is included in the repo. Render's free tier sleeps after inactivity, so wake `/api/health` before live demos.
