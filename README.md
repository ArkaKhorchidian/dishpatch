# Dishpatch 🍽️

**The holiday dinner coordinator that lives in iMessage.** The host texts once. Every guest texts what they're bringing, in their own words. Dishpatch keeps the menu balanced, steers people off duplicates toward what's missing, and texts the host when a dish clashes with someone's allergy. No app, no signup, no 4th pie.

Merry Shipmas 2026 · Linq challenge · Nebius + Shelled AI power-ups.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/ArkaKhorchidian/dishpatch)

## How a conversation goes

```
Host:   HOST Christmas Eve, 12 people. I'm Ana
Bot:    🎄 Your dinner is set: Christmas Eve, 12 people. Code: COCOA82
        Paste this in your family chat: "Text DINNER COCOA82 to +1… to tell me what you're bringing"
Guest:  DINNER COCOA82
Guest:  prob grandma's stuffing lol + wine. vegetarian - Maya
Bot:    Got it, Maya: 🥔 Grandma's stuffing, 🍷 Wine
        Still needed: 1 main, 2 sides, 2 desserts and a few extras
Guest:  I'm Lee, nut allergy, bringing a green salad
Bot:    Heads up: Sam is bringing pecan pie, which has nuts. I've flagged it to the host.
Host ←  ⚠️ Pecan pie (Sam) has nuts, and Lee has a nut allergy.
```

**Judge path (2 texts):** `START` → say any dish ("pumpkin pie and wine"). Dishpatch drops you into a sample 12-person dinner with 4 guests already in, so you see duplicate detection, the "bring a main instead" steer, and the allergy warning straight away. `STATUS` shows the host view.

Commands: `HOST`, `DINNER <code>`, `STATUS`, `UNDO`, `HELP`, `STOP` / `START`. Everything else is free text.

## Architecture

```
iMessage ──► Linq ──webhook──► /webhooks/linq ──► verify signature (Standard Webhooks, 300s window)
                                     │ ack 200 immediately, then:
                                     ▼
                         bot.js (conversation state)
                           ├─ commands (no model call: START/HOST/DINNER/STATUS/UNDO/STOP)
                           ├─ nebius.js → open model on Nebius Token Factory parses free text
                           │     (12s timeout → keyword fallback, so it never hangs)
                           └─ rules.js → targets, gaps, duplicates, allergy conflicts, diet coverage
                                     ▼
                         Linq send (+ typing indicator) · host alerts · redacted turn log
```

| File | What it does |
|---|---|
| `src/rules.js` | Pure rules engine: per-headcount targets, gaps, duplicate detection, allergy conflicts, diet coverage, host board |
| `src/bot.js` | Conversation brain: host setup, joining, dish add/swap/undo, sample dinner, host alerts |
| `src/nebius.js` | Nebius Token Factory parser + live badge telemetry + `/models` check at boot |
| `src/parse-fallback.js` | Keyword parser used when the model is slow or down |
| `src/linq.js` | Webhook verification, payload parsing (both API versions), send, typing |
| `src/telemetry.js` | HMAC-hashed sender IDs, redaction, turn log, Merry Shipmas unique-user ingest |
| `src/server.js` | Zero-dependency HTTP server and all routes |
| `public/` | Companion page and invite page |

Routes: `GET /` (companion page), `GET /j/:code` (invite page), `GET /api/health`, `GET /api/turns` (last 5, redacted), `GET /api/stats`, `POST /api/brain` (`{"text": "...", "session": "..."}` → same brain, returns replies + model badge), `POST /webhooks/linq`.

## Setup

Requires Node 20.6+. No npm dependencies.

1. **Linq:** sign up for the Merry Shipmas sandbox (linqapp.com/s/events/merry-shipmas). Generate an API token (dashboard → API → Overview). Note your number.
2. **Nebius:** create a key at dev.nebius.com/token-factory. Pick a fast instruct model and copy its exact ID from `GET https://api.tokenfactory.nebius.com/v1/models`. The server checks the ID at boot and logs whether it's live. Retired IDs are a disqualifier.
3. `cp .env.example .env` and fill it in.
4. Run locally: `npm run local`, then `npm test`.
5. **Deploy** to a host that keeps the process running after the response (Railway, Render, Fly). Don't use Vercel/Netlify functions: replies are sent after the webhook is acknowledged, and serverless kills that work. For storage, attach a volume at `./data` or set the two Upstash variables.
6. **Webhook:** in the Linq dashboard (or `POST /v3/webhook_subscriptions`), subscribe `message.received` to `https://<your-app>/webhooks/linq` and put the `whsec_…` secret in `LINQ_WEBHOOK_SECRET`.
7. Text `START` to your number from your iPhone.

## Submission checklist (Linq)

- [ ] Live number in E.164 in the submission form
- [ ] Companion page returns 200 on `/` and `/api/health`, START button, `/api/turns`, `/api/brain`
- [ ] 60-second iPhone screen recording: START → dish → steer → swap → STATUS. Put its URL in `DEMO_VIDEO_URL`
- [ ] `MS_INGEST_KEY` + `MS_PROJECT_ID` set, so real senders are counted. `MS_PROJECT_SLUG` for the page script
- [ ] Nebius: public repo, live badge on the page, real token usage on your account
- [ ] Shelled AI: share link / commits for the features it built + the 3-line private note
- [ ] Feedback gate: give 2 notes, get 2, ship 1 change and log it in `SHIP-LOG.md`
- [ ] Submit before **Sat Dec 19, 11:59 PM PT** (Sun Dec 20, 2:59 AM ET)

## Privacy

Phone numbers never leave the server: people are keyed by an HMAC of their number, turns are redacted before logging, and outbound messages are addressed by Linq chat ID. `STOP` silences the bot for that sender until they text `START`.
