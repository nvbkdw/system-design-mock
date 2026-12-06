---
title: "Sticky routing: pick the design by what breaks on the wrong server"
summary: When a user or tenant must return to the same servers: five ways to make routing sticky, how mod-N, ring, rendezvous, jump and Maglev hashing behave as the fleet changes, and how to choose by what a misrouted request breaks.
date: 2026-12-05
tags: [routing, consistent hashing, sharding, multi-tenant]
---

**Sticky routing**, also called sticky sessions or session affinity, sends every request that shares a key to the same server or the same group of servers. The key can be a user, a browser session, a tenant or a document. A plain load balancer treats servers as interchangeable and picks any healthy one for each request. Sticky routing gives up part of that freedom on purpose, because one server holds something the others don't.

System designs use it for four reasons:
- **In-memory sessions.** A web app that keeps sessions in process memory needs each browser to return to the server that created its session. Load-balancer cookies exist for this case.
- **Cache locality.** A server that already holds a user's data answers faster and spares the database a read. Distributed caches route each key to the node that caches it. Consistent hashing was introduced for exactly this, in a 1997 paper on distributed web caching (Karger et al.).
- **Single ownership.** Some state must have exactly one writer, such as a document that several people edit live, a shard's primary, or a game room. Every request for that state has to reach its owner. Sharded services such as Google's Slicer and Meta's Shard Manager assign each key an owner and route to it, and so do AWS's cell-based architectures.
- **Tenant isolation.** Confining each tenant to a few servers limits how far a noisy or crashing tenant can spread. Grafana Mimir does this for tenant queries.

Stickiness has costs. Tying keys to servers means a hot key overloads its server, and every failure, deploy or scale-out has to move some keys, along with whatever state came with them. How tightly to tie them depends on the reason, so the question that picks the design is **what breaks when a request lands on the wrong server?**

- **The user's session, which lives in one server's memory.** Pin the browser to that server with a load-balancer cookie. This is what most people mean by sticky sessions, and its cost is that a server's failure logs its users out.
- **Nothing, after a session lookup.** Don't make routing sticky. Put the session in a shared store and let any server answer.
- **A cold cache.** Hash the key so every gateway picks the same destination. Use a hash that moves only the keys it must. Growing from 10 to 11 servers moved 90,876 of 100,000 keys under `hash % N`, and 9,040 under rendezvous hashing.
- **Isolation.** A bad tenant whose requests can reach any server can hurt every other tenant. Give each tenant a small, repeatable subset of servers, which is called shuffle sharding.
- **A second writer.** Stickiness is now a correctness property. Record each key's home cell in a directory, and fence the old owner every time you move one. A hash can't do this, because it reassigns owners whenever membership changes, without moving any data.

One example runs through the post, and it starts with the most common case. Ana logs in to a web app that runs on a pool of web servers behind a load balancer. The server that handled her login keeps her session in memory, so her next request has to come back to it. The example then grows in two steps. First, the app caches each user's data in memory, and Ana uses it from her laptop and her phone. Then Ana and her teammates edit documents together in a shared workspace, `t42`. Each step makes a misroute more expensive.

**Who this is for.** You know L7 load balancers, cookies and sessions, and sharding by `hash % N`. You've heard of consistent hashing, maybe while preparing for a system design interview, but you haven't designed affinity routing. By the end you should be able to choose a stickiness mechanism from what a misroute would break, predict how many keys each hashing algorithm moves when the fleet changes, and list what exclusive ownership needs beyond routing.

**How to read this post.** It's laid out as a reference: the options, then the hashing algorithms, then the trade-offs between them, then a decision table. Numbers about key movement and balance come from a deterministic experiment on 100,000 synthetic keys. The experiment sends no requests, so it measures where keys map, not latency or bytes copied. Its script and full output are in the [appendix](#appendix-reproduce-the-numbers). Claims about products cite their documentation. Where I reason beyond what a source or the experiment shows, the claim is marked *(inference)*. L4 connection tracking, DNS and geographic steering, and database replication protocols are out of scope.

---

## Requirements: from one user's session to a shared workspace

Every option below is judged against these requirements, so they come first. They come in three stages, from the most common use of sticky routing to the most demanding. Each stage keeps the requirements of the stages before it.

The example is a web app for collaborative documents. Requests go from the browser, through a fleet of HTTP gateways (load balancers that can read HTTP), to a pool of web servers. Servers come and go every day as deploys replace them and autoscaling adds them.

1. **Ana's session: the common case.** Ana logs in, and the server that handled the login, `web-3`, keeps her session in memory. The session holds who she is and a draft she hasn't saved yet. Her browser holds a session cookie.
   - **Requirement:** every request from her browser reaches `web-3`, or her session survives landing somewhere else.
   - **A misroute breaks:** her login and her draft. She's logged out.
2. **Ana's data, on any device.** Each server keeps a warm in-memory cache of some users' documents and permissions, so repeat requests skip the database. Ana uses the app on her laptop and her phone, which hold different session IDs.
   - **Requirement:** both devices reach the server that holds her cache. That has to hold across new logins and gateway restarts, and while the pool grows from 10 servers to 11.
   - **A misroute breaks:** nothing visible. It costs a cold cache: slower responses and extra database reads.
3. **A shared workspace with one writer.** Ana and her teammates edit documents in workspace `t42` live, and the live state of each document must have exactly one writer. At this stage the servers are grouped into **cells**. A cell is a group of servers plus the storage for the workspaces it serves, and it can fail without taking other cells down with it. AWS calls this a cell-based architecture ([AWS cells][cells]). Workspace `t42` lives in `cell-7`, which has three web servers.
   - **Requirement:** every collaborator's requests for `t42` reach `cell-7` until an operator moves `t42`, and a move never leaves two writers.
   - **A misroute breaks:** correctness. Two writers can lose each other's updates.

Two requirements apply at every stage:
- **Skewed load:** users and workspaces are uneven, and one key can send a large share of all traffic.
- **Isolation:** one key's bad requests shouldn't take down every server.

### The routing key follows the state

Choose what the mechanism keys on before choosing the mechanism, because the key decides which requests can ever meet. Key on whatever the server holds:
- **Session state (stage 1):** the session, which the browser identifies with a cookie such as `Cookie: __Host-sid=...`. Only requests from that browser meet. A second device starts a separate session, and so does a new login.
- **A per-user cache (stage 2):** the user ID, which the gateway derives after it authenticates the request. The laptop and the phone hold different session IDs but resolve to the same user, so their requests meet.
- **Shared state (stage 3):** the workspace ID, so every collaborator reaches the same owner. Use a document ID instead if the application can safely serve one workspace from several places.

An anonymous visitor has no user ID. A random first-party cookie gives one browser affinity until the cookie is cleared ([MDN Set-Cookie][set-cookie]). OWASP recommends rotating the session ID at login ([OWASP session management][session]). If you route by hashing the session ID, that rotation changes the route at login. A load-balancer cookie and a user ID don't change. Finally, have the gateway drop any internal routing header a client sends, so a client can't choose its own server.

