# Krikbuzz Live
## Run
`npm install && npm start`, then open http://localhost:3000 (embedded database, no setup). `npm test` runs the contract and unit tests.
Two instances with Postgres and Redis: copy `.env.example` to `.env`, fill it, `docker compose up --build`.

## Deploy
Use a host that stays awake and supports WebSockets (Render, Railway, Fly.io, or a VM) with the Dockerfile.
Set `DATABASE_URL`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `LLM_API_KEY`; add `REDIS_URL` for more than one instance.
Health check path: `/api/health`. HTTPS is needed for the PWA, voice and alerts.
Then run `node scripts/load.js https://your-app`.

## Stadium photo (optional)
Put an image you have the right to use at `public/stadium.jpg`; it replaces the drawn pitch.

## Walkthrough answers
- **Reconnect:** the client sends its last `seq`. The socket queues live messages, sends stored balls after `seq`, then the queue without duplicates.
- **No invented stats:** the model only rewrites a fixed sentence or picks an intent. Code computes every number, and output with unknown numbers is rejected. Without an API key, templates and keyword intents are used.
- **100,000 fans:** chat fan-out breaks first, then per-instance socket limits. Next steps: batch chat, add instances behind a load balancer, serve replay from a cache.

## Design choices and limits
- "Next one" scoring means the adjacent bucket.
- The demo loops; `seq` always increases and each loop has its own game number.
- Without an LLM, moderation is only a small word list.
- Alerts support VAPID Web Push via service worker (`VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` for multi-instance, auto-generated in single-instance dev), with in-page browser notification fallback.
- `/simulate` bowls one ball.
