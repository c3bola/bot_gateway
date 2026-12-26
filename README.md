# FNBR Bot Gateway

Centralized Node.js runtime for the Telegram bots used by the Fortnite Brasil community ecosystem.

## Purpose

The Bot Gateway allows multiple independent Telegram bots to run from a single application runtime while preserving:

- a dedicated webhook route for each bot;
- isolation of bot-specific logic;
- controlled concurrency and processing order;
- shared configuration infrastructure;
- efficient resource usage;
- bot-level observability;
- a path to horizontal scaling.

The Gateway is not a Telegram bot itself. It is the runtime and infrastructure layer that hosts multiple bots.

## Problem

The community currently has multiple bots with different code structures and execution models. Several legacy bots run through polling and may consume resources independently.

This creates duplicated runtime overhead and makes resource consumption, lifecycle management, deployment, and maintenance harder to control.

The Gateway consolidates these bots into one managed runtime.

## Webhook model

Each bot has its own webhook route:

```text
POST /webhook/fortme
POST /webhook/guardaoi
POST /webhook/sorteio
```

The route identifies the bot, allowing the Gateway to route the Telegram update to the correct bot runtime and to observe traffic independently.

## Runtime model

```text
Telegram
   │
   ├── /webhook/fortme
   ├── /webhook/guardaoi
   └── /webhook/sorteio
            │
            ▼
      ┌───────────────┐
      │  Bot Gateway  │
      │               │
      │ Fastify       │
      │ Bot Registry  │
      │ Telegraf      │
      │ Concurrency   │
      │ Redis         │
      └───────┬───────┘
              │
       ┌──────┴──────┐
       ▼             ▼
   PostgreSQL     fnbr-api
```

## Core principles

1. **One runtime, multiple bots** — avoid unnecessary process duplication.
2. **Bot isolation** — business logic stays inside the bot module.
3. **Fast acknowledgement** — webhook handling must respect Telegram's delivery timeout.
4. **Ordered processing where required** — response speed must not determine business ordering.
5. **Bounded concurrency** — no unbounded promise creation or worker growth.
6. **PostgreSQL is the source of truth**.
7. **Redis is shared transient state/cache**, not the primary database.
8. **Memory is a managed resource**.
9. **Failure isolation** — a bot error must not bring down unrelated bots.
10. **Horizontal scaling must be possible without redesigning the bot modules.**

## Documentation

- [Architecture](doc/architecture.md)
- [Bot Lifecycle and Concurrency](doc/bot-lifecycle.md)
- [Redis Design](doc/redis.md)
- [Scalability](doc/scalability.md)
- [Observability](doc/observability.md)
- [Security and Reliability](doc/security-and-reliability.md)
- [Implementation Plan](doc/implementation-plan.md)

## Current implementation

Active, online bots are loaded from `bot_engine.tb_bot`. The **database category** selects the module: `Engajamento` → `fortme`, `Moderação` → `guardaoi`, `Sorteios` → `sorteio`, `Coleção de Cards` → `fortcards`. The `ioguard` bot (GuardaOi's test environment) uses the `guardaoi` module. Bots with any other category are skipped with a warning.

The gateway only reads the bot list from PostgreSQL. Everything else goes through `fnbr-api`:

| Path | What it does |
|---|---|
| `src/core/api/` | HTTP client and `BotRuntime`, the operations of `/api/v1/bot-runtime/{botId}` with a short Redis read cache |
| `src/core/telegram/` | Command and button dispatch, messages, logs, templates, club titles |
| `src/core/jobs/` | Recurring routines and announcement delivery |
| `src/bots/<module>/` | Telegram interaction of each bot |

A command runs only if the API allows it: the database row decides whether it exists, its aliases, who may use it and in which groups. Adding one means a row in `fnbr-api/src/database/bot_engine.sql` and a handler with the same trigger in the bot module.

Internal routes, authenticated with `GATEWAY_SECRET`: `/api/cache/invalidate`, `/internal/bots/:botId/moderate`, `/internal/bots/:botId/memberships` (which of the given chats a person is in), `/internal/giveaways/publish`, `/internal/giveaways/result`, `/internal/subscriptions/revoke` and `/internal/fortme/delivery` (images from the image worker).

## Development

```bash
npm install
npm run dev        # needs PostgreSQL, Redis and fnbr-api
npm run build      # tsc
npm test           # build + unit tests, with a fake Telegram and Redis
npm start
```

`test/bots.integration.test.cjs` runs every command of the three bots against a real `fnbr-api`. It is skipped unless `FNBR_API_TEST_URL` is set and `DB_HOST`/`DB_NAME` name the same local database that API uses. The database name must end in `_test`, because the test changes its data.

## Webhooks

```bash
npm run build && npm run webhooks:set
```

Registers `PUBLIC_WEBHOOK_URL/webhook/<bot>` for every active bot. Run it on the first deploy and whenever the URL or `TELEGRAM_WEBHOOK_SECRET` changes. It also asks Telegram for `chat_member` updates, which GuardaOi needs for welcome messages and the rules channel.

Configuration is in `.env` (see `.env.example`). Do not commit `.env` files or bot tokens.