## The options: where the choice lives, and how strong it is

The next request from Ana's browser may reach a different gateway than the last one did. That gateway has to reach the same decision, so each option is an answer to "how does it know?" Either the browser carries the choice, the network address implies it, a hash recomputes it, or a shared record stores it. The options also differ in strength. A **soft** affinity is a preference: breaking it costs latency. A **hard** affinity is ownership: breaking it costs correctness.

### No stickiness: keep state where every server can read it

The cheapest sticky routing is none. If no server holds state that another server can't cheaply rebuild, any server can answer any request.

- **How it works:** keep the session in a shared store, or in a signed token that the gateway verifies locally. Balance each request independently. Envoy's least-request balancer, for example, "selects N random available hosts as specified in the configuration (2 by default) and picks the host which has the fewest active requests" ([Envoy load balancers][envoy-lb]).
- **What it survives:** everything on the requirements list, because no routing choice exists to lose.
- **What it costs:** every request reads the session store, so the store's latency is added to every request and its availability becomes the app's. A signed token avoids the store, but you can't revoke it before it expires unless you keep a list of revoked tokens.
- **Where it breaks:** when the state is large. A session fits in a store lookup. A warm copy of a user's documents and permissions doesn't.
- **Fits:** stage 1, once the session is out of server memory. For many applications, login continuity is the whole requirement.

### Load-balancer cookie: the browser carries the choice

This is what most people mean by sticky sessions, and it's the most common form of sticky routing. The load balancer pins Ana's browser to `web-3`, the server that holds her session, and the application doesn't change.

- **How it works:** the load balancer picks a server or pool and encodes the choice in a cookie. AWS Application Load Balancer (ALB) uses two cookies:
  - `AWSALB`, a duration-based cookie that pins a browser to one target ([ALB target group attributes][alb-target]);
  - `AWSALBTG`, which "encodes information about the selected target group" in a weighted forward action ([ALB listener rules][alb-groups]). Its duration can be "1-604800 seconds (7 days)" ([ALB API][alb-ttl]).

  Google Cloud's strong cookie affinity also works by "encoding the selected instance or endpoint in the value itself" ([Google Cloud request distribution][gcp]).
- **What it survives:** a load balancer restart, because the choice is in the cookie, not in the balancer's memory. Google Cloud says its strong cookie affinity "is not affected when autoscaling adds a new instance to a managed instance group."
- **Where it breaks:**
  - A new device or a cleared cookie gets a fresh choice.
  - When the pinned target is deregistered or unhealthy, ALB picks a new one ([ALB target group attributes][alb-target]). Any session state held in the old server's memory is gone.
  - Existing cookies keep pointing at old servers, so a server added during a traffic spike receives only new sessions.
  - For weighted groups, if "one of the target groups is empty or has only unhealthy targets, the load balancer does not automatically fail over to a target group with healthy targets" ([ALB listener rules][alb-groups]).
- **A variant:** the balancer remembers the choice instead of the browser. HAProxy's stick tables do this, and "a peers section enables the replication of stick table data between two or more load balancers" ([HAProxy stick tables][haproxy]). Without replication, a choice kept in one proxy's memory lasts only as long as requests keep going through that proxy.
- **Fits:** stage 1 with sessions in server memory, when losing a server's sessions on failure or redeploy is acceptable. It's also the way to pin one browser to a canary or rollout cohort.

### Source IP: the network address is the key

This option needs nothing from HTTP, which makes it tempting at layer 4. It keys on the network, though, not on the user.

- **How it works:** the balancer maps the client's IP address to a server. Kubernetes offers it as `Service.spec.sessionAffinity: ClientIP`, with a timeout whose "default value is 10800, which works out to be 3 hours" ([Kubernetes virtual IPs][k8s]).
- **Where it breaks:**
  - A phone that moves from Wi-Fi to a cellular network gets a new address, and with it a new server.
  - Behind a NAT or proxy, "the packet source IP address might not match an IP address associated with the original client" ([Google Cloud request distribution][gcp]). A whole office can arrive as one client, and its server gets that office's combined traffic.
- **Fits:** clients with stable, distinct addresses, where the balancer can't read HTTP. It doesn't fit user or tenant identity.

### Hash of the routing key: every gateway recomputes the choice

This option needs no stored state. Every gateway that has the same list of servers and the same hash function computes the same answer for Ana's user ID, `user-42`.

