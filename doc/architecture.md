# Bot Gateway Architecture

## 1. Purpose

The FNBR Bot Gateway is a centralized runtime and routing layer for multiple Telegram bots.

Its purpose is to consolidate independently developed bots into one controlled Node.js application without merging their business logic.

## 2. Current problem

Legacy bots may have their own processes, polling loops, initialization logic and resource usage.

The resulting model can be represented as:

```text
Bot A → Node process A → polling
Bot B → Node process B → polling
Bot C → Node process C → polling
```

This duplicates infrastructure and makes a failure such as an uncontrolled loop in one bot capable of consuming resources independently.

The Gateway changes the runtime model to:

```text
                 Bot Gateway
                     │
          ┌──────────┼──────────┐
          ▼          ▼          ▼
        FortMe    GuardaOi    OtherBot
```

The bots remain logically independent but share the Gateway infrastructure.

## 3. Goals

- Centralize multiple Telegram bots.
- Use webhooks instead of polling for Gateway-managed bots.
- Keep one application runtime.
- Maintain one route per bot.
- Route updates to the correct bot module.
- Support controlled concurrency and ordering.
- Use Redis for shared configuration caching.
- Keep PostgreSQL as the source of truth.
- Control memory growth.
- Provide per-bot observability.
- Support future horizontal scaling.

## 4. Non-goals

The Gateway does not:

- become the business layer for every bot;
- replace the FNBR REST API;
- use Redis as persistent business storage;
- require all bots to share the same business rules;
- use a single generic webhook route.

## 5. High-level architecture

```text
                         Telegram
                            │
          ┌─────────────────┼─────────────────┐
          ▼                 ▼                 ▼
 /webhook/fortme    /webhook/guardaoi   /webhook/outrobot
          │                 │                 │
          └─────────────────┼─────────────────┘
                            ▼
                   ┌──────────────────┐
                   │   Bot Gateway    │
                   │                  │
                   │ Fastify          │
                   │ BotRegistry      │
                   │ Telegraf         │
                   │ Concurrency      │
                   │ Redis client     │
                   └───────┬──────────┘
                           │
                ┌──────────┼──────────┐
                ▼          ▼          ▼
            PostgreSQL   Redis      Python
```

## 6. Responsibilities

### Gateway

- receive webhook requests;
- identify the bot from the route;
- pass the update to the correct Telegraf runtime;
- enforce concurrency/ordering policies;
- expose operational telemetry;
- manage shared infrastructure;
- manage cache access;
- isolate bot failures.

### Bot module

- register bot-specific handlers;
- execute bot-specific business logic;
- call application services when required;
- initiate asynchronous work such as image generation.

### PostgreSQL

Authoritative persistence for bot registration, communities, settings and business data.

### Redis

Shared low-latency state for cache and coordination. The initial use case is community/bot configuration.

### Python workers/services

Long-running or CPU-intensive processing that should not block the Node.js webhook runtime, such as image generation.

## 7. Bot registration

The current `BotRegistry` loads active bots from PostgreSQL and creates a Telegraf runtime for each registered bot.

The database currently supplies:

- `id_bot`;
- `bot_token`;
- `category`.

The current implementation uses category-based initialization strategies. This is an implementation mechanism, not a reason to couple business logic to the Gateway.

## 8. Route model

Routes are intentionally bot-specific:

```text
/webhook/{botId}
```

Examples:

```text
/webhook/fortme
/webhook/guardaoi
/webhook/outrobot
```

This provides direct routing and independent operational visibility.

## 9. Separation of concerns

```text
Fastify
  └── transport

BotRegistry
  └── runtime registration

Telegraf
  └── Telegram update handling

Bot module
  └── bot-specific behavior

Redis
  └── shared transient state

PostgreSQL
  └── persistent source of truth

Python
  └── specialized processing
```

## 10. Resource model

The Gateway should share expensive infrastructure:

```text
One Node.js process
    ├── one Fastify server
    ├── one PostgreSQL pool
    ├── one Redis client/pool strategy
    └── multiple bot runtimes
```

The current PostgreSQL implementation already uses a shared `pg.Pool`, rather than a pool per bot.

Per-request resources should be acquired and released as soon as their operation completes.

## 11. Memory safety

Memory must be treated as a controlled resource.

The architecture must prevent:

- unbounded local caches;
- unbounded task queues;
- uncontrolled concurrent promises;
- accidental polling loops;
- repeated client creation;
- bot-specific failures from taking down the process.

Any in-memory cache retained in the future must have explicit TTL and/or capacity/eviction controls.

## 12. Failure isolation

A bot handler failure must be captured at bot/request scope whenever possible.

An error in FortMe must not terminate GuardaOi or the Gateway process.

Infrastructure failures are handled separately and may affect the entire runtime.

## 13. Asynchronous work

The Gateway must distinguish between:

- Telegram webhook acknowledgement;
- bot command processing;
- long-running external work.

For expensive operations such as image generation, the bot should acknowledge the user quickly and delegate the expensive work to Python.

Example:

```text
User
  │
  │ /colecao
  ▼
Telegram
  │
  ▼
Bot Gateway
  │
  ▼
FortMe
  │
  ├── send "image generation may take a few minutes"
  │
  └── delegate image generation
            │
            ▼
          Python
            │
            ▼
       generated image
            │
            ▼
         Telegram
            │
            └── remove previous notification
```

The asynchronous operation must not depend on keeping the Telegram webhook request open.

## 14. Future horizontal architecture

```text
                         Telegram
                            │
                      Load Balancer
                            │
              ┌─────────────┴─────────────┐
              ▼                           ▼
        Bot Gateway #1              Bot Gateway #2
              │                           │
              └─────────────┬─────────────┘
                            ▼
                          Redis
                            │
                            ▼
                       PostgreSQL
```

Before multiple Gateway instances are deployed, bot routing and Telegram webhook delivery semantics must be validated so that an update is not processed by incompatible runtimes concurrently.

## 15. Architectural rule

The Gateway is a runtime and infrastructure boundary.

It should make bot execution safer, more observable and more resource-efficient without absorbing the business logic of the bots.
