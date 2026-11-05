# Scalability

## 1. Scaling objective

The Gateway should scale from a single efficient process to multiple Gateway instances without requiring a rewrite of the bot modules.

## 2. Stage 1 — single instance

```text
             Bot Gateway
                  │
       ┌──────────┼──────────┐
       ▼          ▼          ▼
    FortMe     GuardaOi    OtherBot
       │          │          │
       └──────────┼──────────┘
                  │
              ┌───┴────┐
              ▼        ▼
           Redis   PostgreSQL
```

This is the initial target.

## 3. Stage 2 — horizontal scaling

```text
                  Load Balancer
                       │
             ┌─────────┴─────────┐
             ▼                   ▼
       Gateway #1           Gateway #2
             │                   │
             └─────────┬─────────┘
                       ▼
                     Redis
                       │
                       ▼
                  PostgreSQL
```

## 4. State rules

Any state that must be shared across Gateway instances must not exist only in a local Node.js `Map`.

Use:

- PostgreSQL for persistent truth;
- Redis for shared transient state;
- durable queues for work that must survive process failure, when required.

## 5. Telegram routing concern

The current design has one route per bot:

```text
/webhook/{botId}
```

Before deploying multiple Gateway instances, determine how Telegram webhook traffic will be distributed.

The system must prevent a situation in which two instances process the same logical update concurrently when the business operation requires ordering.

## 6. Bot runtime placement

A future deployment may choose one of several models:

### Shared bot runtime

Every Gateway instance loads the same active bot set.

### Partitioned bot runtime

Bots are assigned to specific Gateway instances.

### Hybrid

High-volume bots receive dedicated capacity while low-volume bots share instances.

The choice should be based on measurements, not assumptions.

## 7. Memory scaling

Horizontal scaling should not be used as a substitute for fixing leaks.

Before adding instances, monitor:

- RSS;
- heap used;
- heap total;
- event-loop lag;
- active bot count;
- cache size;
- pending work;
- queue depth.

If a bot has an uncontrolled loop, scaling may multiply the problem.

## 8. Graceful shutdown

Each instance must:

1. stop accepting new work;
2. allow safe in-flight work to complete;
3. close Redis;
4. close PostgreSQL pool;
5. close Fastify;
6. exit cleanly.

## 9. Capacity planning

The project should establish measurements for:

- memory per bot runtime;
- memory per active cache entry;
- webhook requests/sec;
- average and p95/p99 processing latency;
- PostgreSQL query rate;
- Redis hit ratio;
- concurrent work;
- Python job throughput.

Capacity limits should be based on those measurements.
