---
title: "Sticky routing: pick the design by what breaks on the wrong server"
summary: When a user or tenant must return to the same servers: five ways to make routing sticky, how mod-N, ring, rendezvous, jump and Maglev hashing behave as the fleet changes, and how to choose by what a misrouted request breaks.
date: 2026-12-05
tags: [routing, consistent hashing, sharding, multi-tenant]
---

**Sticky routing**, also called sticky sessions or session affinity, sends every request that shares a key to the same server or the same group of servers. The key can be a user, a browser session, a tenant or a document. A plain load balancer treats servers as interchangeable and picks any healthy one for each request. Sticky routing gives up part of that freedom on purpose, because one server holds something the others don't.

System designs use it for four reasons:
- **In-memory sessions.** A web app that keeps sessions in process memory needs each browser to return to the server that created its session. Load-balancer cookies exist for this case.
- **Cache locality.** A server that already holds a tenant's data answers faster and spares the database a read. Distributed caches route each key to the node that caches it. Consistent hashing was introduced for exactly this, in a 1997 paper on distributed web caching (Karger et al.).
- **Single ownership.** Some state must have exactly one writer, such as a document that several people edit live, a shard's primary, or a game room. Every request for that state has to reach its owner. Sharded services such as Google's Slicer and Meta's Shard Manager assign each key an owner and route to it, and so do AWS's cell-based architectures.
- **Tenant isolation.** Confining each tenant to a few servers limits how far a noisy or crashing tenant can spread. Grafana Mimir does this for tenant queries.

Stickiness has costs. Tying keys to servers means a hot key overloads its server, and every failure, deploy or scale-out has to move some keys, along with whatever state came with them. How tightly to tie them depends on the reason, so the question that picks the design is **what breaks when a request lands on the wrong server?**

- **Nothing, after a session lookup.** Don't make routing sticky. Put the session in a shared store and let any server answer.
- **A cold cache.** Hash the key so every gateway picks the same destination. Use a hash that moves only the keys it must. Growing from 10 to 11 cells moved 90,876 of 100,000 keys under `hash % N`, and 9,054 under rendezvous hashing.
- **Isolation.** A bad tenant whose requests can reach any server can hurt every other tenant. Give each tenant a small, repeatable subset of servers, which is called shuffle sharding.
- **A second writer.** Stickiness is now a correctness property. Record each key's home cell in a directory, and fence the old owner every time you move one. A hash can't do this, because it reassigns owners whenever membership changes, without moving any data.

One example runs through the post: workspace `t42` in a multi-tenant document app. You open it on your laptop on Monday and on your phone a week later. In between, the gateways restart, a deploy replaces every web server, and the fleet grows from 10 cells to 11.

**Who this is for.** You know L7 load balancers, cookies and sessions, and sharding by `hash % N`. You've heard of consistent hashing, maybe while preparing for a system design interview, but you haven't designed affinity routing. By the end you should be able to choose a stickiness mechanism from what a misroute would break, predict how many keys each hashing algorithm moves when the fleet changes, and list what exclusive ownership needs beyond routing.

**How to read this post.** It's laid out as a reference: the options, then the hashing algorithms, then the trade-offs between them, then a decision table. Numbers about key movement and balance come from a deterministic experiment on 100,000 synthetic keys. The experiment sends no requests, so it measures where keys map, not latency or bytes copied. Its script and full output are in the [appendix](#appendix-reproduce-the-numbers). Claims about products cite their documentation. Where I reason beyond what a source or the experiment shows, the claim is marked *(inference)*. L4 connection tracking, DNS and geographic steering, and database replication protocols are out of scope.

---

## Requirements: one workspace, two devices, a fleet that keeps changing

Every option below is judged against these requirements, so they come first.

The example is a multi-tenant app for collaborative documents. Requests go from the browser through a fleet of HTTP gateways to web servers. The servers are grouped into **cells**. A cell is a group of servers plus the storage for the workspaces it serves, and it can fail without taking other cells down with it. AWS calls this a cell-based architecture ([AWS cells][cells]). Workspace `t42` lives in `cell-7`, which has three web servers.

- **Repeat visits:** requests for `t42` should return to the same cell after:
  - a visit from a second device, which carries a different session ID;
  - a new login after the session cookie expired;
  - a restart of the gateway that handled the previous request;
  - the replacement of every web server during a rollout.
- **Fleet changes:** cells are added as the product grows (10 to 11 in the examples). Servers come and go every day.
- **Skewed load:** tenant sizes are uneven, and one workspace can send a large share of all traffic.
- **The open question:** what breaks if a request for `t42` reaches a server outside `cell-7`? The rest of the post answers it three ways, and each answer leads to a different design.