- **How it works:** after authentication, the gateway hashes the routing key over the list of destinations. The destination can be a server in a pool, or a whole cell.
- **What it survives:** a second device and a new login, when the key is the user ID. It also survives a gateway restart. When the destination is a cell, replacing the servers inside it changes nothing.
- **Where it breaks:**
  - A fleet change moves some keys. How many depends on the algorithm, and it ranges from 9% to 91% in the [next section](#hashing-algorithms-how-many-keys-move-when-the-fleet-changes).
  - Gateways that see different membership disagree (see [Agreement](#agreement-every-gateway-must-see-the-same-membership)).
  - It balances keys, not traffic.
  - It moves no data.
- **Fits:** stage 2, and soft affinity in general, where a misroute costs a cache miss.

### Subset (shuffle sharding): a small, repeatable set of servers per tenant

A single destination caps a tenant at one server's capacity, and the whole fleet exposes every server to one bad tenant. A subset sits between the two.

- **How it works:** a hash picks *k* of the *N* servers for each tenant, and each request is balanced across the tenant's subset. Grafana Mimir caps the queriers for one tenant this way: "only the specified number of queriers are eligible to execute queries for a given tenant" ([Grafana Mimir shuffle sharding][mimir]).
- **Why it's stable:** in Mimir, "adding or removing an instance from the hash ring leads to, at most, only one instance changed in each tenant's shard."
- **Why it isolates:** Mimir documents a "query of death," a query that crashes every querier that runs it. Without a limit, "this cascading failure can potentially result in all running queriers to crash, one by one." Mimir also adds an experimental delay (`-query-frontend.querier-forget-delay`) before it hands a crashed querier's tenant to a replacement.
- **Where it breaks:** a subset caps a tenant's burst capacity, and subsets overlap. In the experiment, 70.7% of keys share at least one server with a given key (see [Isolation](#isolation-subsets-contain-a-bad-tenant-but-they-overlap)).
- **Fits:** soft affinity combined with tenant isolation.

### Directory of home cells: a shared record holds the choice

This is stage 3's option. It's the only one that can express "cell 7 *owns* `t42`," because it's the only one in which a move happens deliberately rather than as a side effect of membership.

- **How it works:** at provisioning, write a placement record such as `t42 → (cell-7, generation 18)` to an authoritative store. AWS's guidance keeps the "user to cell mapping" in DynamoDB ([AWS cell-based architecture guidance][dynamodb]). Gateways serve lookups from memory. In one AWS design, "the cell mapping lives in memory on the router," and a listener refreshes that memory whenever the mapping file in S3 changes ([AWS in-memory cell router][in-memory]).
- **What it survives:** everything on the requirements list. Adding a cell moves zero workspaces, so you have to place new tenants there or migrate existing ones on purpose.
- **What it costs:** AWS calls it "a highly flexible yet expensive approach," with a "critical read and write dependency on the mapping table" ([AWS full mapping][mapping]). You run a placement control plane, keep every gateway's copy consistent, and move data safely.
- **Fits:** hard affinity, along with targeted moves, dedicated capacity for a large tenant, and data residency.

### The options side by side

| Option | Where the choice lives | Second device | Gateway restart | Servers replaced | Cell or server added | Can mean "exclusive owner" |
|---|---|---|---|---|---|---|
| No stickiness | Nowhere: state is shared | Yes | Yes | Yes | Nothing to move | No: the store owns state |
| LB cookie to a server (sticky sessions) | Browser | No | Yes | No: re-picked, and in-memory sessions are lost | Old pins stay; new servers get new sessions only | No |
| LB cookie to a pool | Browser | No | Yes | Yes | New pools get new sessions only | No |
| Source IP | Client's address | No | Depends on the balancer | Depends on the balancer | Depends on the balancer | No |
| Hash of routing key | Recomputed by each gateway | Yes, if keyed on the user | Yes | Yes, if the destination is a cell | About 1/(N+1) of keys move | No |
| Subset | Recomputed by each gateway | Yes | Yes | Yes | About k/(N+1) of subsets change one member | No |
| Directory | Shared record | Yes | Yes | Yes | Nothing moves until you move it | Yes, with generations and fencing |

## Hashing algorithms: how many keys move when the fleet changes

If you choose the hash or the subset option, the algorithm decides what each fleet change costs. In stage 2, every moved key is a cold cache at its new server. If destinations own data, every moved key is a migration. The best any algorithm can do is **minimal disruption**: when a server is added, only the new server's fair share of keys moves to it (about 1/(N+1)). When a server is removed, only that server's keys move.

I measured six algorithms on the same input:
- 100,000 user IDs, `user-0` through `user-99999`;
- 10 servers, `server-0` through `server-9`;
- two changes: add `server-10`, or remove `server-3`;
- the same hash everywhere: an 8-byte BLAKE2b digest.

For 10 to 11 servers, minimal disruption moves about 9,091 keys when a server is added and about 10,000 when one is removed. "Busiest/mean" is the busiest server's key count divided by the average. The same numbers apply when the destinations are cells. The [appendix](#appendix-reproduce-the-numbers) has the script.

### `hash % N`: perfect balance, until N changes

`servers[hash(key) % N]` spreads keys almost perfectly: the busiest server held 1.011 times the mean. Changing N, however, moves almost every key:
- **Adding server 11:** 90,876 of 100,000 keys moved.
- **Removing one server:** 90,087 moved.

A key keeps its server only when `hash % 10` equals `hash % 11`, which happens for 1 in 11 hash values. That leaves 90.9% of keys to move, which matches the measurement. Use `% N` only where N never changes, such as a fixed number of buckets (see [Directory size](#directory-size-hash-into-fixed-buckets-then-place-the-buckets)).

### Ring hash: minimal movement, if each server gets enough points

Ring hashing (Karger et al., 1997) places each server at several points on a circle of hash values, and a key belongs to the first server point clockwise from the key's hash:

```python
points = sorted((h(f"{server}#{i}"), server) for server in servers for i in range(points_per_server))
def ring_lookup(key):
    i = bisect.bisect([p for p, _ in points], h(key))   # first point clockwise
    return points[i % len(points)][1]
```

A new server takes arcs only from its neighbors, so no key ever moves between two servers that both still exist (0 such moves in the experiment). How many points each server gets decides how even the arcs are:
- **One point per server:** the arcs are wildly uneven. The busiest server held **2.46 times** the mean. Removing `server-3` moved 24,597 keys, because its single point happened to own almost a quarter of the circle.
- **100 points per server:** the busiest server held **1.21 times** the mean, still 21% above average. Adding `server-10` moved 10,890 keys, more than its fair share of 9,091, because its points happened to cover 10.9% of the circle. Removing `server-3` moved 9,546. The same unevenness that limits balance also makes each fleet change's churn hard to predict.

The points cost memory (servers × points), and a lookup is a binary search over them. To weight a server, give it more points. Envoy implements this algorithm as `RING_HASH` ([Envoy load balancers][envoy-lb]).

### Rendezvous hashing: every server bids, the highest score wins

Rendezvous hashing is also called highest random weight (HRW) hashing (Thaler and Ravishankar, 1996). The gateway scores every server with a hash of the key and the server's name, then picks the highest score:

```python
def rendezvous(key, servers):
    return max(servers, key=lambda server: h(f"{key}:{server}"))
```

Here are the real scores (the hash divided by 2^64) for Ana (`user-42`) and another user when `server-c` joins `server-a` and `server-b`:

| User | `server-a` | `server-b` | New `server-c` | Route before → after |
|---|---:|---:|---:|---|
| `user-42` | 0.829 | 0.505 | 0.036 | `server-a` → `server-a` |
| `user-57` | 0.430 | 0.685 | 0.820 | `server-b` → `server-c` |

Adding `server-c` adds one new score per user, and the existing scores don't change. A user moves only if the new server outbids their current winner. `user-57` moves because 0.820 beats 0.685, and Ana stays, so her cache stays warm. No user can move from `server-a` to `server-b`. With equal weights, the new server wins for about 1/(N+1) of keys. In the experiment, it won 9,040 of 100,000 keys against an expected 9,091.

In the experiment, rendezvous hashing behaved like this:
- **Disruption:** minimal, with 0 keys moved between surviving servers.
- **Balance:** the busiest server held 1.024 times the mean, with no points to tune.
- **Cost:** no stored state, but one hash per server on every lookup. That's cheap for tens of servers, and it can be cached per key when there are thousands *(inference)*.

The same scores give you two more features:
- **Top-k subsets:** keep the *k* highest scores instead of one. Going from 10 to 11 servers changed 27,346 of the 100,000 top-3 subsets (expected 3/11, or 27.3%), and every changed subset lost exactly one member. This is the subset option's algorithm, and it has the same stability property Mimir documents.
- **Weights:** score each server as `-weight / ln(hash / 2^64)`. With `server-0` at weight 2 and the others at 1, `server-0` received 18.2% of the keys, matching its target of 2/11.

RFC 2991 compares methods for spreading traffic over multiple next hops and concludes that "the use of HRW is recommended over the other methods mentioned herein" ([RFC 2991][rfc2991]).

### Jump hash: no memory, near-perfect balance, numbered buckets only

Jump consistent hash (Lamping and Veach, 2014) computes a bucket number from the key alone, in a few lines and with no stored state:

```python
def jump(key_hash, num_buckets):
    b, j = -1, 0
    while j < num_buckets:
        b = j
        key_hash = (key_hash * 2862933555777941757 + 1) % 2**64
        j = int((b + 1) * ((1 << 31) / ((key_hash >> 33) + 1)))
    return b
```

The busiest bucket held 1.018 times the mean, and growing from 10 to 11 buckets moved 8,911 keys. The catch is in the output. It's a bucket *number* from 0 to N-1, not a server name. You can add or remove only the highest-numbered bucket. Removing bucket 9 moved 10,175 keys, as expected, but jump hash has no way to express removing `server-3`. Instead you keep bucket 3 and point it at a replacement server. That makes jump hash a good fit for numbered shards whose replicas are replaced underneath them. It's a poor fit for a list of servers that fail in arbitrary order.

### Maglev: constant-time lookup, a little extra churn

Maglev comes from Google's software network load balancer (Eisenbud et al., NSDI 2016). Each server fills slots in a fixed-size lookup table (65,537 slots here) in its own pseudo-random order, so a lookup is a single array read: `table[hash(key) % 65537]`. Envoy reports "approximately 10x and 5x" faster table build and host selection than ring hash with a 256K-entry ring ([Envoy load balancers][envoy-lb]).

In exchange, Maglev isn't minimal. A fleet change also reshuffles some keys between surviving servers:

| Servers | Keys moved on add | Moves between surviving servers |
|---:|---:|---:|
| 10 | 9,307 | 238 |
| 100 | 1,740 | 696 |

At 100 servers, 696 of Maglev's 1,740 moves were unnecessary, and rendezvous hashing moved 954 keys in all. Envoy's own simulations show "approximately double the keys will move" compared with ring hash. Balance was 1.015 times the mean. Maglev fits per-request selection over many endpoints inside a proxy, where lookup speed matters more than a few extra cache misses.

### Bounded load: cap each destination's share of traffic

Every algorithm above balances *keys*. Bounded-load consistent hashing (Mirrokni, Thorup and Zadimoghaddam, 2016) caps each destination at *c* times the average load. A key whose first choice is full walks to the next destination in its order. In Envoy, `hash_balance_factor` sets the cap for ring hash and Maglev. Its minimum is 100, typical values are 120 to 200, and "when a request arrives for an upstream host that is currently serving at its max capacity, linear probing is used to identify an eligible host" ([Envoy consistent hashing config][bounded]). [Balance](#balance-equal-key-counts-don-t-mean-equal-traffic) below measures what bounded load buys and what it costs. Use it only when the second choice can also serve the request correctly.

### The algorithms side by side

| Algorithm | Keys moved, adding server 11 | Keys moved, removing `server-3` | Moves between surviving servers (add, 100 servers) | Busiest/mean | Lookup state | Can remove any server |
|---|---:|---:|---:|---:|---|---|
| `hash % N` | 90,876 | 90,087 | most keys | 1.011 | None | Yes, but nearly every key moves |
| Ring, 1 point per server | 11,666 | 24,597 | 0 by construction | 2.460 | N points | Yes |
| Ring, 100 points per server | 10,890 | 9,546 | 0 | 1.213 | 100 × N points | Yes |
| Rendezvous | 9,040 | 10,015 | 0 | 1.024 | None (N hashes per lookup) | Yes |
| Jump | 8,911 | Only the last bucket (10,175) | 0 by construction | 1.018 | None | No |
| Maglev, 65,537 slots | 9,307 | 10,296 | 696 | 1.015 | 65,537-slot table | Yes |

All six counts are counts of keys, not of traffic, and the next section shows why that difference matters.

## Trade-offs that decide the design

The options and algorithms differ along six axes. These are the things to argue about in a design review.

### Churn: a moved key costs a cold cache or a migration

What a moved key costs depends on what the destination holds:
- **A session in memory.** A moved key is a logged-out user. Under sticky sessions, keys move only when their server dies or drains, so a deploy that replaces every server logs out every user who has an in-memory session.
- **A cache.** A moved key costs one cold read. After 10 to 11 servers under rendezvous hashing, about 9% of users miss on their next request, and the backing store absorbs that surge. Under `% N`, 91% miss, which is nearly a cold restart of the whole tier.
- **Data the destination owns.** Every moved key is a migration (see [moving a workspace](#moving-a-workspace-without-two-writers)). With hash-based placement, membership decides *when* those migrations start. If one of 10 cells drops out of the membership list, for example after failing health checks, about a tenth of all workspaces change owner at once, and each one needs a migration *(inference)*. That's the strongest argument for a directory whenever placement means ownership.

### Balance: equal key counts don't mean equal traffic

In the experiment, I gave each of the 100,000 keys a Zipf(s=1) request rate and placed them on 10 servers with rendezvous hashing. The skew is an assumption, so measure your own from traffic logs.

| Placement | Busiest key's share of all traffic | Keys per server, busiest/mean | Traffic per server, busiest/mean | Traffic per server, quietest/mean |
|---|---:|---:|---:|---:|
| Rendezvous | 8.3% | 1.024 | 1.738 | 0.616 |
| Rendezvous with bounded load, cap 1.25 × mean | 8.3% | n/a | 1.250 | n/a |

The key counts are almost perfectly even, yet the busiest server carries 1.74 times the average traffic, and the quietest carries 62% of it. A dashboard of keys per server would look healthy. The signals to watch are per-server saturation, p99 latency, and the traffic share of the busiest keys.

Bounded load brought the busiest server to its cap of 1.25. To get there, it moved 7.3% of keys, carrying 13.3% of the traffic, off their first-choice server. That traffic gives up its cache affinity. Bounded load also assumes that any server can serve any key, so it's not an option for hard affinity.

Some keys don't fit on any one destination. Suppose a server sustains 2,000 requests per second for this request mix. A key that sends 3,000 requests per second, such as a large tenant or an API client, fits on no server, and balancing can't fix it. The options are:
- a larger subset;
- dedicated capacity;
- a finer routing key, such as document ID;
- admission control.

Meta's Shard Manager takes the larger-subset route for hot shards: it balances "multiple resources like compute, memory, and storage," and "hot shards can have more replicas to spread load" ([Meta Shard Manager][meta]).

### Isolation: subsets contain a bad tenant, but they overlap

How many servers a tenant can reach sets the blast radius of a bad tenant:
- **One destination per tenant:** a poison request takes down one server, along with every other tenant on it.
- **The whole fleet:** the poison can spread to every server, which is Mimir's query of death.
- **Top-3 subsets over 10 servers:** there are 120 possible subsets. In the experiment, 70.7% of keys shared at least one server with `user-0`, but only 0.82% shared all three. If `user-0` takes down its three servers, most keys lose one of their three servers, and fewer than 1% lose all three. A partly overlapping tenant degrades rather than fails, provided the rest of its subset has headroom *(inference)*.

### Agreement: every gateway must see the same membership

A hash is deterministic only over identical input. Suppose gateway A sees 10 healthy servers and gateway B has just marked `server-3` unhealthy. For about a tenth of keys, the two gateways pick different servers (the remove column above). For a cache, that's a few extra misses. For an owner, it's two writers.

Two rules keep gateways in agreement:
- **Hash over agreed membership.** Take the server or cell list from a control plane, not from each gateway's own health checks. When the destination is a cell or a subset, apply fast health checks *inside* it, so a brief failure removes a server from service without moving the key elsewhere.
- **Version the membership list and the directory.** Then any gateway can tell whether its copy is current.

### Ownership: a hash picks a destination; it doesn't move data or stop the old owner

When the cell owns `t42`'s writable data, routing becomes two decisions with different lifetimes. The first decision, which cell, changes only when an operator or controller moves the workspace. The second, which server within the cell, changes on every request. AWS calls the first decision cell routing ([AWS cell routing][router]).

**Figure 1. Two requests for `t42` reach two different web servers in the same cell. Only the first one consults the directory.**

```mermaid
sequenceDiagram
    participant B as Browser
    participant G as Gateway
    participant D as Placement directory
    participant W as Cell 7 web servers
    participant S as Cell 7 store
    B->>G: GET document, session cookie
    G->>G: Authenticate, resolve workspace t42
    G->>D: Look up t42 (cache miss)
    D-->>G: cell-7, generation 18
    G->>W: Forward to web server A
    W->>S: Read t42 document (generation 18)
    S-->>W: Document
    W-->>G: Response
    G-->>B: Response
    B->>G: Next request for t42
    G->>W: Cached placement, forward to web server B
    W-->>G: Response
    G-->>B: Response
```

The gateway's forwarding path is short:

```python
# Gateway pseudocode for a workspace that has already been provisioned
def route(request):
    principal = authenticate(request)
    workspace = authorize_workspace(principal, request)
    placement = placements.resolve(workspace.id)        # in-memory, versioned copy of the directory
    ready = discovery.ready_endpoints(placement.cell)
    if not ready:
        return cell_unavailable(placement.cell)         # don't spill an owned workspace to another cell
    backend = least_requests(ready)
    return proxy_to(backend, request, workspace.id, placement.generation)
```

Any server in the cell can serve `t42`, because durable state lives in the cell's store. Anything held only in one server's memory must be rebuildable.

**The generation is what fences the old owner.** A gateway with a stale directory copy can still forward a request to the old cell. Routing alone can't prevent that, so the store has to. Chubby's sequencers are the classic form: "The recipient server is expected to test whether the sequencer is still valid and has the appropriate mode; if not, it should reject the request" ([Chubby][chubby]). A generation carried in an HTTP header protects nothing until the store that commits writes checks it. The same goes for a route hint in a cookie. A valid signature authenticates an old hint just as well as a new one, so check the hint's generation too.

### Moving a workspace without two writers

A directory makes a move deliberate, but the move itself is still a protocol. Shopify's published shop mover is a concrete example ([Shopify shard balancing][shopify-move]):
1. It batch-copies the shop's rows with Ghostferry while the source keeps serving.
2. It "streams these changes from the source's binlog."
3. For cutover, it "waits for the reader locks to be released and acquires the writer lock." This is a multi-reader, single-writer lock kept in Redis.
4. "The routing table is updated to associate the shop with its new pod," and the lock is released.

In general form, for `t42` moving from `cell-7` to `cell-11`:
1. Copy a snapshot to `cell-11` while `cell-7` serves traffic.
2. Stream changes from `cell-7`'s log.
3. Block new writes at `cell-7`, and drain in-flight writes, including background jobs.
4. Apply the last changes.
5. Write `t42 → (cell-11, generation 19)` to the directory.
6. Open `cell-11` to writes. From now on, `cell-7`'s store rejects generation 18.

A gateway that reaches `cell-7` with generation 18 after step 6 gets a rejection. It refreshes its directory copy and retries. Retrying is safe for idempotent methods ([RFC 9110][http]). A mutation whose outcome is ambiguous needs deduplication in the application before it can be replayed.

Shopify's ingress shows the routing half of the same design. Sorting Hat "matches every request to a pod and adds a header to that request," and app servers use that header "to correctly connect the datastore" ([Shopify pods][shopify]). The owner of a shop's data stays fixed even though any web worker can serve any shop.

### Directory size: hash into fixed buckets, then place the buckets

A directory with one entry per workspace grows with the number of tenants. The middle ground keeps `% N` but makes N fixed:
1. **Hash every key into a fixed set of buckets,** for example `hash(workspace_id) % 4096`. Because the bucket count never changes, `% N` is safe here.
2. **Keep a small directory that maps buckets to cells:** 4,096 entries instead of millions.
3. **Move buckets, not keys.** Adding a cell moves only the buckets you reassign to it.

AWS's cell partitioning guide lists this method as "Naïve modulo mapping or fixed partition number," alongside full mapping and consistent hashing ([AWS cell partitioning][cell-partition]). The bucket size sets the smallest move you can make, so a tenant too large for one bucket's share needs its own override entry or a finer key. At this scale, a controller decides the moves from load signals. Google's Slicer ([Slicer][slicer]) and Meta's Shard Manager ([Meta Shard Manager][meta]) are published examples. Shard Manager also "can automatically detect server failures and network partition."

### Failures: what each design must survive

| Event | What to design and verify |
|---|---|
| A web server restarts, or a rollout starts | Stop sending new requests to the draining server, give in-flight requests a grace period, and serve new requests from healthy servers (in the same cell, at stage 3). With in-memory sessions, the server's users lose their sessions unless they live in a shared store. Test long-lived connections, such as WebSockets, as well as ordinary requests: an established connection stays on its server, and a reconnect routes from scratch. |
| A key becomes hot | Watch per-server and per-cell traffic, queue time, saturation and p99 latency, not keys per server. Choose bounded load (soft affinity only), a larger subset, dedicated capacity or a finer key. |
| Gateways hold different directory versions | Publish versioned updates and track how old each gateway's copy is. A gateway can keep serving routes it has already resolved during a directory outage, because the store still enforces ownership. A gateway that lacks a placement should return a retryable error rather than guess. |
| A whole cell is down | Rebuildable state can fail over to another cell that can read the source data, so budget for the surge of cold caches. Authoritative state follows the store's own failover policy. If ownership or freshness can't be established, pause writes for the affected tenants. Other cells keep serving theirs. |
| A tenant moves between cells | Follow the move protocol above: the store fences the old generation, and gateways refresh and retry. |

Five signals cover these events:
- same-destination routing rate across requests;
- unexpected remaps and lost sessions, broken down by reason;
- per-server and per-cell p99 latency and saturation;
- directory cache misses and update lag;
- stale-generation rejections.

Put the cell ID and generation in sampled traces, so you can follow one request through the gateway, a web server and the store.

## When to choose what

Back to the opening question: what breaks when one of Ana's requests lands on the wrong server? Find your answer in the first column.

| If a misrouted request… | Affinity | Choose | Why not something simpler |
|---|---|---|---|
| …costs only a session lookup | None | A shared session store or signed token, with least-request balancing | Nothing simpler exists |
| …loses a session held in one server's memory | Soft, per browser | Sticky sessions: a load-balancer cookie pinned to the server | A shared store is simpler to operate, but only once the session is out of server memory. Until then, accept that a server's death or redeploy logs its users out |
| …must reach the same canary or cohort for one browser | Soft, per browser | A load-balancer cookie pinned to a pool (ALB weighted target groups) | No identity is involved. Note there's no automatic failover between weighted groups |
| …costs a cold cache | Soft, per key | A hash of the owning entity's ID (the user ID, for per-user data), plus bounded load | A session cookie doesn't follow the user to a new device. A directory adds a control plane that misroutes don't justify |
| …lets one tenant's bad traffic hurt others | Soft, per key, to a subset | Shuffle sharding with top-k rendezvous | A single winner caps the tenant at one server. The whole fleet maximizes the blast radius |
| …creates a second writer or a lost update | Hard, per key | A directory of home cells, with generations, fencing at the store, and a move protocol | A hash reassigns owners when membership changes, without moving data or fencing the old owner |
| …creates a second writer, and you have millions of keys | Hard, per bucket | Hash into fixed buckets, plus a bucket-to-cell directory and a placement controller | A per-key directory is large. Per-key hashing moves keys you didn't choose |

**Figure 2. The first question is what a misroute breaks. A lost in-memory session leads to sticky sessions, a cold cache to hashing, and a second writer to a directory.**

```mermaid
flowchart TD
  Q{What breaks if a request lands on the wrong server?}
  Q -->|A session held in one server's memory| C[Sticky sessions: load-balancer cookie]
  C -.->|Move the session out of memory| N
  Q -->|Nothing beyond a session lookup| N[Share the state. No stickiness]
  Q -->|A cold cache| H[Hash the routing key]
  Q -->|A noisy tenant hurts others| S[Top-k subsets: shuffle sharding]
  Q -->|A second writer| D[Directory of home cells, generations, fencing]
  H --> HB[Add bounded load for hot keys]
  D --> DB[Millions of keys: fixed buckets plus a bucket directory]
```

### Which hash at which layer

| Where the hash runs | Choose | Because (from the experiment and sources) |
|---|---|---|
| Choosing among tens of servers or cells, or a top-k subset | Rendezvous | Minimal disruption, 1.024 balance with nothing to tune, top-k and weights from the same scores |
| Per-request choice among hundreds or thousands of endpoints in a proxy | Ring with 100 or more points per endpoint, or Maglev | Ring is minimal but needs many points (1.21 at 100 per server). Maglev looks up faster but moves extra keys (696 of 1,740 moves were unnecessary at 100 servers) |
| Numbered shards whose replicas are replaced underneath | Jump | No state and 1.018 balance. Only the last bucket can be removed |
| A fixed number of buckets that never changes | `hash % N` | Best balance (1.011). It moves 91% of keys if N ever changes |

### What would make you switch

- **From sticky sessions to shared state:** deploys and server failures log out too many users, or new servers sit idle because existing sessions stay pinned to old ones.
- **From shared state to a hash:** fetching a user's state on every request starts to dominate latency or load on the store.
- **From a hash to a directory:** a misroute starts to cause wrong results, not just slow ones. This happens when you add a single-writer, in-memory document model, for example. It also happens when you need to move one specific tenant: a hot tenant, a noisy neighbor, or a data-residency requirement.
- **From a per-key directory to buckets:** the directory's size or its update rate becomes the problem.
- **From buckets back to a hash:** ownership no longer needs to be exclusive, and a cold cache becomes the worst outcome of a misroute.

> **Using this in a design interview**
> - Before you say "consistent hashing," ask: what breaks if this request lands on another server? The answer picks the design.
> - Start with the common case. Sticky sessions pin a browser to the server that holds its session, using a load-balancer cookie. Then name the costs: a server's death or redeploy logs its users out, and new servers get only new sessions. Offer a shared session store as the way out.
> - Route on the key of the state the server holds: the session for session state, the user ID for a per-user cache, the workspace ID for shared state.
> - Know the numbers. `% N` moves about N/(N+1) of keys when a node is added (91% for 10 to 11 servers). Minimal-disruption schemes move about 1/(N+1) (9%). A ring needs many points per node: even at 100, the busiest node was 21% above the mean.
> - Name the hash for the layer: rendezvous for tens of servers or cells and top-k subsets, ring or Maglev inside a proxy, jump for numbered shards.
> - Even key counts don't mean even load. In a skewed workload, the busiest server carried 1.7 times the mean traffic. Bounded load fixes that only when any destination can serve the request.
> - If affinity means write ownership, you need a directory, a generation checked at the store, and a move protocol. A hash alone can create two owners.

## Appendix: reproduce the numbers

The script needs Python 3.9 or later and nothing outside the standard library. Save it as `sticky_routing_experiment.py` and run `python3 sticky_routing_experiment.py`. It took about 16 seconds on a laptop, and Python 3.9.6 and 3.14.4 printed identical output. The results are deterministic, so you should see exactly the numbers below.

```python
"""Key movement and balance for sticky-routing placement schemes.

100,000 routing keys "user-0".."user-99999" are placed on servers "server-0".."server-N".
Every hash is an 8-byte BLAKE2b digest (digest_size=8) read as an unsigned big-endian integer.
No requests are sent: this measures where keys map, not latency or data copied.
"""
import bisect
import hashlib
from collections import Counter
from math import comb, log


def h(s: str) -> int:
    return int.from_bytes(hashlib.blake2b(s.encode(), digest_size=8).digest(), "big")


KEYS = [f"user-{i}" for i in range(100_000)]
KH = {k: h(k) for k in KEYS}


def servers(n):
    return [f"server-{j}" for j in range(n)]


def mod_n(cs):
    return lambda k: cs[KH[k] % len(cs)]


def ring(cs, points):
    ring = sorted((h(f"{c}#{p}"), c) for c in cs for p in range(points))
    hashes = [x for x, _ in ring]
    return lambda k: ring[bisect.bisect(hashes, KH[k]) % len(ring)][1]


def rendezvous(cs):
    return lambda k: max(cs, key=lambda c: h(f"{k}:{c}"))


def top_k(cs, k_):
    return lambda k: frozenset(sorted(cs, key=lambda c: h(f"{k}:{c}"), reverse=True)[:k_])


def jump(n):  # Lamping & Veach (2014); buckets are numbered 0..n-1
    def place(k):
        key, b, j = KH[k], -1, 0
        while j < n:
            b = j
            key = (key * 2862933555777941757 + 1) % 2**64
            j = int((b + 1) * ((1 << 31) / ((key >> 33) + 1)))
        return f"server-{b}"
    return place


def maglev(cs, m=65537):  # Eisenbud et al. (NSDI 2016), table population
    offset = [h(f"{c}|offset") % m for c in cs]
    skip = [h(f"{c}|skip") % (m - 1) + 1 for c in cs]
    nxt, table, filled = [0] * len(cs), [None] * m, 0
    while filled < m:
        for i, c in enumerate(cs):
            slot = (offset[i] + nxt[i] * skip[i]) % m
            while table[slot] is not None:
                nxt[i] += 1
                slot = (offset[i] + nxt[i] * skip[i]) % m
            table[slot], nxt[i], filled = c, nxt[i] + 1, filled + 1
            if filled == m:
                break
    return lambda k: table[KH[k] % m]


def place(f):
    return {k: f(k) for k in KEYS}


def moved(a, b):
    return sum(a[k] != b[k] for k in KEYS)


def peak(a, n):  # busiest destination's key count / mean key count
    return max(Counter(a.values()).values()) / (len(KEYS) / n)


print("1. Grow 10 -> 11 servers, shrink 10 -> 9 by removing server-3")
print(f"{'scheme':26}{'moved on add':>13}{'moved on remove':>17}{'busiest/mean':>14}")
ten, eleven, nine = servers(10), servers(11), [s for s in servers(10) if s != "server-3"]
for name, mk in [("hash % N", mod_n), ("ring, 1 point per server", lambda cs: ring(cs, 1)),
                 ("ring, 100 points per server", lambda cs: ring(cs, 100)),
                 ("rendezvous", rendezvous), ("maglev, 65,537 slots", maglev)]:
    a = place(mk(ten))
    print(f"{name:26}{moved(a, place(mk(eleven))):>13,}{moved(a, place(mk(nine))):>17,}{peak(a, 10):>14.3f}")
j10 = place(jump(10))
print(f"{'jump':26}{moved(j10, place(jump(11))):>13,}{'last server only':>17}{peak(j10, 10):>14.3f}")
print(f"{'jump, remove server-9':26}{'':>13}{moved(j10, place(jump(9))):>17,}")

print("\n2. Keys moved between two servers that both still exist (0 = minimal disruption)")
for n in (10, 100):
    base, grown, shrunk = servers(n), servers(n + 1), [s for s in servers(n) if s != "server-3"]
    for name, mk in [("ring, 100 points", lambda cs: ring(cs, 100)), ("rendezvous", rendezvous), ("maglev", maglev)]:
        a, b, r = place(mk(base)), place(mk(grown)), place(mk(shrunk))
        extra_add = sum(a[k] != b[k] and b[k] != f"server-{n}" for k in KEYS)
        extra_rem = sum(a[k] != r[k] and a[k] != "server-3" for k in KEYS)
        print(f"N={n:<4}{name:18} add: moved {moved(a, b):>6,}, extra {extra_add:>4}   "
              f"remove: moved {moved(a, r):>6,}, extra {extra_rem:>4}")

print("\n3. Top-3 subsets (shuffle sharding with rendezvous)")
s10, s11 = place(top_k(ten, 3)), place(top_k(eleven, 3))
changed = [k for k in KEYS if s10[k] != s11[k]]
print(f"subsets changed 10 -> 11: {len(changed):,}; each lost exactly one member: "
      f"{all(len(s10[k] & s11[k]) == 2 for k in changed)}")
noisy = s10["user-0"]
print(f"users sharing >=1 server with user-0: {sum(bool(s10[k] & noisy) for k in KEYS[1:]) / 99_999:.1%}; "
      f"sharing all 3: {sum(s10[k] == noisy for k in KEYS[1:]) / 99_999:.2%} "
      f"(possible subsets: {comb(10, 3)})")

print("\n4. Skewed traffic: Zipf(s=1) request rates, rendezvous over 10 servers")
rate = {k: 1 / (rank + 1) for rank, k in enumerate(sorted(KEYS, key=KH.get))}
total, prefs = sum(rate.values()), {}
for k in KEYS:
    prefs[k] = sorted(ten, key=lambda c: h(f"{k}:{c}"), reverse=True)
load, count = Counter(), Counter()
for k in KEYS:
    load[prefs[k][0]] += rate[k]
    count[prefs[k][0]] += 1
print(f"busiest user: {max(rate.values()) / total:.1%} of all traffic")
print(f"keys per server, busiest/mean: {max(count.values()) / 10_000:.3f}; "
      f"traffic per server, busiest/mean: {max(load.values()) / (total / 10):.3f}, "
      f"quietest/mean: {min(load.values()) / (total / 10):.3f}")
cap, bounded, off_keys, off_traffic = 1.25 * total / 10, Counter(), 0, 0.0
for k in sorted(KEYS, key=lambda k: h(k + "|arrival")):
    for i, c in enumerate(prefs[k]):
        if bounded[c] + rate[k] <= cap:
            bounded[c] += rate[k]
            off_keys, off_traffic = off_keys + (i > 0), off_traffic + (rate[k] if i else 0)
            break
print(f"bounded load, cap 1.25x mean: traffic busiest/mean {max(bounded.values()) / (total / 10):.3f}; "
      f"users off first choice {off_keys / len(KEYS):.1%}; traffic off first choice {off_traffic / total:.1%}")

print("\n5. Weighted rendezvous: score = -weight / ln(hash / 2^64); server-0 has weight 2, the rest 1")
weight = {s: 2.0 if s == "server-0" else 1.0 for s in ten}
share = Counter(max(ten, key=lambda c: -weight[c] / log((h(f"{k}:{c}") + 1) / 2**64)) for k in KEYS)
print(f"server-0 share: {share['server-0'] / len(KEYS):.1%} (target 2/11 = {2 / 11:.1%}); "
      f"server-1 share: {share['server-1'] / len(KEYS):.1%} (target 1/11 = {1 / 11:.1%})")

print("\n6. Rendezvous scores (hash / 2^64) for the worked example")
for u in ("user-42", "user-57"):
    print(u, "  ".join(f"{s}={h(f'{u}:{s}') / 2**64:.3f}" for s in ("server-a", "server-b", "server-c")))
```

The full output:

```text
1. Grow 10 -> 11 servers, shrink 10 -> 9 by removing server-3
scheme                     moved on add  moved on remove  busiest/mean
hash % N                         90,876           90,087         1.011
ring, 1 point per server         11,666           24,597         2.460
ring, 100 points per server       10,890            9,546         1.213
rendezvous                        9,040           10,015         1.024
maglev, 65,537 slots              9,307           10,296         1.015
jump                              8,911 last server only         1.018
jump, remove server-9                             10,175

2. Keys moved between two servers that both still exist (0 = minimal disruption)
N=10  ring, 100 points   add: moved 10,890, extra    0   remove: moved  9,546, extra    0
N=10  rendezvous         add: moved  9,040, extra    0   remove: moved 10,015, extra    0
N=10  maglev             add: moved  9,307, extra  238   remove: moved 10,296, extra  252
N=100 ring, 100 points   add: moved    961, extra    0   remove: moved  1,150, extra    0
N=100 rendezvous         add: moved    954, extra    0   remove: moved  1,004, extra    0
N=100 maglev             add: moved  1,740, extra  696   remove: moved  1,579, extra  594

3. Top-3 subsets (shuffle sharding with rendezvous)
subsets changed 10 -> 11: 27,346; each lost exactly one member: True
users sharing >=1 server with user-0: 70.7%; sharing all 3: 0.82% (possible subsets: 120)

4. Skewed traffic: Zipf(s=1) request rates, rendezvous over 10 servers
busiest user: 8.3% of all traffic
keys per server, busiest/mean: 1.024; traffic per server, busiest/mean: 1.738, quietest/mean: 0.616
bounded load, cap 1.25x mean: traffic busiest/mean 1.250; users off first choice 7.3%; traffic off first choice 13.3%

5. Weighted rendezvous: score = -weight / ln(hash / 2^64); server-0 has weight 2, the rest 1
server-0 share: 18.2% (target 2/11 = 18.2%); server-1 share: 9.1% (target 1/11 = 9.1%)

6. Rendezvous scores (hash / 2^64) for the worked example
user-42 server-a=0.829  server-b=0.505  server-c=0.036
user-57 server-a=0.430  server-b=0.685  server-c=0.820
```

What the experiment leaves open:
- It counts keys, not requests. Section 4 weights them with an assumed Zipf skew, not a measured one.
- It measures where keys land, not what a move costs. It doesn't model cache warm-up time, data copied, or tail latency.
- Section 4's bounded load places tenants once, in a fixed order. Envoy applies the cap per request, using live active-request counts.

---

## Sources

**Algorithms**
- David R. Karger, Eric Lehman, Tom Leighton, Rina Panigrahy, Matthew Levine, Daniel Lewin, "Consistent Hashing and Random Trees: Distributed Caching Protocols for Relieving Hot Spots on the World Wide Web," STOC 1997. [DOI](https://doi.org/10.1145/258533.258660)
- David G. Thaler, Chinya V. Ravishankar, "A Name-Based Mapping Scheme for Rendezvous," University of Michigan technical report CSE-TR-316-96, 1996. [PDF][hrw]
- D. Thaler, C. Hopps, "Multipath Issues in Unicast and Multicast Next-Hop Selection," RFC 2991, 2000. [RFC][rfc2991]
- John Lamping, Eric Veach, "A Fast, Minimal Memory, Consistent Hash Algorithm," arXiv, 2014. [arXiv](https://arxiv.org/abs/1406.2294)
- Daniel E. Eisenbud et al., "Maglev: A Fast and Reliable Software Network Load Balancer," NSDI 2016. [USENIX](https://www.usenix.org/conference/nsdi16/technical-sessions/presentation/eisenbud)
- Vahab Mirrokni, Mikkel Thorup, Morteza Zadimoghaddam, "Consistent Hashing with Bounded Loads," arXiv, 2016. [arXiv](https://arxiv.org/abs/1608.01350)

**Systems**
- Mike Burrows, "The Chubby lock service for loosely-coupled distributed systems," OSDI 2006. [PDF][chubby]
- Atul Adya et al., "Slicer: Auto-Sharding for Datacenter Applications," OSDI 2016. [Google Research][slicer]
- Engineering at Meta, on scaling services with Shard Manager, 2020-08-24. [Post][meta]
- Shopify Engineering, on the pods architecture and the Sorting Hat ingress. [Post][shopify]
- Shopify Engineering, on moving shops between MySQL shards at terabyte scale. [Post][shopify-move]
- Grafana Mimir documentation, on configuring shuffle sharding. [Docs][mimir]

**Platform documentation**
- AWS, *Reducing the scope of impact with cell-based architecture*: [What is a cell][cells] · [Cell partitioning][cell-partition] · [Full mapping][mapping] · [Cell routing][router] · [In-memory router with S3][in-memory]
- AWS, "Guidance for Cell-Based Architecture on AWS." [Guidance][dynamodb]
- AWS Elastic Load Balancing: [Listener rule actions][alb-groups] · [Target group attributes][alb-target] · [TargetGroupStickinessConfig][alb-ttl]
- Google Cloud Load Balancing documentation, on request distribution and session affinity. [Docs][gcp]
- Envoy: [Load balancers][envoy-lb] · [Consistent hashing config][bounded]
- HAProxy documentation, on stick tables and peers. [Docs][haproxy]
- Kubernetes: [Virtual IPs and session affinity][k8s]
- MDN, [Set-Cookie][set-cookie]; OWASP, [Session Management Cheat Sheet][session]; IETF, [RFC 9110 §9.2.2, idempotent methods][http]

[cells]: https://docs.aws.amazon.com/wellarchitected/latest/reducing-scope-of-impact-with-cell-based-architecture/what-is-a-cell-based-architecture.html
[cell-partition]: https://docs.aws.amazon.com/wellarchitected/latest/reducing-scope-of-impact-with-cell-based-architecture/cell-partition.html
[mapping]: https://docs.aws.amazon.com/wellarchitected/latest/reducing-scope-of-impact-with-cell-based-architecture/full-mapping.html
[router]: https://docs.aws.amazon.com/wellarchitected/latest/reducing-scope-of-impact-with-cell-based-architecture/cell-routing.html
[in-memory]: https://docs.aws.amazon.com/wellarchitected/latest/reducing-scope-of-impact-with-cell-based-architecture/using-a-compute-layer-like-ec2-ecs-or-eks-and-s3-for-cell-mapping-as-cell-router.html
[dynamodb]: https://docs.aws.amazon.com/solutions/cell-based-architecture-on-aws/
[alb-groups]: https://docs.aws.amazon.com/elasticloadbalancing/latest/application/rule-action-types.html
[alb-target]: https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-target-group-attributes.html
[alb-ttl]: https://docs.aws.amazon.com/elasticloadbalancing/latest/APIReference/API_TargetGroupStickinessConfig.html
[gcp]: https://docs.cloud.google.com/load-balancing/docs/https/request-distribution
[haproxy]: https://www.haproxy.com/documentation/haproxy-configuration-tutorials/proxying-essentials/custom-rules/stick-tables/
[k8s]: https://kubernetes.io/docs/reference/networking/virtual-ips/#session-affinity
[envoy-lb]: https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/load_balancing/load_balancers.html
[bounded]: https://www.envoyproxy.io/docs/envoy/latest/api-v3/extensions/load_balancing_policies/common/v3/common.proto
[mimir]: https://grafana.com/docs/mimir/latest/configure/configure-shuffle-sharding/
[hrw]: https://www.eecs.umich.edu/techreports/cse/96/CSE-TR-316-96.pdf
[rfc2991]: https://www.rfc-editor.org/rfc/rfc2991
[shopify]: https://shopify.engineering/a-pods-architecture-to-allow-shopify-to-scale
[shopify-move]: https://shopify.engineering/mysql-database-shard-balancing-terabyte-scale
[slicer]: https://research.google/pubs/slicer-auto-sharding-for-datacenter-applications/
[meta]: https://engineering.fb.com/2020/08/24/production-engineering/scaling-services-with-shard-manager/
[chubby]: https://research.google.com/archive/chubby-osdi06.pdf
[set-cookie]: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie
[session]: https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
[http]: https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2
