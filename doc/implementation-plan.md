# Implementation Plan

This document is intended to be used as implementation context for an AI coding assistant.

The objective is to evolve the current FNBR Bot Gateway into the target architecture described in `architecture.md`.

## 1. Current state

Current technologies:

- Node.js
- TypeScript
- Fastify
- Telegraf
- PostgreSQL via `pg`

Current components:

```text
src/
├── server.ts
├── bots/
│   ├── fortme/
│   └── guardaoi/
├── config/
└── core/
    ├── BotRegistry.ts
    ├── ConfigCache.ts
    ├── database.ts
    └── repositories/
        ├── BotRepository.ts
        └── ConfigRepository.ts
```

The current Gateway:

- loads active bots from PostgreSQL;
- creates a Telegraf instance for each active bot;
- registers `/webhook/{botId}`;
- routes updates to the corresponding Telegraf instance;
- uses a process-local configuration cache;
- uses a shared PostgreSQL pool.

## 2. Target state

Target:

```text
Telegram
   │
   ├── /webhook/fortme
   ├── /webhook/guardaoi
   └── /webhook/outrobot
          │
          ▼
     Bot Gateway
          │
    ┌─────┼──────────┐
    ▼     ▼          ▼
  Redis  PostgreSQL  Python
```

Required characteristics:

- Redis-backed shared configuration cache;
- bounded concurrency;
- ordering control;
- fast webhook acknowledgement;
- asynchronous image-generation workflow;
- correlation IDs;
- graceful shutdown;
- resource metrics;
- future horizontal scaling.

## 3. Implementation rules

### Rule 1 — Do not create one Node process per bot

All Gateway-managed bots must run inside the Gateway runtime.

### Rule 2 — Do not create a database pool per bot

Use the shared PostgreSQL pool.

### Rule 3 — Do not create Redis clients per request

Redis connections are application-level resources.

### Rule 4 — Do not use an unbounded in-memory queue

Every queue/scheduler must have explicit capacity.

### Rule 5 — Do not use an unbounded local cache

If a local cache remains, it requires TTL and capacity/eviction controls.

### Rule 6 — PostgreSQL remains the source of truth

Never treat Redis as the authoritative persistence layer.

### Rule 7 — Preserve bot module isolation

Do not move FortMe or GuardaOi business rules into the Gateway core.

## 4. Phase 1 — Configuration and dependencies

Add Redis configuration to the environment layer.

Expected variables should include, according to the selected Redis deployment model:

```text
REDIS_URL
```

or equivalent host/port/password variables.

Do not hardcode Redis credentials.

Add the selected Redis client dependency.

Create a dedicated Redis infrastructure module.

Requirements:

- startup connection;
- connection error handling;
- graceful shutdown;
- reconnect/backoff policy.

## 5. Phase 2 — Redis configuration cache

Replace the current process-local configuration cache as the shared cache.

Create a cache abstraction so bot modules do not depend directly on Redis APIs.

Suggested conceptual interface:

```text
get(chatId, botId)
set(chatId, botId, configuration, ttl)
invalidate(chatId, botId)
```

Centralize cache-key generation.

Use a namespaced key such as:

```text
fnbr:bot-config:v1:{chatId}:{botId}
```

Define a finite TTL.

Do not claim a performance percentage until benchmarked.

## 6. Phase 3 — Cache invalidation

Define an API-to-Gateway invalidation mechanism.

Initial acceptable design:

```text
FNBR API
   │
   ▼
Gateway invalidation endpoint
   │
   ▼
Redis delete
```

For multiple instances, prefer shared invalidation through Redis or another event mechanism.

Security requirements:

- authenticate the invalidation request;
- do not expose an unauthenticated arbitrary cache-delete endpoint;
- validate bot/community identifiers.

## 7. Phase 4 — Concurrency scheduler

Implement a bounded scheduler.

Required behavior:

- no unlimited concurrent processing;
- per-bot limits;
- optional per-chat serialization;
- observable active/waiting counts;
- failure isolation.

Do not introduce a global FIFO queue for all bots.

Start with independent execution domains per bot.

For commands where business ordering matters, use a logical ordering key such as:

```text
botId + chatId
```

Validate this choice against the actual command semantics.

## 8. Phase 5 — Webhook lifecycle

Define a precise lifecycle:

```text
HTTP request
  ↓
route validation
  ↓
identify bot
  ↓
validate update
  ↓
schedule/process according to concurrency policy
  ↓
Telegram-safe HTTP acknowledgement
```

Do not keep the HTTP request open for multi-minute work.

At the same time, do not simply spawn unlimited background promises.

