# Bot Lifecycle, Concurrency and Processing Order

## 1. Why concurrency is a first-class concern

Webhook requests can arrive concurrently.

The order in which responses complete is not necessarily the order in which commands were received.

For some operations, business correctness depends on processing order.

Example:

```text
User A → command 1
User A → command 2

command 2 may finish before command 1
```

If command 2 must logically occur after command 1, completion time cannot be used as the ordering mechanism.

## 2. Required properties

The Gateway must provide:

- bounded concurrency;
- deterministic ordering where business rules require it;
- no unbounded in-memory queue;
- backpressure;
- isolation between bots;
- fast webhook acknowledgement;
- explicit handling of retries/duplicates.

## 3. Do not use one global queue

A single queue for every bot would unnecessarily serialize unrelated work.

The preferred model is a partitioned execution strategy.

Conceptually:

```text
                    Bot Gateway
                         │
          ┌──────────────┼──────────────┐
          ▼              ▼              ▼
       FortMe         GuardaOi       OtherBot
          │              │              │
       queue(s)        queue(s)        queue(s)
```

The exact partition key must be chosen according to business semantics.

Possible keys include:

- bot ID;
- bot ID + chat ID;
- bot ID + community ID;
- another domain-specific ordering key.

## 4. Recommended ordering model

For operations that require strict order inside a Telegram chat:

```text
(botId, chatId)
```

can be used as the logical ordering key.

This permits:

```text
Chat A → command 1 → command 2 → command 3
```

to remain ordered while:

```text
Chat B → command X
```

can be processed independently.

This should be validated against the actual business rules before implementation.

## 5. Bounded concurrency

The Gateway must never create unlimited concurrent work.

Bad pattern:

```text
for every update:
    process(update) // unlimited concurrent promises
```

Target behavior:

```text
incoming updates
      │
      ▼
bounded scheduler
      │
      ├── active work
      └── bounded waiting work
```

When capacity is exhausted, the system must apply an explicit policy instead of allowing memory to grow without limit.

Possible policies:

- reject/acknowledge according to Telegram-safe webhook semantics;
- defer to a durable queue;
- apply per-bot limits;
- apply per-chat serialization.

The policy must be chosen per workload.

## 6. Webhook acknowledgement

Telegram webhook delivery has a response timeout.

Therefore, the Gateway must not keep the HTTP request open while waiting for expensive work such as image generation.

The target model is:

```text
Webhook request
    │
    ├── validate and accept
    ├── register/process update according to scheduler
    └── return HTTP response quickly
```

However, returning immediately does not mean that business processing can be unbounded.

The scheduler must still enforce concurrency and ordering.

## 7. Image-generation example

For `/colecao`:

```text
User
 │
 │ /colecao
 ▼
Telegram
 │
 ▼
/webhook/fortme
 │
 ▼
FortMe
 │
 ├── send progress notification
 │
 └── delegate image generation
             │
             ▼
           Python
             │
       generate image
             │
             ▼
       send image to user
             │
             ▼
       delete old notification
```

The progress message tells the user that generation may take several minutes.

The expensive image-generation operation is therefore decoupled from the Telegram webhook request.

## 8. Ordering and asynchronous work

An asynchronous operation must carry enough identity to complete the correct logical operation.

At minimum, the processing context should be able to correlate:

- bot ID;
- Telegram chat ID;
- Telegram user ID where relevant;
- original message ID;
- operation ID/job ID.

This correlation allows Python to complete work without relying on the original HTTP request remaining alive.

## 9. Duplicate updates

Webhook systems must assume that retries or duplicate deliveries can occur.

Operations with side effects should therefore be designed for idempotency where practical.

The implementation should define an update/job identity strategy before durable queues or multi-instance deployment.

## 10. Failure handling

If a bot task fails:

```text
FortMe task
    │
    ├── success → complete
    └── failure → record error
                     │
                     └── Gateway remains alive
```

One task failure must not terminate the entire Node.js process.

## 11. Memory safety

Queues are also memory.

Therefore:

> A queue without a bound is a memory leak waiting to happen.

Any in-process scheduler must have explicit limits.

If the expected workload can exceed those limits, work must move to durable external infrastructure rather than accumulating indefinitely in Node.js memory.

## 12. Implementation direction

Start with:

1. per-bot execution boundaries;
2. per-chat serialization where strict ordering is required;
3. bounded concurrency;
4. correlation IDs;
5. explicit duplicate/idempotency strategy;
6. metrics for queue depth and processing latency.

Only introduce a durable broker when the workload actually requires it.