### The routing key is the workspace, not the session

Choose what the mechanism keys on before choosing the mechanism, because the key decides which requests can ever meet. The laptop and the phone hold different session IDs, so anything keyed on the session sends them to different places. Have the gateway authenticate the request first, then derive the key from the entity that owns the state:
- **A personal inbox:** the user ID.
- **A shared workspace:** the workspace ID, so every collaborator reaches the same owner.
- **One very large document:** the document ID, if the application can safely serve one workspace from several places.

An anonymous visitor has no identity to key on. A random first-party cookie gives one browser affinity until the cookie is cleared ([MDN Set-Cookie][set-cookie]). Rotating the session ID at login, which OWASP recommends, doesn't disturb any of this, because the key comes from the workspace, not from the session ([OWASP session management][session]). Finally, have the gateway drop any internal routing header a client sends, so a client can't choose its own cell.

## The options: where the choice lives, and how strong it is

The next request for `t42` may reach a different gateway than the last one did. That gateway has to reach the same decision, so each option is an answer to "how does it know?" Either the browser carries the choice, the network address implies it, a hash recomputes it, or a shared record stores it. The options also differ in strength. A **soft** affinity is a preference: breaking it costs latency. A **hard** affinity is ownership: breaking it costs correctness.

### No stickiness: keep state where every server can read it

The cheapest sticky routing is none. If no server holds state that another server can't cheaply rebuild, any server can answer any request.

- **How it works:** keep the session in a shared store, or in a signed token that the gateway verifies locally. Balance each request independently. Envoy's least-request balancer, for example, "selects N random available hosts as specified in the configuration (2 by default) and picks the host which has the fewest active requests" ([Envoy load balancers][envoy-lb]).
- **What it survives:** everything on the requirements list, because no routing choice exists to lose.
- **Where it breaks:** when the state is large. A session fits in a store lookup. A warm copy of a workspace's documents and permissions doesn't.
- **Fits:** login continuity. That's the whole requirement for many applications.

### Load-balancer cookie: the browser carries the choice

This is the usual retrofit for an application that keeps sessions in process memory, because it needs no application changes.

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
- **Fits:** keeping a legacy app's in-process sessions working while you move them out, and pinning one browser to a canary or rollout cohort.

### Source IP: the network address is the key

This option needs nothing from HTTP, which makes it tempting at layer 4. It keys on the network, though, not on the user.

- **How it works:** the balancer maps the client's IP address to a server. Kubernetes offers it as `Service.spec.sessionAffinity: ClientIP`, with a timeout whose "default value is 10800, which works out to be 3 hours" ([Kubernetes virtual IPs][k8s]).
- **Where it breaks:**
  - A phone that moves from Wi-Fi to a cellular network gets a new address, and with it a new server.
  - Behind a NAT or proxy, "the packet source IP address might not match an IP address associated with the original client" ([Google Cloud request distribution][gcp]). A whole office can arrive as one client, and its server gets that office's combined traffic.
- **Fits:** clients with stable, distinct addresses, where the balancer can't read HTTP. It doesn't fit user or tenant identity.

### Hash of the routing key: every gateway recomputes the choice

This option needs no stored state. Every gateway that has the same list of cells and the same hash function computes the same answer for `t42`.

