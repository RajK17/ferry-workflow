# Interview study guide

Questions to practice after reading the code and [REVIEW.md](REVIEW.md).

- A worker finishes a task but crashes before marking it done. What happens?
- Why `SKIP LOCKED`? What would happen without it?
- How do you pick the lease and heartbeat timeouts?
- What does "exactly-once" mean here? Delivery is at-least-once. Idempotent effects are required for the side effect to happen once.
- How would this scale to 100 workers? Where is the bottleneck? (See [ARCHITECTURE.md](ARCHITECTURE.md).)
- What happens today if a worker loses its lease while the handler is still running?