## 9. Phase 6 — Asynchronous image generation

Implement the FortMe image-generation flow as a separate asynchronous operation.

Target:

```text
/colecao
   │
   ▼
FortMe
   │
   ├── send progress message
   │       │
   │       └── retain message ID
   │
   └── create image-generation job
             │
             ▼
           Python
             │
             ├── generate image
             ├── send image to Telegram
             └── remove progress message
```

The operation should have a correlation/job ID.

The Python side must receive enough information to identify:

- bot;
- chat;
- user when needed;
- progress message ID;
- job ID;
- generated artifact destination or delivery information.

Do not depend on the webhook HTTP request remaining open.

## 10. Phase 7 — Idempotency

Define duplicate detection before adding durable queues.

At minimum, determine how Telegram update identity and image-generation job identity will be represented.

A repeated delivery must not create duplicate expensive work when the operation is intended to be idempotent.

## 11. Phase 8 — Observability

Add structured logs.

Every webhook log should include:

```text
botId
route
correlationId
update identity
operation
duration
result
```

Add metrics for:

- webhook count;
- webhook latency;
- errors;
- concurrency;
- scheduler depth;
- Redis hit/miss;
- PostgreSQL queries;
- memory;
- event-loop lag.

## 12. Phase 9 — Memory protection

Audit every bot module for:

- `setInterval`;
- recursive timers;
- recursive promises;
- uncontrolled retries;
- event listeners;
- unbounded arrays/maps;
- background loops.

Every long-running operation must have:

- termination condition;
- cancellation strategy;
- bounded retry;
- error handling.

The Gateway should provide a runtime boundary, but it cannot make unsafe bot code safe automatically.

## 13. Phase 10 — Graceful shutdown

Implement signal handling.

Target:

```text
SIGTERM/SIGINT
    ↓
stop accepting new work
    ↓
drain bounded in-flight work
    ↓
close Redis
    ↓
close PostgreSQL
    ↓
close Fastify
```

Avoid `process.exit()` before cleanup completes.

## 14. Phase 11 — Health and readiness

Provide separate concepts:

### Liveness

The Node.js process is alive.

### Readiness

The Gateway can accept useful work.

Readiness should consider required infrastructure such as PostgreSQL and Redis according to the selected failure policy.

## 15. Phase 12 — Horizontal scaling

Only after the single-instance runtime is stable:

1. validate webhook behavior;
2. make shared state Redis-backed;
3. eliminate correctness dependencies on local memory;
4. define Telegram routing;
5. deploy a second Gateway;
6. run duplicate/order tests;
7. measure memory and latency.

## 16. Acceptance criteria

The implementation is complete when:

### Runtime

- multiple bots run in one Node.js process;
- each bot has its own webhook route;
- one bot failure does not terminate the Gateway.

### Performance

- concurrency is bounded;
- queues are bounded;
- memory does not grow without an identified reason;
- PostgreSQL configuration queries are reduced through Redis;
- Redis hit/miss is measurable.

### Correctness

- commands requiring order preserve business order;
- completion order does not redefine business order;
- duplicate webhook deliveries are handled according to the idempotency policy.

### Async processing

- `/colecao` can initiate image generation without keeping the Telegram webhook open;
- the user receives a progress notification;
- Python can correlate and complete the operation;
- the previous progress notification can be removed after successful image delivery.

### Operations

- graceful shutdown works;
- health/readiness are available;
- bot-level metrics exist;
- memory/event-loop metrics exist.

### Scaling

- two Gateway instances can share configuration state through Redis;
- the architecture has a defined strategy for webhook routing and ordering.

## 17. Things the implementing AI must not assume

Do not assume:

- Redis automatically makes the system high-performance;
- a single queue is always better;
- faster response means correct processing order;
- an unbounded Map is acceptable because the server has 24 GB RAM;
- every command needs asynchronous processing;
- every operation should be persisted in Redis;
- multiple Gateway instances can be introduced without considering Telegram update routing;
- category-based bot routing is the only possible long-term module mapping.

## 18. Performance validation plan

Before claiming performance improvements, measure a baseline and compare:

### Baseline

- legacy bot process memory;
- Gateway memory with one bot;
- Gateway memory with multiple bots;
- PostgreSQL configuration query rate;
- webhook latency;
- CPU;
- event-loop lag.

### Target

- Redis cache hit ratio;
- reduced PostgreSQL configuration lookups;
- bounded concurrency;
- stable memory under sustained traffic;
- stable memory under burst traffic;
- no runaway queue growth.

Use real measurements to determine capacity limits.
