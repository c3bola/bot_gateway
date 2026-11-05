# Documentation

This directory describes the target architecture of the FNBR Bot Gateway.

The previous Strategy Pattern and Cache-Aside ADRs were intentionally removed from the target documentation set. Their useful concepts are incorporated into the architecture and implementation plan without presenting implementation details as immutable architectural decisions.

Documents:

- `architecture.md` — system responsibilities and boundaries.
- `bot-lifecycle.md` — webhook lifecycle, ordering, concurrency and asynchronous processing.
- `redis.md` — Redis role, cache design and invalidation.
- `scalability.md` — horizontal scaling path.
- `observability.md` — metrics and operational visibility.
- `security-and-reliability.md` — security, resource exhaustion and failure handling.
- `implementation-plan.md` — implementation instructions and acceptance criteria for the remaining work.
