# Observability

## 1. Purpose

Because multiple bots share one runtime, observability must identify which bot and which operation is responsible for resource consumption.

A shared process must not become a black box.

## 2. Required dimensions

At minimum, logs and metrics should include:

- bot ID;
- webhook route;
- Telegram chat ID when safe and appropriate;
- operation/command;
- correlation ID;
- processing duration;
- success/failure;
- Redis cache hit/miss;
- PostgreSQL lookup;
- queue/scheduler state.

## 3. Webhook metrics

Per bot:

```text
webhook_requests_total
webhook_errors_total
webhook_processing_duration
```

Example dimensions:

```text
bot=fortme
bot=guardaoi
```

## 4. Concurrency metrics

The scheduler should expose:

```text
active_tasks
waiting_tasks
rejected_tasks
processing_duration
```

If queues are introduced:

```text
queue_depth
queue_wait_duration
```

## 5. Redis metrics

Track:

```text
cache_hits
cache_misses
cache_errors
cache_latency
invalidations
```

A cache hit ratio should be measured rather than assumed.

## 6. PostgreSQL metrics

Track:

- configuration queries;
- query latency;
- pool usage;
- pool exhaustion;
- connection errors.

The current project uses a shared PostgreSQL pool, so pool behavior should be observed at Gateway level.

## 7. Memory metrics

The Gateway should monitor:

```text
process RSS
heapUsed
heapTotal
external memory
event-loop lag
```

Periodic memory logging may be useful during early production validation.

## 8. Bot isolation

When memory or CPU usage increases, operators should be able to answer:

> Which bot is receiving the traffic?

and:

> Which bot is producing the expensive work?

This is one reason the bot-specific webhook routes are retained.

## 9. Correlation

Long-running work must retain correlation information.

For example:

```text
HTTP request
  correlationId=abc123
       │
       ▼
FortMe command
       │
       ▼
Python image job
       │
       ▼
completion
  correlationId=abc123
```

## 10. Alerts

Potential production alerts:

- sustained high memory;
- event-loop lag;
- repeated bot initialization failure;
- Redis unavailable;
- PostgreSQL pool exhaustion;
- excessive queue depth;
- webhook error rate increase;
- Python job backlog.

Alert thresholds should be established after baseline measurements.
