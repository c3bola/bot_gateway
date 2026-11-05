# Redis Design

## 1. Purpose

Redis is introduced as a shared, low-latency infrastructure layer.

The first use case is configuration caching.

Redis is not the source of truth for persistent community or bot configuration.

## 2. Responsibility split

### PostgreSQL

Source of truth:

- bot registration;
- bot metadata;
- community records;
- community/bot settings;
- persistent business data.

### Redis

Transient/shared state:

- configuration cache;
- cache invalidation coordination;
- future distributed coordination where justified.

## 3. Configuration cache flow

```text
Bot request
    │
    ▼
Redis
  │
  ├── HIT ───────────────► configuration
  │
  └── MISS
       │
       ▼
   PostgreSQL
       │
       ▼
     Redis
       │
       ▼
 configuration
```

## 4. Cache key

The existing logical key is:

```text
{platformChatId}:{botId}
```

Example:

```text
123456789:fortme
123456789:guardaoi
```

The implementation should centralize key generation instead of constructing keys in multiple modules.

A namespace/version prefix is recommended for the Redis implementation, for example:

```text
fnbr:bot-config:v1:{chatId}:{botId}
```

The exact production prefix can be adjusted to the deployment conventions.

## 5. TTL

Every cached configuration must have a finite TTL.

TTL is a safety mechanism, not the primary consistency mechanism.

Recommended model:

```text
explicit invalidation
        +
finite TTL fallback
```

Do not claim a specific TTL until workload and configuration-change frequency are measured.

## 6. Cache invalidation

When the Angular administration flow changes bot configuration:

```text
Angular
   │
   ▼
FNBR API
   │
   ▼
PostgreSQL update
   │
   ▼
Redis invalidation
```

The cache must be invalidated after the persistent change succeeds.

For multiple Gateway instances, invalidation must be visible to every instance.

## 7. Failure behavior

Redis is a performance layer.

A Redis outage must not automatically corrupt persistent data.

The implementation must define whether a Redis failure results in:

```text
Redis unavailable
      │
      ▼
fallback to PostgreSQL
```

for configuration reads.

The fallback should be protected against turning a Redis outage into a PostgreSQL overload.

A Redis circuit-breaker/backoff or equivalent protection should be considered.

## 8. Local memory cache

The current implementation uses a process-local `Map`.

That cache has no capacity or TTL and should not remain the only cache strategy.

If an L1 local cache is retained later, it must have:

- maximum size;
- TTL;
- eviction policy;
- metrics.

A simple unbounded `Map` is not acceptable for the long-term architecture.

## 9. Multi-instance behavior

Redis is required for shared configuration state:

```text
Gateway #1 ─┐
            ├── Redis ── shared configuration cache
Gateway #2 ─┘
```

This removes dependence on process-local state for shared cache correctness.

## 10. Future uses

Possible future uses:

- distributed locks;
- rate limiting;
- temporary coordination;
- durable queue infrastructure only if a specific workload requires it.

Do not introduce these features merely because Redis supports them.

## 11. Redis connection lifecycle

The Gateway should create Redis infrastructure once during application startup and close it during graceful shutdown.

It should not create a new Redis client for every Telegram update.

## 12. Performance principle

Redis should be placed where it reduces repeated PostgreSQL work or enables shared state.

Do not add Redis to every code path without measuring the cost and benefit.