- **How it works:** after authentication, the gateway hashes the routing key over the list of destinations. The destination can be a cell, or a server within a pool.
- **What it survives:** a second device, a new login, a gateway restart, and a rollout. When the destination is a cell, replacing the servers inside it changes nothing.
- **Where it breaks:**
  - A fleet change moves some keys. How many depends on the algorithm, and it ranges from 9% to 91% in the [next section](#hashing-algorithms-how-many-keys-move-when-the-fleet-changes).
  - Gateways that see different membership disagree (see [Agreement](#agreement-every-gateway-must-see-the-same-membership)).
  - It balances keys, not traffic.
  - It moves no data.
- **Fits:** soft affinity, where a misroute costs a cache miss.

### Subset (shuffle sharding): a small, repeatable set of servers per tenant

A single destination caps a tenant at one server's capacity, and the whole fleet exposes every server to one bad tenant. A subset sits between the two.

- **How it works:** a hash picks *k* of the *N* servers for each tenant, and each request is balanced across the tenant's subset. Grafana Mimir caps the queriers for one tenant this way: "only the specified number of queriers are eligible to execute queries for a given tenant" ([Grafana Mimir shuffle sharding][mimir]).
- **Why it's stable:** in Mimir, "adding or removing an instance from the hash ring leads to, at most, only one instance changed in each tenant's shard."
- **Why it isolates:** Mimir documents a "query of death," a query that crashes every querier that runs it. Without a limit, "this cascading failure can potentially result in all running queriers to crash, one by one." Mimir also adds an experimental delay (`-query-frontend.querier-forget-delay`) before it hands a crashed querier's tenant to a replacement.
- **Where it breaks:** a subset caps a tenant's burst capacity, and subsets overlap. In the experiment, 70.7% of tenants share at least one cell with a given tenant (see [Isolation](#isolation-subsets-contain-a-bad-tenant-but-they-overlap)).
- **Fits:** soft affinity combined with tenant isolation.

### Directory of home cells: a shared record holds the choice

This is the only option that can express "cell 7 *owns* `t42`," because it's the only one in which a move happens deliberately rather than as a side effect of membership.

- **How it works:** at provisioning, write a placement record such as `t42 → (cell-7, generation 18)` to an authoritative store. AWS's guidance keeps the "user to cell mapping" in DynamoDB ([AWS cell-based architecture guidance][dynamodb]). Gateways serve lookups from memory. In one AWS design, "the cell mapping lives in memory on the router," and a listener refreshes that memory whenever the mapping file in S3 changes ([AWS in-memory cell router][in-memory]).
- **What it survives:** everything on the requirements list. Adding a cell moves zero workspaces, so you have to place new tenants there or migrate existing ones on purpose.
- **What it costs:** AWS calls it "a highly flexible yet expensive approach," with a "critical read and write dependency on the mapping table" ([AWS full mapping][mapping]). You run a placement control plane, keep every gateway's copy consistent, and move data safely.
- **Fits:** hard affinity, along with targeted moves, dedicated capacity for a large tenant, and data residency.

### The options side by side

| Option | Where the choice lives | Second device | Gateway restart | Servers replaced | Cell or server added | Can mean "exclusive owner" |
|---|---|---|---|---|---|---|
| No stickiness | Nowhere: state is shared | Yes | Yes | Yes | Nothing to move | No: the store owns state |
| LB cookie to a server | Browser | No | Yes | No: re-picked | Old pins stay; new servers get new sessions only | No |
| LB cookie to a pool | Browser | No | Yes | Yes | New pools get new sessions only | No |
| Source IP | Client's address | No | Depends on the balancer | Depends on the balancer | Depends on the balancer | No |
| Hash of routing key | Recomputed by each gateway | Yes | Yes | Yes, if the destination is a cell | About 1/(N+1) of keys move | No |
| Subset | Recomputed by each gateway | Yes | Yes | Yes | About k/(N+1) of subsets change one member | No |
| Directory | Shared record | Yes | Yes | Yes | Nothing moves until you move it | Yes, with generations and fencing |

## Hashing algorithms: how many keys move when the fleet changes

If you choose the hash or the subset option, the algorithm decides what each fleet change costs. Every moved key is a cold cache at its new destination. If destinations own data, every moved key is a migration. The best any algorithm can do is **minimal disruption**: when a cell is added, only the new cell's fair share of keys moves to it (about 1/(N+1)). When a cell is removed, only that cell's keys move.

I measured six algorithms on the same input:
- 100,000 keys, `user-0` through `user-99999`;
- 10 cells, `cell-0` through `cell-9`;
- two changes: add `cell-10`, or remove `cell-3`;
- the same hash everywhere: an 8-byte BLAKE2b digest.

For 10 to 11 cells, minimal disruption moves about 9,091 keys when a cell is added and about 10,000 when one is removed. "Busiest/mean" is the busiest cell's key count divided by the average. The [appendix](#appendix-reproduce-the-numbers) has the script.

### `hash % N`: perfect balance, until N changes

`cells[hash(key) % N]` spreads keys almost perfectly: the busiest cell held 1.011 times the mean. Changing N, however, moves almost every key:
- **Adding cell 11:** 90,876 of 100,000 keys moved.
- **Removing one cell:** 90,087 moved.

A key keeps its cell only when `hash % 10` equals `hash % 11`, which happens for 1 in 11 hash values. That leaves 90.9% of keys to move, which matches the measurement. Use `% N` only where N never changes, such as a fixed number of buckets (see [Directory size](#directory-size-hash-into-fixed-buckets-then-place-the-buckets)).

### Ring hash: minimal movement, if each cell gets enough points

Ring hashing (Karger et al., 1997) places each cell at several points on a circle of hash values, and a key belongs to the first cell point clockwise from the key's hash:

```python
points = sorted((h(f"{cell}#{i}"), cell) for cell in cells for i in range(points_per_cell))
def ring_lookup(key):
    i = bisect.bisect([p for p, _ in points], h(key))   # first point clockwise
    return points[i % len(points)][1]
```

A new cell takes arcs only from its neighbors, so no key ever moves between two cells that both still exist (0 such moves in the experiment). How many points each cell gets decides how even the arcs are:
- **One point per cell:** the arcs are wildly uneven. The busiest cell held **3.59 times** the mean. Removing `cell-3` moved only 208 keys, because its single point happened to own 0.2% of the circle.
- **100 points per cell:** the busiest cell held **1.17 times** the mean, still 17% above average. Removing `cell-3` moved 11,688 keys, because it owned more than its tenth. Adding `cell-10` moved only 7,782 keys, fewer than its fair share of 9,091, because its points happened to cover only 7.8% of the circle. The same unevenness that limits balance also makes each fleet change's churn hard to predict.

The points cost memory (cells × points), and a lookup is a binary search over them. To weight a cell, give it more points. Envoy implements this algorithm as `RING_HASH` ([Envoy load balancers][envoy-lb]).

### Rendezvous hashing: every cell bids, the highest score wins

Rendezvous hashing is also called highest random weight (HRW) hashing (Thaler and Ravishankar, 1996). The gateway scores every cell with a hash of the key and the cell's name, then picks the highest score:

```python
def rendezvous(key, cells):
    return max(cells, key=lambda cell: h(f"{key}:{cell}"))
```

Here are the real scores (the hash divided by 2^64) for two workspaces when `cell-c` joins `cell-a` and `cell-b`:

| Workspace | `cell-a` | `cell-b` | New `cell-c` | Route before → after |
|---|---:|---:|---:|---|
| `t42` | 0.829 | 0.694 | 0.106 | `cell-a` → `cell-a` |
| `t99` | 0.937 | 0.159 | 0.941 | `cell-a` → `cell-c` |

Adding `cell-c` adds one new score per workspace, and the existing scores don't change. A workspace moves only if the new cell outbids its current winner. `t99` moves because 0.941 beats 0.937, and `t42` stays. No workspace can move from `cell-a` to `cell-b`. With equal weights, the new cell wins for about 1/(N+1) of keys. In the experiment, it won 9,054 of 100,000 keys against an expected 9,091.

In the experiment, rendezvous hashing behaved like this:
- **Disruption:** minimal, with 0 keys moved between surviving cells.
- **Balance:** the busiest cell held 1.019 times the mean, with no points to tune.
- **Cost:** no stored state, but one hash per cell on every lookup. That's cheap for tens of cells, and it can be cached per key when there are thousands *(inference)*.

The same scores give you two more features:
- **Top-k subsets:** keep the *k* highest scores instead of one. Going from 10 to 11 cells changed 27,182 of the 100,000 top-3 subsets (expected 3/11, or 27.3%), and every changed subset lost exactly one member. This is the subset option's algorithm, and it has the same stability property Mimir documents.
- **Weights:** score each cell as `-weight / ln(hash / 2^64)`. With `cell-0` at weight 2 and the others at 1, `cell-0` received 17.8% of the keys against a target of 2/11 (18.2%).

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

The busiest bucket held 1.018 times the mean, and growing from 10 to 11 buckets moved 8,911 keys. The catch is in the output. It's a bucket *number* from 0 to N-1, not a server name. You can add or remove only the highest-numbered bucket. Removing bucket 9 moved 10,175 keys, as expected, but jump hash has no way to express removing `cell-3`. Instead you keep bucket 3 and point it at a replacement server. That makes jump hash a good fit for numbered shards whose replicas are replaced underneath them. It's a poor fit for a list of servers that fail in arbitrary order.

### Maglev: constant-time lookup, a little extra churn

Maglev comes from Google's software network load balancer (Eisenbud et al., NSDI 2016). Each cell fills slots in a fixed-size lookup table (65,537 slots here) in its own pseudo-random order, so a lookup is a single array read: `table[hash(key) % 65537]`. Envoy reports "approximately 10x and 5x" faster table build and host selection than ring hash with a 256K-entry ring ([Envoy load balancers][envoy-lb]).

In exchange, Maglev isn't minimal. A fleet change also reshuffles some keys between surviving cells:

| Cells | Keys moved on add | Moves between surviving cells |
|---:|---:|---:|
| 10 | 9,256 | 242 |
| 100 | 1,554 | 581 |

At 100 cells, Maglev moved about 1.5 times the minimum of 1,011. Envoy's own simulations show "approximately double the keys will move" compared with ring hash. Balance was 1.018 times the mean. Maglev fits per-request selection over many endpoints inside a proxy, where lookup speed matters more than a few extra cache misses.

### Bounded load: cap each destination's share of traffic

Every algorithm above balances *keys*. Bounded-load consistent hashing (Mirrokni, Thorup and Zadimoghaddam, 2016) caps each destination at *c* times the average load. A key whose first choice is full walks to the next destination in its order. In Envoy, `hash_balance_factor` sets the cap for ring hash and Maglev. Its minimum is 100, typical values are 120 to 200, and "when a request arrives for an upstream host that is currently serving at its max capacity, linear probing is used to identify an eligible host" ([Envoy consistent hashing config][bounded]). [Balance](#balance-equal-key-counts-don-t-mean-equal-traffic) below measures what bounded load buys and what it costs. Use it only when the second choice can also serve the request correctly.

### The algorithms side by side

| Algorithm | Keys moved, adding cell 11 | Keys moved, removing `cell-3` | Moves between surviving cells (add, 100 cells) | Busiest/mean | Lookup state | Can remove any cell |
|---|---:|---:|---:|---:|---|---|
| `hash % N` | 90,876 | 90,087 | most keys | 1.011 | None | Yes, but nearly every key moves |
| Ring, 1 point per cell | 8,068 | 208 | 0 by construction | 3.593 | N points | Yes |
| Ring, 100 points per cell | 7,782 | 11,688 | 0 | 1.169 | 100 × N points | Yes |
| Rendezvous | 9,054 | 10,021 | 0 | 1.019 | None (N hashes per lookup) | Yes |
| Jump | 8,911 | Only the last bucket (10,175) | 0 by construction | 1.018 | None | No |
| Maglev, 65,537 slots | 9,256 | 10,118 | 581 | 1.018 | 65,537-slot table | Yes |

All six counts are counts of keys, not of traffic, and the next section shows why that difference matters.

## Trade-offs that decide the design

The options and algorithms differ along six axes. These are the things to argue about in a design review.

### Churn: a moved key costs a cold cache or a migration

What a moved key costs depends on what the destination holds:
- **A cache.** A moved key costs one cold read. After 10 to 11 cells under rendezvous hashing, about 9% of workspaces miss on their next request, and the backing store absorbs that surge. Under `% N`, 91% miss, which is nearly a cold restart of the whole tier.
- **Data the destination owns.** Every moved key is a migration (see [moving a workspace](#moving-a-workspace-without-two-writers)). With hash-based placement, membership decides *when* those migrations start. If one of 10 cells drops out of the membership list, for example after failing health checks, about a tenth of all workspaces change owner at once, and each one needs a migration *(inference)*. That's the strongest argument for a directory whenever placement means ownership.

### Balance: equal key counts don't mean equal traffic

In the experiment, I gave each of the 100,000 tenants a Zipf(s=1) request rate and placed them on 10 cells with rendezvous hashing. The skew is an assumption, so measure your own from traffic logs.

| Placement | Busiest tenant's share of all traffic | Keys per cell, busiest/mean | Traffic per cell, busiest/mean | Traffic per cell, quietest/mean |
|---|---:|---:|---:|---:|
| Rendezvous | 8.3% | 1.019 | 2.187 | 0.709 |
| Rendezvous with bounded load, cap 1.25 × mean | 8.3% | n/a | 1.250 | n/a |

The key counts are almost perfectly even, yet the busiest cell carries more than twice the average traffic, and the quietest carries 71% of it. A dashboard of tenants per cell would look healthy. The signals to watch are per-cell saturation, p99 latency, and the traffic share of the busiest tenants.

Bounded load brought the busiest cell to its cap of 1.25. To get there, it moved 6.1% of tenants, carrying 13.2% of the traffic, off their first-choice cell. That traffic gives up its cache affinity. Bounded load also assumes that any cell can serve any tenant, so it's not an option for hard affinity.

Some tenants don't fit in any cell. Suppose each server in a cell sustains 2,000 requests per second for this request mix. Three servers give the cell 6,000 requests per second. A tenant that sends 8,000 requests per second fits nowhere, and balancing can't fix it. The options are:
- a larger subset;
- a dedicated cell;
- a finer routing key, such as document ID;
- admission control.

Meta's Shard Manager takes the larger-subset route for hot shards: it balances "multiple resources like compute, memory, and storage," and "hot shards can have more replicas to spread load" ([Meta Shard Manager][meta]).

### Isolation: subsets contain a bad tenant, but they overlap

How many servers a tenant can reach sets the blast radius of a bad tenant:
- **One destination per tenant:** a poison request takes down one server, along with every other tenant on it.
- **The whole fleet:** the poison can spread to every server, which is Mimir's query of death.
- **Top-3 subsets over 10 cells:** there are 120 possible subsets. In the experiment, 70.7% of tenants shared at least one cell with tenant `user-0`, but only 0.80% shared all three. If `user-0` takes down its three cells, most tenants lose one of their three cells, and fewer than 1% lose all three. A partly overlapping tenant degrades rather than fails, provided the rest of its subset has headroom *(inference)*.

### Agreement: every gateway must see the same membership

A hash is deterministic only over identical input. Suppose gateway A sees 10 healthy cells and gateway B has just marked `cell-3` unhealthy. For about a tenth of workspaces, the two gateways pick different cells (the remove column above). For a cache, that's a few extra misses. For an owner, it's two writers.

Two rules keep gateways in agreement:
- **Hash over agreed membership.** Take the cell list from a control plane, not from each gateway's own health checks. Apply fast health checks *inside* the chosen cell or subset, so a brief failure removes a server from service without moving the tenant to another cell.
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
| A web server restarts, or a rollout starts | Stop sending new requests to the draining server, give in-flight requests a grace period, and serve new requests from healthy servers in the same cell. Test long-lived connections, such as WebSockets, as well as ordinary requests: an established connection stays on its server, and a reconnect routes from scratch. |
| A tenant becomes hot | Watch per-cell traffic, queue time, saturation and p99 latency, not keys per cell. Choose bounded load (soft affinity only), a larger subset, a dedicated cell or a finer key. |
| Gateways hold different directory versions | Publish versioned updates and track how old each gateway's copy is. A gateway can keep serving routes it has already resolved during a directory outage, because the store still enforces ownership. A gateway that lacks a placement should return a retryable error rather than guess. |
| A whole cell is down | Rebuildable state can fail over to another cell that can read the source data, so budget for the surge of cold caches. Authoritative state follows the store's own failover policy. If ownership or freshness can't be established, pause writes for the affected tenants. Other cells keep serving theirs. |
| A tenant moves between cells | Follow the move protocol above: the store fences the old generation, and gateways refresh and retry. |

Five signals cover these events:
- same-cell routing rate across requests;
- unexpected remaps, broken down by reason;
- per-cell p99 latency and saturation;
- directory cache misses and update lag;
- stale-generation rejections.

Put the cell ID and generation in sampled traces, so you can follow one request through the gateway, a web server and the store.

## When to choose what

Back to the opening question: what breaks when a request for `t42` lands on the wrong server? Find your answer in the first column.

| If a misrouted request… | Affinity | Choose | Why not something simpler |
|---|---|---|---|
| …costs only a session lookup | None | A shared session store or signed token, with least-request balancing | Nothing simpler exists |
| …loses state held in one server's memory, and you can't move that state yet | Soft, per browser | A load-balancer cookie pinned to a server, as a temporary retrofit | Plan to move the state out. The cookie doesn't follow a user to a new device and doesn't survive the server's death |
| …must reach the same canary or cohort for one browser | Soft, per browser | A load-balancer cookie pinned to a pool (ALB weighted target groups) | No identity is involved. Note there's no automatic failover between weighted groups |
| …costs a cold cache | Soft, per key | A hash of the owning entity's ID, plus bounded load | A directory adds a control plane that misroutes don't justify |
| …lets one tenant's bad traffic hurt others | Soft, per key, to a subset | Shuffle sharding with top-k rendezvous | A single winner caps the tenant at one server. The whole fleet maximizes the blast radius |
| …creates a second writer or a lost update | Hard, per key | A directory of home cells, with generations, fencing at the store, and a move protocol | A hash reassigns owners when membership changes, without moving data or fencing the old owner |
| …creates a second writer, and you have millions of keys | Hard, per bucket | Hash into fixed buckets, plus a bucket-to-cell directory and a placement controller | A per-key directory is large. Per-key hashing moves keys you didn't choose |

**Figure 2. The first question is what a misroute breaks. Only a broken cache leads to hashing, and only a second writer leads to a directory.**

```mermaid
flowchart TD
  Q{What breaks if a request lands on the wrong server?}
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
| Choosing among tens of cells, or a top-k subset | Rendezvous | Minimal disruption, 1.019 balance with nothing to tune, top-k and weights from the same scores |
| Per-request choice among hundreds or thousands of endpoints in a proxy | Ring with about 100+ points per endpoint, or Maglev | Ring is minimal but needs many points (1.17 at 100 per cell). Maglev looks up faster but moves about 1.5 to 2 times the minimum |
| Numbered shards whose replicas are replaced underneath | Jump | No state and 1.018 balance. Only the last bucket can be removed |
| A fixed number of buckets that never changes | `hash % N` | Best balance (1.011). It moves 91% of keys if N ever changes |

### What would make you switch

- **From shared state to a hash:** fetching a workspace's state on every request starts to dominate latency or load on the store.
- **From a hash to a directory:** a misroute starts to cause wrong results, not just slow ones. This happens when you add a single-writer, in-memory document model, for example. It also happens when you need to move one specific tenant: a hot tenant, a noisy neighbor, or a data-residency requirement.
- **From a per-key directory to buckets:** the directory's size or its update rate becomes the problem.
- **From buckets back to a hash:** ownership no longer needs to be exclusive, and a cold cache becomes the worst outcome of a misroute.

> **Using this in a design interview**
> - Before you say "consistent hashing," ask: what breaks if this request lands on another server? The answer picks the design.
> - Route on the entity that owns the state, such as the workspace ID, derived after authentication. Don't route on the session.
> - Know the numbers. `% N` moves about N/(N+1) of keys when a node is added (91% for 10 to 11 cells). Minimal-disruption schemes move about 1/(N+1) (9%). A ring needs about 100 points per node to get within 17% of even balance.
> - Name the hash for the layer: rendezvous for tens of cells and top-k subsets, ring or Maglev inside a proxy, jump for numbered shards.
> - Even key counts don't mean even load. In a skewed workload, the busiest cell carried 2.2 times the mean traffic. Bounded load fixes that only when any destination can serve the request.
> - If affinity means write ownership, you need a directory, a generation checked at the store, and a move protocol. A hash alone can create two owners.

## Appendix: reproduce the numbers

The script needs Python 3.9 or later and nothing outside the standard library. Save it as `sticky_routing_experiment.py` and run `python3 sticky_routing_experiment.py`. It took about 17 seconds on a laptop, and Python 3.9.6 and 3.14.4 printed identical output. The results are deterministic, so you should see exactly the numbers below.

```python
"""Key movement and balance for sticky-routing placement schemes.

100,000 routing keys "user-0".."user-99999" are placed on destinations "cell-0".."cell-N".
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


def cells(n):
    return [f"cell-{j}" for j in range(n)]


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
        return f"cell-{b}"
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


print("1. Grow 10 -> 11 cells, shrink 10 -> 9 by removing cell-3")
print(f"{'scheme':26}{'moved on add':>13}{'moved on remove':>17}{'busiest/mean':>14}")
ten, eleven, nine = cells(10), cells(11), [c for c in cells(10) if c != "cell-3"]
for name, mk in [("hash % N", mod_n), ("ring, 1 point per cell", lambda cs: ring(cs, 1)),
                 ("ring, 100 points per cell", lambda cs: ring(cs, 100)),
                 ("rendezvous", rendezvous), ("maglev, 65,537 slots", maglev)]:
    a = place(mk(ten))
    print(f"{name:26}{moved(a, place(mk(eleven))):>13,}{moved(a, place(mk(nine))):>17,}{peak(a, 10):>14.3f}")
j10 = place(jump(10))
print(f"{'jump':26}{moved(j10, place(jump(11))):>13,}{'last cell only':>17}{peak(j10, 10):>14.3f}")
print(f"{'jump, remove cell-9':26}{'':>13}{moved(j10, place(jump(9))):>17,}")

print("\n2. Keys moved between two cells that both still exist (0 = minimal disruption)")
for n in (10, 100):
    base, grown, shrunk = cells(n), cells(n + 1), [c for c in cells(n) if c != "cell-3"]
    for name, mk in [("ring, 100 points", lambda cs: ring(cs, 100)), ("rendezvous", rendezvous), ("maglev", maglev)]:
        a, b, r = place(mk(base)), place(mk(grown)), place(mk(shrunk))
        extra_add = sum(a[k] != b[k] and b[k] != f"cell-{n}" for k in KEYS)
        extra_rem = sum(a[k] != r[k] and a[k] != "cell-3" for k in KEYS)
        print(f"N={n:<4}{name:18} add: moved {moved(a, b):>6,}, extra {extra_add:>4}   "
              f"remove: moved {moved(a, r):>6,}, extra {extra_rem:>4}")

print("\n3. Top-3 subsets (shuffle sharding with rendezvous)")
s10, s11 = place(top_k(ten, 3)), place(top_k(eleven, 3))
changed = [k for k in KEYS if s10[k] != s11[k]]
print(f"subsets changed 10 -> 11: {len(changed):,}; each lost exactly one member: "
      f"{all(len(s10[k] & s11[k]) == 2 for k in changed)}")
noisy = s10["user-0"]
print(f"tenants sharing >=1 cell with user-0: {sum(bool(s10[k] & noisy) for k in KEYS[1:]) / 99_999:.1%}; "
      f"sharing all 3: {sum(s10[k] == noisy for k in KEYS[1:]) / 99_999:.2%} "
      f"(possible subsets: {comb(10, 3)})")

print("\n4. Skewed traffic: Zipf(s=1) request rates, rendezvous over 10 cells")
rate = {k: 1 / (rank + 1) for rank, k in enumerate(sorted(KEYS, key=KH.get))}
total, prefs = sum(rate.values()), {}
for k in KEYS:
    prefs[k] = sorted(ten, key=lambda c: h(f"{k}:{c}"), reverse=True)
load, count = Counter(), Counter()
for k in KEYS:
    load[prefs[k][0]] += rate[k]
    count[prefs[k][0]] += 1
print(f"busiest tenant: {max(rate.values()) / total:.1%} of all traffic")
print(f"keys per cell, busiest/mean: {max(count.values()) / 10_000:.3f}; "
      f"traffic per cell, busiest/mean: {max(load.values()) / (total / 10):.3f}, "
      f"quietest/mean: {min(load.values()) / (total / 10):.3f}")
cap, bounded, off_keys, off_traffic = 1.25 * total / 10, Counter(), 0, 0.0
for k in sorted(KEYS, key=lambda k: h(k + "|arrival")):
    for i, c in enumerate(prefs[k]):
        if bounded[c] + rate[k] <= cap:
            bounded[c] += rate[k]
            off_keys, off_traffic = off_keys + (i > 0), off_traffic + (rate[k] if i else 0)
            break
print(f"bounded load, cap 1.25x mean: traffic busiest/mean {max(bounded.values()) / (total / 10):.3f}; "
      f"tenants off first choice {off_keys / len(KEYS):.1%}; traffic off first choice {off_traffic / total:.1%}")

print("\n5. Weighted rendezvous: score = -weight / ln(hash / 2^64); cell-0 has weight 2, the rest 1")
weight = {c: 2.0 if c == "cell-0" else 1.0 for c in ten}
share = Counter(max(ten, key=lambda c: -weight[c] / log((h(f"{k}:{c}") + 1) / 2**64)) for k in KEYS)
print(f"cell-0 share: {share['cell-0'] / len(KEYS):.1%} (target 2/11 = {2 / 11:.1%}); "
      f"cell-1 share: {share['cell-1'] / len(KEYS):.1%} (target 1/11 = {1 / 11:.1%})")

print("\n6. Rendezvous scores (hash / 2^64) for the worked example")
for w in ("t42", "t99"):
    print(w, "  ".join(f"{c}={h(f'{w}:{c}') / 2**64:.3f}" for c in ("cell-a", "cell-b", "cell-c")))
```

The full output:

```text
1. Grow 10 -> 11 cells, shrink 10 -> 9 by removing cell-3
scheme                     moved on add  moved on remove  busiest/mean
hash % N                         90,876           90,087         1.011
ring, 1 point per cell            8,068              208         3.593
ring, 100 points per cell         7,782           11,688         1.169
rendezvous                        9,054           10,021         1.019
maglev, 65,537 slots              9,256           10,118         1.018
jump                              8,911   last cell only         1.018
jump, remove cell-9                               10,175

2. Keys moved between two cells that both still exist (0 = minimal disruption)
N=10  ring, 100 points   add: moved  7,782, extra    0   remove: moved 11,688, extra    0
N=10  rendezvous         add: moved  9,054, extra    0   remove: moved 10,021, extra    0
N=10  maglev             add: moved  9,256, extra  242   remove: moved 10,118, extra  197
N=100 ring, 100 points   add: moved  1,096, extra    0   remove: moved  1,108, extra    0
N=100 rendezvous         add: moved  1,011, extra    0   remove: moved  1,008, extra    0
N=100 maglev             add: moved  1,554, extra  581   remove: moved  1,519, extra  535

3. Top-3 subsets (shuffle sharding with rendezvous)
subsets changed 10 -> 11: 27,182; each lost exactly one member: True
tenants sharing >=1 cell with user-0: 70.7%; sharing all 3: 0.80% (possible subsets: 120)

4. Skewed traffic: Zipf(s=1) request rates, rendezvous over 10 cells
busiest tenant: 8.3% of all traffic
keys per cell, busiest/mean: 1.019; traffic per cell, busiest/mean: 2.187, quietest/mean: 0.709
bounded load, cap 1.25x mean: traffic busiest/mean 1.250; tenants off first choice 6.1%; traffic off first choice 13.2%

5. Weighted rendezvous: score = -weight / ln(hash / 2^64); cell-0 has weight 2, the rest 1
cell-0 share: 17.8% (target 2/11 = 18.2%); cell-1 share: 9.0% (target 1/11 = 9.1%)

6. Rendezvous scores (hash / 2^64) for the worked example
t42 cell-a=0.829  cell-b=0.694  cell-c=0.106
t99 cell-a=0.937  cell-b=0.159  cell-c=0.941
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
