# Interceptor

Interceptor is an experimental trust layer for phone calls to people who may be vulnerable to scams. It demonstrates how an AI screening agent, deterministic risk rules, live transcription, and caregiver alerts can work together before a caller reaches the protected person.

The repository includes a credential-free simulator as well as provider integrations for a live Twilio and ElevenLabs proof of concept.

![Interceptor simulator showing a screened call and caregiver dashboard](./interceptor-demo-ready.png)

## What it demonstrates

- An interactive call-screening simulator with legitimate, ambiguous, scam, and known-signature scenarios
- Deterministic detection of authority impersonation, urgency, secrecy, coercion, value extraction, identity uncertainty, and prompt injection
- Four explainable outcomes: connect, take a message, pass with a warning, or block and report
- An owner-authenticated caregiver monitor with transcript, risk, and decision updates over Server-Sent Events
- Twilio call events, ElevenLabs conversational voice and real-time transcription, and Telegram caregiver notifications
- Optional OpenAI risk enrichment with a deterministic fallback when it is unavailable
- Redacted scam-pattern signatures, evidence packages, and a hash-linked audit ledger
- Supabase persistence with Row Level Security enabled and server-side service-role access

The simulator is the easiest way to explore the system; external provider accounts are not required for its scripted scenarios. The public demo intentionally falls back to the scripted flow. Provider-backed browser voice is available only after owner authentication.

## Architecture

```mermaid
flowchart LR
    Caller[Caller] --> Twilio[Twilio call]
    Twilio --> Agent[ElevenLabs screening agent]
    Twilio -->|Media Stream| Bridge[Railway media bridge]
    Bridge -->|Audio| Scribe[ElevenLabs Scribe]
    Scribe -->|Transcript events| API[Next.js API on Vercel]
    Agent -->|Webhooks| API
    API --> Risk[Deterministic risk and decision engine]
    Risk -. optional enrichment .-> OpenAI[OpenAI]
    Risk --> DB[(Supabase)]
    DB --> Monitor[Live caregiver monitor]
    Risk --> Telegram[Telegram alert]
```

The code is organized by responsibility:

- `app/` and `components/` contain the Next.js App Router UI, demo, monitor, and API routes.
- `domain/` contains provider-independent risk, decision, signature, ledger, and report logic.
- `integrations/` validates provider data and wraps external APIs.
- `scripts/` contains setup helpers and long-running monitoring workers.
- `supabase/migrations/` defines caregiver registration, alert delivery, and live-call storage.
- `tests/` covers the domain, API routes, components, workers, and critical browser flow.

## Quick start

Requirements: Node.js 24 and npm.

```bash
git clone https://github.com/Labcoxyzl/interceptor-ai.git
cd Interceptor
npm ci
cp .env.example .env.local
npm run dev
```

