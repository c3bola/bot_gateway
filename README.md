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
POST /webhook/outrobot
```

The route identifies the bot, allowing the Gateway to route the Telegram update to the correct bot runtime and to observe traffic independently.

## Runtime model

```text
Telegram
   │
   ├── /webhook/fortme
   ├── /webhook/guardaoi
   └── /webhook/outrobot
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
   PostgreSQL      Python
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

The current implementation uses Fastify, TypeScript, Telegraf and PostgreSQL. Active bots are loaded from `fnbr_community.tb_bot`, Telegraf runtimes are created for them, and webhook routes are registered dynamically.

The current configuration cache is process-local. The target architecture replaces this as the shared configuration cache with Redis.

## Development

```bash
npm install
npm run dev
```

Build:

```bash
npm run build
```

Production start:

```bash
npm start
```

Configuration must be provided through environment variables. Do not commit `.env` files or bot tokens.
