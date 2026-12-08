---
title: Common numbers in distributed system design
summary: The numbers worth memorizing for system design interviews: conversions, data sizes, latencies, machine sizes, per-node capacity and availability, plus the thresholds where they change the design.
---

These are the numbers to have in your head during the [estimation phase](tutorials/interview-format/#2-estimation). Aim for the right order of magnitude: within 2–3× is fine, 100× off is a red flag. Round hard, say "roughly", and end every number with a decision: *"about 10K writes/s, so one primary is enough."*

## Conversions

| Quantity | Value |
|---|---|
| Seconds per day | 86,400 ≈ **10⁵** |
| Seconds per year | ~31.5M ≈ **3 × 10⁷** |
| 1M / 100M / 1B / 10B per day | ~12 / ~1.2K / ~12K / ~120K per second |
| KB / MB / GB / TB / PB | 10³ / 10⁶ / 10⁹ / 10¹² / 10¹⁵ bytes |
| 1 Gbps | 125 MB/s (network is in bits: divide by 8) |
| 1 GB/s sustained | ~86 TB/day |

**Remember:** per-day ÷ 10⁵ = per-second.

## Formulas

| Estimate | Formula |
|---|---|
| Average QPS | events per day ÷ 10⁵ |
| Peak QPS | 2–3× average; 10×+ for launches and live events |
| Storage per year | records/day × bytes × 3 replicas × 365 |
| Concurrency (Little's Law) | QPS × time per request: 10K/s × 50 ms = 500 in flight |
| Nodes | peak ÷ (per-node capacity × 0.6) + spares |
| Availability of a chain | multiply: 0.999 × 0.999 × 0.999 ≈ 99.7% |
| Availability of independent replicas | 1 − (1 − a)ⁿ: two 99% replicas → 99.99% |
| Requests hitting a slow backend | 1 − 0.99ᴺ: fan out to 100 backends → 63% |

## Data sizes

| Item | Size |
|---|---|
| int / bigint / timestamp | 4 / 8 / 8 bytes |
| UUID | 16 bytes (36 characters as text) |
| Session ID, 128 random bits | 16 bytes (22 characters Base64url, 32 hex) |
| Storage overhead per small row or key | ~100 bytes on top of the data |
| Metadata row | 100 bytes–1 KB |
| Chat message or post | ~1 KB |
| API JSON response | 1–10 KB |
| Image: thumbnail / photo | 10–50 KB / 200 KB–2 MB |
| Audio / 1080p video | ~1 MB / ~40 MB per minute |
| Embedding (1,536 dims, fp32) | 6 KB |
| LLM token | ~4 characters, ~0.75 words |

**Remember:** a 32-byte record (session ID + user ID + timestamp) costs ~100 bytes once stored. Small records are mostly overhead.

## Latency

| Operation | Latency |
|---|---|
| Memory reference | 100 ns |
| Read 1 MB from memory | ~10–50 µs |
| SSD random read | ~100 µs |
| Read 1 MB from SSD | ~0.5 ms |
| HDD seek | ~10 ms |
| Round trip, same zone / across zones | ~0.5 ms / ~1–2 ms |
| Redis GET | ~1 ms |
| Indexed database read | ~1–5 ms |
| Kafka produce (`acks=all`) | ~5–20 ms |
| S3 GET, small object | ~100–200 ms |
| Round trip across regions (US coasts / US↔Europe / US↔Asia) | ~65 / ~80 / ~150 ms |
| New HTTPS connection | +2 round trips (TCP + TLS 1.3) |
| LLM time to first token | 0.2–2 s |
| User perception | 100 ms feels instant, 1 s keeps flow, 10 s loses attention |

**Remember:** memory → SSD → cross-region is roughly **100 ns → 100 µs → 100 ms**, 1,000× per step. Light in fiber covers 100 km per millisecond of round trip, so no design beats ~70 ms between New York and London.

## Typical machine

| Resource | Typical server | Large server |
|---|---|---|
| CPU | 32–64 cores (64–128 vCPUs) | 192+ vCPUs |
| RAM | 128–512 GB | 1–2 TB; high-memory machines reach tens of TB |
| RAM per vCPU (cloud instance families) | 2 / 4 / 8 GB for compute- / general- / memory-optimized | |
| Local NVMe SSD | 1–8 TB per drive | 30–100+ TB on storage-optimized machines |
| HDD | 20–30 TB per drive | Dense storage servers hold 1 PB+ |
| Network | 10–25 Gbps | 100–200 Gbps |

**Remember:** one big machine is about **100 cores, 1 TB of RAM, 10s of TB of SSD and 100 Gbps**. If the working set fits in ~1 TB, it can live in memory on one box plus a replica.

## Capacity per node

| Component | Rough capacity |
|---|---|
| Load balancer or L7 proxy | 10K–100K req/s |
| App server | ~10K req/s (Python or Node: ~1–5K) |
| PostgreSQL or MySQL primary | ~5–10K writes/s, ~10–100K reads/s, 100s of connections |
| Redis shard | ~100K ops/s |
| Cassandra node | ~10K+ writes/s |
| DynamoDB partition | 3,000 reads/s and 1,000 writes/s |
| Kafka | ~10 MB/s per partition, 100s of MB/s per broker |
| Elasticsearch node | 1–10K documents indexed/s |
| S3 | 3,500 writes/s and 11,000 reads/s per prefix |
| WebSocket server | 100K–1M open connections |
| SSD / HDD | 100K+ IOPS / ~100–200 IOPS |

**Remember:** plan for 50–70% utilization. At 90% busy, queueing makes average latency ~10× the service time.

## Limits

| Limit | Value |
|---|---|
| DynamoDB item | 400 KB |
| SQS message | 1 MiB |
| Kafka message (default) | ~1 MB |
| S3 single PUT | 5 GB (multipart above) |
| PostgreSQL `max_connections` (default) | 100 |

**Remember:** large payloads go in object storage; the message or row carries a pointer.

## Availability

| Availability | Downtime per year | Per month |
|---|---|---|
| 99% | 3.65 days | 7.3 hours |
| 99.9% | 8.8 hours | 43.8 minutes |
| 99.95% | 4.4 hours | 21.9 minutes |
| 99.99% | 53 minutes | 4.4 minutes |
| 99.999% | 5.3 minutes | 26 seconds |

**Remember:** four nines leaves 4 minutes a month, too short for a human to respond, so recovery must be automatic. Disks fail at ~1–2% a year, so at 100K disks expect several failures every day. S3 is designed for 11 nines of durability.

## Thresholds that change the design

| When | Change the design to |
|---|---|
| Writes above ~10K/s | Shard or use an LSM store (Cassandra, DynamoDB); buffer writes through a queue |
| Writes above ~100K/s | Log-first (Kafka) with stream processing |
| Reads above ~10K/s | Add a cache tier; a 99% hit rate cuts database load 100× |
| Reads above ~1M/s | Layered caches and a CDN; handle hot keys |
| Data above ~1–10 TB | Partition by key, tenant or time; archive old data |
| Data above ~1 PB | Object storage plus a metadata database |
| Connections above ~10K | Dedicated connection gateway tier |
| p99 target under ~10 ms | Serve from memory; no cross-service hops |
| Work longer than ~1 s | Go asynchronous: queue, worker, then poll, webhook or stream |
| 99.99% or higher | Automated failover, cells or multiple regions |

## Scale anchors

Sanity-check your estimates against real systems:

| System | Scale |
|---|---|
| Google Search | 5 trillion+ searches/year ≈ 160K/s |
| ChatGPT | 2.5 billion prompts/day ≈ 29K/s (2025) |
| WhatsApp | ~100 billion messages/day ≈ 1.2M/s |
| Twitter, 2013 | ~5.8K tweets/s average; 143K/s record peak (25×) |
| Amazon S3 | 500 trillion+ objects, 200M+ requests/s (2026) |

**Remember:** even the largest services take 10⁵–10⁶ requests per second at the front door.

## Sources

- Jeff Dean, [Numbers everyone should know](https://www.cs.cornell.edu/projects/ladis2009/talks/dean-keynote-ladis2009.pdf), and Colin Scott's [interactive latency chart](https://colin-scott.github.io/personal_website/research/interactive_latency.html)
- Dean and Barroso, [The Tail at Scale](https://research.google/pubs/the-tail-at-scale/); Nielsen, [response times: the 3 important limits](https://www.nngroup.com/articles/response-times-3-important-limits/)
- [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html); [PostgreSQL page layout](https://www.postgresql.org/docs/current/storage-page-layout.html)
- AWS: [S3 performance](https://docs.aws.amazon.com/AmazonS3/latest/userguide/optimizing-performance.html), [DynamoDB partitions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-partition-key-design.html), [DynamoDB constraints](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Constraints.html), [SQS quotas](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/quotas-messages.html)
- [Google SRE book, availability table](https://sre.google/sre-book/availability-table/); [Backblaze drive stats](https://www.backblaze.com/cloud-storage/resources/hard-drive-test-data)
- Scale: [Google](https://blog.google/products/ads-commerce/ai-personalization-and-the-future-of-shopping/), [ChatGPT prompts](https://techcrunch.com/2025/07/21/chatgpt-users-send-2-5-billion-prompts-a-day/), [WhatsApp](https://s21.q4cdn.com/399680738/files/doc_financials/2020/q3/FB-Q3-2020-Earnings-Call-Transcript.pdf), [Twitter record](https://blog.x.com/engineering/en_us/a/2013/new-tweets-per-second-record-and-how), [Amazon S3](https://aws.amazon.com/blogs/aws/twenty-years-of-amazon-s3-and-building-whats-next/)