Open [http://localhost:3000/demo](http://localhost:3000/demo) and use the scripted controls to run a scenario. Provider-backed features stay unavailable or fall back safely until their credentials are configured.

## Configuration

[`.env.example`](./.env.example) documents every setting with placeholders and safe local defaults. Configure only the integrations you intend to use.

| Category | Main settings | Purpose |
| --- | --- | --- |
| Application | `APP_URL`, `NEXT_PUBLIC_APP_URL` | Canonical server and browser URLs |
| Persistence | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Registrations, alerts, call sessions, and events |
| ElevenLabs | `ELEVENLABS_API_KEY`, agent/webhook IDs and secrets | Voice agent, signed sessions, webhooks, and transcription |
| Twilio and bridge | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, `TWILIO_MEDIA_STREAM_URL` | Calls, webhook validation, and live media streaming |
| Telegram | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `CRON_SECRET` | Caregiver registration and alert delivery |
| Optional risk enrichment | `OPENAI_API_KEY`, `OPENAI_*` model settings | Supplemental transcript classification |
| Owner and worker access | `MONITOR_ACCESS_TOKEN`, `TELEGRAM_ALLOWED_CHAT_IDS` | Monitor sessions, paid API calls, worker polling, and caregiver allowlisting |
| Internal ingest | `ELEVENLABS_LIVE_INGEST_SECRET`, `LIVE_MONITOR_INGEST_URL` | Authenticated worker-to-application events |

Keep all secrets server-side. In particular, never expose the Supabase service-role key, API keys, webhook secrets, or provider tokens through a `NEXT_PUBLIC_` variable.

Generate `MONITOR_ACCESS_TOKEN` by encoding at least 32 random bytes as base64url (43 or more URL-safe characters), then use the same value in the Vercel application and both long-running workers. The browser exchanges it for an expiring `HttpOnly`, `SameSite=Strict` session cookie at `/monitor/login`; the token is never stored in a URL or browser storage. `TELEGRAM_ALLOWED_CHAT_IDS` is a comma-separated list of private Telegram chat IDs authorized to register a protected line or request a transcript.

### Database setup

Use a separate Supabase project for development, link it, and apply the checked-in migrations:

```bash
npx supabase login
npx supabase link --project-ref "$SUPABASE_PROJECT_ID"
npx supabase migration list
npx supabase db push
```

## Local verification

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

End-to-end tests require the Playwright Chromium runtime and run with `npm run e2e`. Coverage is available through `npm run test:coverage`.

## Deployment overview

### Vercel

Deploy the repository as a Next.js application, add the required environment values, set `APP_URL` and `NEXT_PUBLIC_APP_URL` to the production HTTPS origin, and apply the Supabase migrations before enabling webhooks. After authenticating the Vercel CLI, `npm run elevenlabs:setup -- --sync-vercel` can help provision the ElevenLabs workspace configuration. The helper requires an explicit application URL and does not fall back to another maintainer's deployment.

### Railway

The checked-in [`railway.json`](./railway.json) builds [`Dockerfile.bridge`](./Dockerfile.bridge) and runs the long-lived Twilio Media Streams to ElevenLabs Scribe bridge. Generate a public Railway domain, use its exact `wss://.../twilio-media` address for `TWILIO_MEDIA_STREAM_URL`, and provide the same monitor token, ingest secret, and application URL used by Vercel. Railway injects `PORT`; leave `TWILIO_MEDIA_STREAM_PORT` unset unless you intentionally need an override. The bridge verifies Twilio's signature before accepting a WebSocket upgrade and rejects media for unknown calls or accounts.

This split is deliberate: Vercel serves the web application and HTTP endpoints, while Railway owns the persistent WebSocket connection.

## Privacy and security

This project processes highly sensitive data: phone numbers, call metadata, transcripts, and risk assessments. Before using it with real calls:

- Obtain all legally required consent for recording, transcription, and automated processing in every relevant jurisdiction.
- Keep the owner token strong and private. Monitor pages and APIs, paid signed-URL issuance, and optional OpenAI classification fail closed when owner authentication is absent or misconfigured.
- Keep Telegram registration restricted to explicit private-chat IDs and rotate the bot and webhook secrets if they are ever exposed.
- Use separate development and production accounts, restrict provider permissions, rotate secrets, and configure retention and deletion policies.
- Review provider settings after provisioning. The checked-in ElevenLabs template requires signed sessions, disables voice recording, limits concurrent and daily use, and requests zero-day provider retention. The application separately purges stored transcripts, call metadata, and alert-delivery records daily after `SENSITIVE_DATA_RETENTION_DAYS` (30 by default), but provider behavior and legal requirements can change.
- Review generated decisions with a human; model output and heuristic signals can be incomplete or wrong.
- Never commit credentials, recordings, transcripts, phone numbers, logs, browser profiles, or account screenshots.

Interceptor is not an emergency service, a guarantee against fraud, or a substitute for professional legal, financial, or security advice.

## Project status

Interceptor is an active proof of concept, not a production-ready safety product. The simulator, rule engine, provider adapters, authenticated live-monitor path, and automated tests are implemented; real-world deployment still requires operational monitoring, compliance review, abuse controls appropriate to its audience, and validation with representative users and calls. Twilio transfer-to-parent behavior remains an experimental stub.

## License

No license has been added. Unless and until one is provided, the repository is publicly viewable but no permissions are granted to use, modify, or redistribute the code.
