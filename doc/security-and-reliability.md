# Security and Reliability

## 1. Secrets

Bot tokens and database credentials must come from environment variables or a secure secret-management mechanism.

`.env` files containing secrets must not be committed.

Use `.env.example` for documented configuration names only.

## 2. Webhook authentication

Production webhook endpoints should use Telegram's supported webhook secret mechanism.

The secret must be validated before processing an update.

## 3. Input handling

Webhook payloads originate externally and must be treated as untrusted input.

The Gateway and bot modules must not assume that optional Telegram fields always exist.

## 4. Error isolation

Bot errors must be isolated:

```text
FortMe error
     │
     ▼
bot-level handler
     │
     └── Gateway remains alive
```

A fatal infrastructure failure is a separate class of failure.

## 5. Duplicate processing

Webhook retries and duplicate deliveries must be considered.

Operations with external side effects should use idempotency when required.

The implementation should define the identity used for duplicate detection before adding durable asynchronous processing.

## 6. Resource exhaustion

Resource-exhaustion protection is mandatory.

Controls include:

- bounded concurrency;
- bounded in-memory queues;
- Redis TTL;
- database pool limits;
- timeouts;
- per-bot limits where justified;
- monitoring.

## 7. Infinite loops

A known concern from legacy bots is uncontrolled loops.

The Gateway architecture must not allow a bot-specific loop to silently consume the entire Node.js process.

Development and production practices should include:

- explicit loop exit conditions;
- timers with cancellation;
- bounded retries;
- exponential backoff where applicable;
- watchdog/metrics for long-running tasks;
- bot-level resource monitoring.

## 8. Graceful shutdown

Shutdown should be explicit and ordered:

```text
signal
  ↓
stop intake
  ↓
drain safe work
  ↓
close Redis
  ↓
close PostgreSQL
  ↓
close Fastify
  ↓
exit
```

## 9. Dependency failures

Redis and PostgreSQL failures must have explicit policies.

A temporary Redis failure should not create an uncontrolled PostgreSQL request storm.

A PostgreSQL failure should fail operations that require persistent data rather than silently returning invalid state.

## 10. Production principle

Reliability is part of performance.

A system that is fast under normal traffic but can exhaust memory during a burst or failure is not considered operationally performant.
