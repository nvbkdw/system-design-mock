---
title: Designing Facebook's home feed from scratch, one bottleneck at a time
summary: Design Facebook's feed the way Meta did: gather it when the app opens instead of fanning out on write, then fix each bottleneck that followed, from rack memory and ranking compute to posts from accounts you don't follow.
date: 2026-12-05
tags: [news feed, fan-out, ranking, storage]
---

It's 2012, and you have to design Facebook's News Feed. It must answer 10 billion feed queries a day in 60 ms on average, for people with up to 5,000 friends who also follow Pages with millions of fans. Most system design guides start by copying each new post into every follower's feed list. Facebook weighed that design, called it Megafeed, and rejected it. This post designs the feed again from scratch, one version at a time, the way Facebook built it. Each version starts with the problem the previous one ran into. It then adopts the design Meta published in a talk, paper or blog post, and shows how that design solved the problem and what it broke next. Eight versions take the feed from 2012 to 2026, and one decision survives all of them: Facebook builds your feed when you open the app, not ahead of time.

**Who this is for.** You know the textbook feed design (fan-out on write, fan-out on read, the celebrity hybrid) and the general ideas of sharding, replication and scatter-gather. You may be preparing for a system design interview. You haven't read Meta's primary sources. By the end you should be able to sketch Multifeed's read and write paths from memory, name the constraint that forced each version, and say which constraint would make you precompute a feed instead.

**How to read this post.** "We" is the designer working through the problem, and every design we adopt is one Meta published, cited with its year. Quotes come from the sources listed at the end. Where the sources are silent and I reconstruct a mechanism, the claim is marked *(inference)*. Ranking model internals, ads, integrity classifiers, client rendering and Instagram are out of scope. The summary at the end puts all eight versions in one table.

---

## Requirements: Facebook's feed in 2012

Every version below is judged against these requirements, so they come first. They are taken from Facebook's two 2012 talks: Serkan Piantino's at QCon New York and Sanjeev Kumar's HPCA keynote.

- **What the feed does:** it shows what your friends and the Pages you follow did recently, grouped into stories and ranked by relevance. A story groups actions about one object, for example a photo plus the comments on it. Deletes and privacy changes must apply the next time the feed loads.
- **Scale** (QCon 2012, slide 7): "10 billion homepage views and feed queries per day," about 116,000 per second on average *(arithmetic)*, at "60 ms average latency" and a "99.999% average query success rate."
- **Growth:** "Total data and query volume triples each year" (QCon 2012, slide 20).
- **A lopsided graph:** a reader's sources are capped, because Facebook limits friends to 5,000. A writer's audience isn't, because a Page can have millions of fans.
- **Frequent change:** both talks give ease of iteration as a reason for their design, so the team expected to keep changing ranking and what counts as a story.

Meta's 2021 ranking post uses a hypothetical user named Juan, and so does this post. Assume Juan has 500 friends. Two of them have posted recently: Wei, a photo of a cocker spaniel, and Saanvi, a video from a morning run. Each version below follows Juan's feed load.

## v0, the textbook answer: copy each post into every follower's feed

Start with the design most guides give, because the first real version is defined by what Facebook found wrong with it. It's called push, or fan-out on write:
- **Write path:** a new post's ID is inserted into a capped feed list for each follower, usually only for followers who were recently active.
- **Read path:** read your own list, add recent posts from the few large accounts you follow, then rank.
- **Celebrity exception:** accounts above a follower threshold aren't fanned out, because one post from an account with 100 million followers would mean 100 million inserts.

For Juan, reads don't get cheaper than this. When Wei posts the photo, its ID lands in the list of every one of Wei's friends, Juan's included. When Juan opens the app, the server reads one list. Facebook had a name for the push half of this design: Megafeed, "Broadcast writes to your friends" (QCon 2012).

## v1 (2012): Gather the feed when it's opened

### Problem: push turns one post into millions of writes

Push makes reads cheap by paying for them at write time, and on Facebook's graph that bill has no upper limit. Piantino's QCon talk compares Megafeed with the alternative and gives the verdict on slide 11:

> Chose Multifeed
> - Write amplification makes the storage needs expensive in Megafeed
> - Developing with read-time aggregation is flexible
> - Memory and network easier to engineer around
> - Never have huge fan-out write to do, only bounded (<10k) fan-out read

Kumar's HPCA keynote states the same choice in graph terms. Push means "Distribute actions by reader … Write broadcasts, read one location." Pull means "Distribute actions by writer … Write one location, read gathers." The keynote's argument is that "In a social graph, the number of incoming edges is much smaller than the outgoing ones." Its slide places two numbers side by side, 9,000,000 and 621, without labels. My reading is that 9,000,000 is the audience of a large Page and 621 is the number of sources one reader follows *(inference)*.

Together, the two talks name three problems with push at Facebook's scale:
- **Storage:** every post is stored once per follower. That is the "write amplification" on the QCon slide.
- **An unbounded worst case:** a writer's audience has no cap, so one post can mean millions of inserts. The celebrity exception patches this only for accounts above the threshold.
- **Slow iteration:** a precomputed list bakes in today's definition of a story, and changing it means rebuilding lists that already exist *(inference)*. The keynote's case for the alternative is that it's "More dynamic: Easier to iterate."

### Design: Multifeed, an index sharded by author and gathered on each request

So we flip the design. Each action is stored once, next to its author's other actions, and the feed is gathered when Juan opens the app. Facebook called this Multifeed: "Multi-fetch and aggregate stories at read time" (QCon 2012). It has five parts (QCon 2012, HPCA 2012, Meta 2015):
- **Aggregator:** the query engine. It is stateless and CPU-heavy. It gathers, aggregates, ranks and filters.
- **Leaf:** "indexes most recent News Feed actions and stores them in memory" (2015). In 2012 leaves were "In-memory (mostly) databases" and made up "About 50% of the total LOC."
- **Replica:** a group of leaves that together hold the entire index. HPCA calls it a set: "Each set (10s of machines) has the entire index." The 2015 post says "Usually 20 leaf servers." In this first layout every server ran one aggregator and one leaf: "Each replica had 20 aggregators and 20 leaves" (2015).
- **Tailer:** the pipeline that "directs user actions and feedback into a leaf storage layer in real time" (2015).
- **Persistent storage:** "raw logs and snapshots for reloading a leaf from scratch" (2015).

**The social graph underneath.** Multifeed indexes what people did. Who is connected to whom lives in the social graph, and every feed load depends on it. Juan's friends and the Pages he follows decide which leaves to ask. The comments, likes and privacy settings on Wei's photo decide what the story shows and whether Juan may see it at all. Facebook serves that graph from TAO, a store that models everything as objects (nodes) and associations (edges) between them (TAO, 2013). Facebook's post introducing TAO describes what one visit asks of it: "Every time any one of over a billion active users visits Facebook … they are presented with hundreds of pieces of information from the social graph." "Users see News Feed stories; comments, likes, and shares for those stories; photos and check-ins from their friends." The paper's abstract gives the scale: "TAO can process a billion reads and millions of writes each second."

To see how TAO serves the graph at that scale, watch the paper's talk from USENIX ATC 2013:

[USENIX ATC '13 - TAO: Facebook's Distributed Data Store for the Social Graph](https://www.youtube.com/watch?v=sNIvHttFjdI)

**Figure 1. A feed load touches one aggregator and every leaf in one replica. The whole replica sits in one rack because that traffic is heavy. The dashed link to TAO is my reading: the sources don't say which component reads the graph.**

```mermaid
flowchart LR
  FE[Frontend: PHP] -->|Juan feed query| AG[Aggregator: stateless]
  subgraph R1[Replica 1: about 20 leaves in one rack]
    L1[Leaf 1]
    L2[Leaf 2]
    LN[Leaf 20]
  end
  AG -->|friends on leaf 1| L1
  AG -->|friends on leaf 2| L2
  AG -->|friends on leaf 20| LN
  AG -.->|friend list, privacy data| G[(TAO: social graph)]
  T[[Tailers: actions routed by author]] --> R1
  T --> R2[Replicas 2 to N: same index]
  S[(Raw logs and snapshots)] -.->|reload a leaf| R1
```

**The read path.** Juan's feed load, step by step:
1. The frontend sends Juan's feed query to an aggregator. If that aggregator is unreachable, the frontend picks another: "If an aggregator is inaccessible, just pick another" (HPCA 2012).
2. The aggregator gets Juan's friend list, which lives in the social graph. TAO is the likely source, but no source says whether the aggregator reads it from TAO directly *(inference)*.
3. The index is "sharded by Writer" (HPCA 2012), so each friend's activity lives on exactly one leaf of a replica. The aggregator groups Juan's 500 friend IDs by leaf. If they spread evenly, that is about 25 friends per leaf. It sends each leaf the IDs it owns *(inference: the batching)*. The keynote states the consequence: "Every read (query) involves one aggregator and every leaf in the set." The QCon talk counts "~40 requests per feed query" and doesn't say why that is twice the number of leaves.
4. Each leaf finds Wei, Saanvi and its other assigned friends, scans each one's recent activity newest first, and returns what it finds.
5. The aggregator does the rest of the job as the QCon talk lists it: "Gather it in a central place; Group into stories; Rank stories by relevance; Serialize the results."
6. If a leaf is down, the aggregator retries that part on another replica: "If a leaf is inaccessible, failover the request to a different set" (HPCA 2012).

**The write path.** Because the index is "sharded by Writer" and every replica "has the entire index," each new action has to reach one leaf in every replica (HPCA 2012). The tailers do that work, and it shows up on the leaves: "The leaf server spends 10 percent of CPU to execute these real-time updates" (2015). Three consequences follow:
- **Friends see a post seconds later, not instantly.** The delay is tailer lag into each replica. The sources don't say how the author sees their own post right away.
- **Deletes don't chase copies.** The 2021 inventory is "any non-deleted post," filtered when the feed is read, so a delete delivered through the tailer takes effect on the next query.
- **Privacy is checked when content is shown.** The TAO paper says Facebook checks privacy "each time the content is viewed" (TAO, 2013).

Catching up after an outage isn't documented for Multifeed. Unicorn, Facebook's social-graph search index from the same period, documents one approach. Each index server records the timestamp of the last update it applied per category. After a network partition or a machine replacement, the tailer asks for those timestamps and resends the missing updates. That is a comparison, not a description of Multifeed.

### Result: fan-out is bounded by friends, not fans

Count the work in both designs, and push's unbounded worst case is gone.
- **Reads are bounded.** The friend cap limits how many authors one feed load has to look up, which is the "<10k" on the QCon slide. Because the index is sharded by author, the aggregator sends one request per leaf, not one per friend, so Juan's 500 friends cost about 20 leaf requests.
- **Writes no longer depend on audience size.** When Juan posts once, push inserts the post into 500 friends' lists. Multifeed appends it once per replica, and by 2015 Facebook had "added hundreds of replicas to accommodate the traffic growth over time." For an ordinary user the number of copies is about the same either way. The difference shows on a Page with 9,000,000 fans: push inserts 9,000,000 times, and Multifeed still appends once per replica. *(The counting is mine. The inputs are the sources'.)*
- **Changes apply on the next query.** A new ranking rule or story definition takes effect on the next feed load, with no lists to rebuild.

| | Push (v0, Megafeed-style) | Pull (v1, Multifeed) |
|---|---|---|
| Work per post | One insert per follower | One append per replica of the index |
| Work per feed load | Read one list | Query every leaf of one replica, then merge |
| Deletes and privacy changes | Find and fix every copy | Filter when the feed is read |
| Changing what counts as a story | Rebuild existing lists *(inference)* | The next query sees the change |

Pull doesn't remove write cost. It trades write amplification for read amplification, and Facebook chose the one it could bound. Write cost now grows with the number of replicas, and the number of replicas is set by read traffic.

**What breaks next.** Every query touches every leaf in a replica, and the keynote names the cost: "Very high network load between aggregator and leafs." So it is "Important to keep a full leaf set within a single rack." A replica can hold only what fits in one rack, and the data triples every year.

## v2 (2012): Fit a whole replica in one rack

### Problem: every query hits every leaf, and data triples each year

v1 put the whole index inside one rack per replica, so the leaf's storage format now sets the capacity of the whole system. The QCon talk spends most of its slides on this problem. Slide 20 states the squeeze: total data is limited by "how much data can be 'local' (i.e. within a single rack)," and "Total data and query volume triples each year." Server memory grows over time, "but we don't retrofit."

A leaf has four jobs (slide 16):
- "Must store a number of users on each leaf"
- "Once we find a user, we want to scan his/her activity in time order"
- "Want to have an easy way of adding new activity without locking"
- "Most natural data structure is a hashtable to a linked list"

The first three formats either wasted the rack's memory or couldn't use anything but memory:

| Generation | Format | Why it moved on |
|---|---|---|
| Gen 1 | `stl::unordered_map<int64_t, list<action*> >` | "Storage overhead due to internal structures, alignment"; "Tons of pointer dereference, cache invalidation"; "Memory fragmentation, so CPU usage trends upward"; "Memory leakage leading to process restarts" |
| Gen 1.5 | `boost::multi_index_container` plus jemalloc | "Slowed memory leakage quite a bit," but the shape didn't change |
| Gen 2: memory pools | "Allocate a huge array once," "Round robin insert actions into it," STL index on top | "Requires fixed size actions"; still limited by RAM |

Flash offered a way past the RAM limit: "Read latency and throughput about 10% of main RAM," "Sizes of 1TB or more," and persistent. The keynote confirms where it went: Facebook "Uses Flash on leafs" to keep a full leaf set in one rack. The open question was how to use it.

### Wrong turn: letting the kernel manage mmap'd flash

The obvious idea was to put everything on flash, `mmap` it, and "let the kernel do the work of picking pages to keep in RAM, when to flush changes to disk." If the process crashed, it could "restart and mmap yourself back to life." In practice (slide 25) the kernel "Syncs written pages aggressively," is "Optimized for spinning disks, not flash," and "When the kernel does something, it tends to grab locks. End up with unresponsive servers during syncs."

Facebook kept `mmap` and `madvise` but took the decisions about syncing and eviction back into the application. Anyone tempted to treat a memory-mapped file as a free database runs into the same problem.

### Design: Tauren, append-only chunks with a linked list per user

The next format, Tauren (generation 3 in the talk), keeps the memory-mapped file but lets the leaf decide what stays in RAM and when to write. Slide 26 describes it:
- "Mmap large chunks (~1GB) of address space"
- "Some are volatile and writable, others are persistent and read only"
- "Do your own syncing of a volatile chunk to persistent chunk"
- "Keep a separate index into the first action by a user (in a volatile chunk) and linked list down the rest of the way"
- "Write variable sized actions if you want"

**Figure 2. In Tauren, each user's actions form a linked list that runs backward through append-only chunks, and evicting old data means unmapping the oldest chunk. The layout follows slides 26–27. The record fields are illustrative.**

```
per-user index (volatile, RAM):   user_id ──► address of that user's newest action
                                       │
address space ────────────────────────┼─────────────────────────────────────────►
[ evicted ][ chunk k-2  ][ chunk k-1  ][ chunk k                             ]
  unmapped   persistent    persistent    volatile, writable  ◄── tailer appends
             read-only     read-only
             on flash      on flash
     ▲
global_limit: a pointer below this is "off the end", so stop scanning

record = [ len | type | ts | actor | object_id | prev ──► same user's previous record | payload ]
```

Read and write then look roughly like this. The slides describe the layout, not the code, so the sketch is mine.

```python
# Illustrative sketch of Tauren-style access, not Facebook's code.
def recent_actions(user_id, since_ts, cap):
    p = head[user_id]                  # newest action, in the volatile chunk
    out = []
    while p >= global_limit and len(out) < cap:
        rec = load(p)                  # served from RAM or flash, by chunk
        if rec.ts < since_ts:
            break
        out.append(rec)
        p = rec.prev                   # same user's previous action
    return out

def append(user_id, action):           # called when the tailer delivers an action
    p = volatile_chunk.write(action, prev=head[user_id])  # write the bytes first
    head[user_id] = p                  # one pointer store makes it visible
```

The final pointer store is how "adding new activity without locking" can work. A reader sees either the old newest action or the new one, never a half-written record *(inference: the slides state the goal, not the mechanism)*.

Two more details matter in practice:
- **Snapshots:** slide 27 lists a "Bonus: spawn a sub process and snapshot volatile chunks to disk." A forked child gets a copy-on-write view of memory and can write it out while the parent keeps serving. A leaf that has to start from nothing reloads from "raw logs and snapshots" (2015).
- **Reuse:** "Lots of products at Facebook look like feed, need fast graph reads," so Tauren became a C++ template over a stored type, an index key and an order key that "Assumes things come in roughly sorted by order key." It was "Used on a number of projects at Facebook." Its successor, Centrifuge (generation 4), dropped the ordering assumption. It would "Store stuff in RAM in a big priority queue (b-tree actually)," "Store stuff on disk in a big sorted file," and merge the two periodically, so "things can come in any order and still be sorted on disk."

The talk's own retrospective is modest. The slide says, "We wouldn't necessarily have written from scratch today" and names Redis and LevelDB. Centrifuge, a RAM b-tree merged into a sorted file, is close to a one-level LSM tree.

### Result: evicting data costs one munmap, but quiet users need protecting

Tauren fits more history into a rack. Recent chunks stay in RAM, older ones sit on flash, and the leaf can "Decide when/if to hit flash/disk." Eviction became cheap: "When you run out of space, just unmap/delete old data, and set a global limit so you know not to follow pointers off the end." That is one `munmap` per chunk, with no per-user cleanup and no compaction. Lists that pointed into the dropped chunk are cut short the next time a reader reaches `global_limit`.

Cheap eviction has a victim. Slide 20 names the users who suffer most when old data goes first: "Increasing focus on 'needy' users. Few friends, less recent activity." Their feed has to reach further back in time, which is exactly the data a time-ordered log drops first. Each format answered this differently:
- **Memory pools:** round-robin insertion overwrites the oldest slot on the leaf, whoever it belongs to. So the allocator could "scan for spaces" and use something "more complicated than round robin … (e.g. keep at least 2 actions per user)."
- **Tauren:** the slides don't say. Copying a user's last few records forward into the newest chunk before the oldest one is dropped would do it *(inference)*.
- **Centrifuge:** "Make your own decision about what to keep," applied when RAM is merged into the file. This works like a compaction filter in an LSM store.

Meta never published the retention window. The 2021 post defines eligible inventory as posts made "since his last login," so a leaf must keep at least as much history as a typical gap between logins *(inference)*.

**What breaks next.** So far, a candidate is roughly something Juan's friends did since his last visit. Juan doesn't read everything he's shown, and a story he scrolled past never comes back.

## v3 (2013): Bring back stories people scrolled past

### Problem: people read only 57% of their feed

v2 decides what Juan could see. This version is about what he actually saw. In August 2013 Facebook began explaining News Feed changes in a "News Feed FYI" series, and the first post gave the size of the problem: "on average 1,500 potential stories from friends, people they follow and Pages," from which News Feed would "prioritize an average of 300 stories out of these 1,500 stories to show each day." Of the stories shown, many went unread: "Previously, people read 57% of the stories in their News Feeds, on average."

If the candidate set is only what's new since the last visit, the other 43% are lost. A friend's photo that Juan never scrolled down to yesterday isn't a candidate today.

### Design: story bumping, with per-viewer seen state

We widen the candidate set to include stories Juan was shown but never saw. Facebook's version: stories "that people did not scroll down far enough to see can reappear near the top of News Feed" if they "are still getting lots of likes and comments." Press coverage called this story bumping.

Here is what that asks of the architecture *(inference throughout this list)*. Suppose Juan opened Facebook yesterday and never scrolled down to Wei's photo. Today that photo is a candidate again. Three things follow:
- Leaves must keep activity from before Juan's last visit.
- The read path needs per-viewer state: which stories were already shown, and which were actually seen.
- "Still getting lots of likes and comments" is cheap to detect in an index sorted by author, because a friend's comment on Wei's photo is a new action by that friend. It sits at the head of the friend's list, and the aggregator groups it with the photo into one story.

The 2021 post later names both behaviors: "unread bumping logic," for fresh posts ranked in previous sessions but not yet seen, and "action-bumping logic," for posts Juan has seen that "triggered an interesting conversation among his friends."

### Result: 70% of stories read, at the cost of more history per query

The 2013 post reports the effect:
- "When the unread stories were resurfaced, the fraction of stories read increased to 70%."
- In "a recent test with a small number of users," likes, comments and shares rose 5% on organic stories from friends and 8% on organic stories from Pages.

The cost lands on the same machines as before. Leaves keep more history in the rack budget from v2, and each query carries per-viewer state and more candidates to the aggregator *(inference)*.

**What breaks next.** The aggregator does the gathering, grouping and ranking, so every addition to the query costs aggregator CPU. In this layout, aggregator CPU came packaged with a full copy of the index.

## v4 (2015): Add CPU without buying RAM

### Problem: the only way to add read capacity was another full replica

This is the least intuitive rule in the system, and by 2015 it had Facebook buying far more RAM than it needed. Every query touches every leaf in a replica, so a replica can serve about as many queries per second as its busiest leaf can handle. Adding leaves to a replica doesn't help:
- Each query now fans out to more leaves, so the slowest response tends to get slower.
- Each leaf holds fewer authors, but the fixed cost per request stays the same.
- The replica must still fit in one rack.

More leaves per replica buy memory, not throughput. So there are two separate knobs:
- **Leaves per replica:** sized by memory, enough RAM and flash to hold the whole index inside one rack.
- **Number of replicas:** sized by queries per second, plus spare replicas for failover.

The 2012 numbers give a sense of the load. At about 116,000 queries per second and about 40 leaf requests per query, that is roughly 4.6 million leaf requests per second across the fleet, before peaks. *(Arithmetic on the QCon figures.)*

Yufei Zhu's 2015 post on the Multifeed redesign explains why the second knob was expensive. Each server ran one aggregator and one leaf, and "The capacity was planned based on the CPU demand to serve user requests." So every increment of aggregator CPU arrived with a full RAM copy of the index. The post's verdict: "It became clear that there was memory over-build since it was not the resource needed when more replicas were added."

Sharing servers also made replicas fragile. "A heavy request from a user with a lot of friends" could spike the aggregator's CPU, and then "the leaf running on the same server could become unstable." From there it spread: "Any aggregator (and its corresponding server) that interacted with the leaf could also become unstable, leading to a cascade of problems within the replica." Even in steady state, aggregator and leaf threads competed for CPU caches, which caused "cache conflict and resource contention" and extra context switches.

### Design: aggregators on CPU servers, leaves on memory servers

We split the two roles onto hardware shaped for each. Facebook's redesign used two server types. "Server type A" had intensive CPU capacity and ran aggregators. "Server type B" had large memory and ran leaves. They went "from conceptual design to final deployment in only a few months," retrofitting the existing setup.

**Figure 3. Before 2015, adding CPU meant adding a full replica, RAM included. After the split, CPU and memory scale separately.**

```mermaid
flowchart TB
  subgraph Before[Before 2015: one replica]
    direction LR
    B1[Server 1: aggregator + leaf]
    B2[Server 2: aggregator + leaf]
    B3[... 20 servers]
  end
  subgraph After[After 2015: one replica]
    direction LR
    A1[CPU servers: aggregators] --> M1[Memory servers: leaves, ratio 20:5 or 20:4]
  end
  Before -->|disaggregate| After
```

### Result: 75–80% less RAM, and one heavy query can't take down a replica

The reported results:
- "By adjusting the ratio between the aggregators and leaves, we can reduce the overall CPU-to-RAM ratio from 20:20 to 20:5 or 20:4. This is a 75 percent to 80 percent reduction in RAM consumption." The post doesn't define the ratio. Read as aggregator servers to leaf servers per replica, it means each memory server now holds what four or five old leaves held *(inference)*.
- 40% better efficiency across Multifeed's memory and CPU, and "Average client latency from aggregator is 10 percent lower."
- "Any aggregator failure is an independent event, it won't affect other aggregators and leaves."

In Juan's terms, nothing changed about the query. It still fans out to every leaf of one replica. But a replica is now defined by memory alone, aggregators form a separate pool sized by CPU, and a heavy query from someone with 5,000 friends can no longer destabilize a leaf.

**What breaks next.** Gathering candidates is now cheap to scale. Scoring them isn't. The aggregator's "Rank stories by relevance" step grows with both the number of candidates and the size of the models.

## v5 (2021): Rank 1,000+ candidates in passes

### Problem: full models on every candidate, for 2 billion people, in real time

By 2021, gathering candidates was no longer the hard part. Scoring them was. Meta's ranking post, by Akos Lada, Meihong Wang and Tak Yan, puts it plainly: "We need to score all the posts available for more than 2 billion people (more than 1,000 posts per user, per day, on average), which is challenging." It has to happen "in real time," and "for each person on Facebook there are thousands of signals we need to evaluate." Scoring each eligible post once would already mean at least 2 trillion viewer–post pairs a day *(arithmetic on the 2021 figures)*.

The request path is one you'll recognize from v1: "Our system architecture uses a Web/PHP layer, which queries the feed aggregator," and "the feed aggregator fetches actions and objects, along with an object summary, from the feed leaf databases." The leaves now return enough about each object to compute ranking features without a second lookup. The eligible inventory for Juan is "any non-deleted post shared with Juan by a friend, Group, or Page" made since his last login, plus the two bumping rules from v3.

### Design: a cheap pass to about 500, then full scoring on predictor machines

We stop running the expensive models on everything. A cheap model cuts the candidates first, and the full models run on machines of their own.

**Figure 4. In 2021 the aggregator and leaves still gather candidates. A cheap pass cuts them to about 500 before the expensive models run on separate predictor machines.**

```mermaid
flowchart LR
  FE[Web/PHP] --> AG[Feed aggregator]
  AG --> LD[(Feed leaf databases: actions, objects, object summaries)]
  LD --> INV[Eligible inventory: 1,000+ posts]
  INV --> IN[Integrity processes]
  IN --> P0[Pass 0: lightweight model keeps about 500]
  P0 --> P1[Pass 1: main score, computed in parallel on predictors]
  P1 --> P2[Pass 2: contextual rules such as content-type diversity]
  P2 --> FE
```

The passes, quoted:
- **Integrity:** "First, certain integrity processes are applied to every post."
- **Pass 0:** "a lightweight model is run to select approximately 500 of the most relevant posts for Juan that are eligible for ranking."
- **Pass 1:** "the main scoring pass, where each story is scored independently and then all ~500 eligible posts are ordered by score." The score is a weighted sum of predicted outcomes, Vᵢⱼₜ = wᵢⱼₜ₁Yᵢⱼₜ₁ + … + wᵢⱼₜₖYᵢⱼₜₖ. The models run "for all candidate stories in parallel on multiple machines, called predictors."
- **Pass 2:** "the contextual pass," where "contextual features, such as content-type diversity rules, are added."

The post gives the reason for the passes in one sentence: "This helps us rank fewer stories with high recall in later passes so that we can use more powerful neural network models."

### Result: the expensive work per request is bounded

The post's own example settles Juan's feed: the system "would rank Saanvi's running video higher than Wei's cocker spaniel photo," because it predicts a higher probability that Juan will like the video.

Two moves from earlier versions return here:
- **Pass 0 bounds compute the way the friend cap bounds fan-out.** The expensive models see about 500 candidates per request, however large the inventory grows.
- **Predictors repeat the 2015 split.** Ranking gets its own CPU pool, just as aggregators got theirs. The aggregator and leaves described in 2012 are still named in 2021.

**What breaks next.** Every candidate in the 2021 inventory comes from someone Juan is connected to: a friend, a Group or a Page. Meta now wanted the feed to do a second job as well.

## v6 (2022): Split one feed into Home and Feeds

### Problem: one ranked feed serves both catching up and discovery

This time the pressure came from the product, not the servers, but it split the read path in two. Meta's July 2022 post, "Introducing Home and Feeds on Facebook," gives the reason: "We understand you may want more options when it comes to sorting and seeing your content." It also says, "We're investing in AI to best serve recommended content in this ranked experience."

The post is a product announcement and states no technical problem. My reading is that one ranked feed was serving two jobs that want different queries *(inference)*. Catching up with people you know wants your connections' posts, newest first. Discovery wants recommendations, ranked.

### Design: two read paths, ranked with recommendations or recent from connections only

We give each job its own surface:
- **Home:** "the tab you first see when you open Facebook to discover new content." It is "uniquely personalized to you through our machine learning ranking system," which "takes into account thousands of signals." The post describes Home as becoming "more of a discovery engine."
- **Feeds:** "a new way to find the most recent posts from your friends, Favorites, Pages and groups." It shows "the content from the people and communities you're already connected with on Facebook." "There are no Suggested For You posts in Feeds and ads are included."

### Result: Home no longer depends only on your friends' activity

Here is how the split maps onto the architecture *(inference)*. Feeds is what a Multifeed-style query returns with ranking switched off: connected sources only, ordered by recency. Home is the v5 pipeline plus a second kind of candidate, recommended content that doesn't come from Juan's connections at all. In the 2021 description, every eligible post came from a friend, Group or Page Juan was connected to. Home is where recommendations become a first-class source next to those connections.

**What breaks next.** Recommendations need candidates, and Multifeed can't supply them.

## v7 (2023): Retrieve posts from accounts you don't follow

### Problem: an index of your friends' activity can't return anything else

Multifeed answers one question: what did the people Juan is connected to do recently? The aggregator queries the leaves with Juan's friend list, so a post from someone Juan doesn't follow can never come back from that query, however good it is.

Meta AI's June 2023 post describes what the feed now had to search instead: "the tens of billions of pieces of content that are outside of a person's network of Facebook or Instagram connections." It calls this "a complex engineering challenge to intelligently match tens of billions of pieces of content" to the interests of nearly 3 billion people. Two more constraints from the post:
- These functions "need to work in real time and need to work well for new people on our platforms."
- "New people and new content enter our platforms every single day."

The source mattered because of its share. Citing Mark Zuckerberg's earnings call, the post says "more than 20 percent of content in a person's Facebook and Instagram feeds is now recommended by AI from people, groups, or accounts they don't follow."

### Design: ML retrieval narrows billions of posts to hundreds before ranking

We add a second kind of candidate source and merge the sources before ranking. The 2023 post separates the two kinds of candidate. Connected content is "the most relevant content from their particular connections — the friends, accounts, Groups, and Pages they've chosen to follow." Unconnected content comes from retrieval: "We built retrieval systems that take just hundredths of a second to narrow billions of pieces of content down to thousands and then to a few hundred that are relevant to a particular person's interests." Then "Our ranking systems then select the final items based on pointwise and listwise predictions."

The December 2024 post on Facebook's video delivery system describes the video tab, not the home feed, but it shows the shared machinery underneath both. Its starting problem was fragmentation. "Maintaining multiple video products and services leads to a fragmented user and developer experience," and infrastructure that wasn't consolidated across mobile, server and ranking "led to slowdowns when trying to implement modern recommendation features." Part of the answer is shared: "we've built a common infrastructure to build, define, and configure various types of feeds," naming the main News Feed, Marketplace and Groups. What it says about that machinery:
- **Pipeline:** "candidate retrieval from multiple types of retrieval ML models, various filtering, point-wise ranking, list-wise ranking, and heuristic-diversity control."
- **Load-dependent ranking:** "elastic ranking" lets "dynamic variants of the ranking queries … run based on system load and capacity availability."
- **Privacy:** "ranking can't execute these privacy checks," so the server runs them, as v1 did.
- **Pagination:** a tail load is requested when the client's in-memory pool "has three or fewer video stories." The "contract between ranking and server is dynamic page size, while the contract between server and client is fixed page size."

**Figure 5. From 2023 the home feed merges candidates from several retrieval sources before ranking in stages, and friends' content is one of those sources. This combines the 2023 and 2024 posts. The exact order of merging and filtering is my reading.**

```mermaid
flowchart LR
  C[Connected content: friends, Groups, Pages you follow] --> M[Merge candidates]
  U[Unconnected content: ML retrieval, billions to a few hundred] --> M
  M --> F[Filtering]
  F --> PW[Pointwise ranking]
  PW --> LW[Listwise ranking and diversity]
  LW --> SV[Server: privacy checks, page sizing]
  SV --> CL[Client: in-memory pool, tail loads]
```

### Result: friends' content becomes one candidate source among several

Juan's feed can now include a post from someone he has never heard of, and the friends index becomes one input among several. Retrieval is also another bound: it narrows billions of posts to a few hundred before any expensive model runs, the same move as pass 0 in v5.

None of the posts after 2021 names Multifeed, aggregators or leaves. The connected-content source in Figure 5 is my placeholder for whatever serves it today. A pull over an index sorted by author is the design the public record last described, not one it confirms for 2023 or later *(inference)*. What did survive is the decision from v1: candidates are gathered and ranked when you open the app, not precomputed into a list for you.

**What breaks next.** Retrieval learns from what people engaged with in the past. That works for interests people already have, and fails for the one they picked up last week.

## v8 (2026): Give each declared interest its own retrieval

### Problem: retrieval learned from past engagement never finds a brand-new interest

The 2023 post already named the case: "Someone may be an avid runner for a while but then develop a passion for mountain biking, for example." Say Juan is that person. He has never liked or watched a mountain-biking post, so nothing in his history points retrieval toward one.

Meta's November 2026 "Your Algorithm" post, by Jiarui Wang and colleagues, describes the root cause. "Traditionally, the recommendation systems behind what people see on Facebook have learned from implicit engagement signals." "While this allows them to scale well, it also means they adapt slowly and capture little nuance." The post's new feature, Interested In, lets people state interests in their own words, and it names the hard parts of acting on one:
- "An interest added to Interested In needs to deliver relevant content quickly, without crowding out everything else."
- "The ranking funnel matches interests to candidates using embeddings, which are fast but coarse."
- Without retrieval of its own, "content about a brand-new interest might never enter the ranking pipeline at all."

### Design: four retrieval sources per interest, plus an LLM reranker

We give every declared interest its own retrieval, and then limit how much any one interest can take. From the 2026 post:
- **Retrieval:** "Each interest in Interested In drives four dedicated retrieval sources." "Two find matching content directly (through search and through clusters of closely related topics)." "Two extend reach through the content graph and item-to-item similarity." The reason: "Retrieving explicitly for each interest ensures enough relevant candidates for downstream ranking."
- **Topic cleanup:** an LLM turns the phrases people type into clean topics.
- **Turns:** "Retrieval also fetches candidates for only one interest per request, so every interest gets a turn."
- **Limits:** a control layer "caps each interest's daily contribution," and "New interests receive extra weight for a limited period."
- **Removal:** after ranking, "a fine-tuned LLM reviews the ranked list and removes content it judges to be related to an interest recently added to Not Interested In." On the device, "cache invalidation … removes matching candidates that are already queued for display."

**Figure 6. One declared interest gets four retrieval sources of its own, then has to win its place through the same ranking as every other candidate. The stages follow the 2026 post. The figure's layout is mine.**

```mermaid
flowchart LR
  I[Juan adds an interest: mountain biking] --> N[LLM turns the phrase into a clean topic]
  N --> S1[Search]
  N --> S2[Topic clusters]
  N --> S3[Content graph]
  N --> S4[Item-to-item similarity]
  S1 --> M[Merge with other sources: one interest per request]
  S2 --> M
  S3 --> M
  S4 --> M
  M --> R[Ranking: new interests weighted up, capped per day]
  R --> L[Fine-tuned LLM removes Not Interested In matches]
  L --> CL[Client: drops queued matches]
```

### Result: a new interest reaches ranking right away, without crowding out the rest

Here is how each part answers the problems the post named *(the pairing is mine)*:
- **Never entering the pipeline:** dedicated retrieval guarantees that mountain-biking posts reach ranking, even though Juan has never engaged with one.
- **Delivering quickly:** the extra weight for new interests lifts those candidates while Juan's history catches up.
- **Not crowding out everything else:** one interest per request and a daily cap keep a new interest from taking over the feed.
- **Coarse embeddings:** the LLM steps work on meaning rather than embedding distance, cleaning up typed phrases on the way in and catching Not Interested In matches on the way out. The post describes both steps but doesn't tie them to the embedding problem.

The shape is v7's again. A new problem gets a new candidate source, bounded per request, merged before ranking. Juan's feed is still assembled when he opens the app.

## Summary: the feed in eight moves

Each row is one version above: what changed, and the constraint from the previous version that forced it.

| Version | What changed | The constraint that forced it |
|---|---|---|
| [v1, 2012](#v1-2012-gather-the-feed-when-it-s-opened) | Pull (Multifeed) chosen over push (Megafeed) | Write amplification made push storage expensive |
| [v2, 2012](#v2-2012-fit-a-whole-replica-in-one-rack) | Leaf storage rebuilt as mmap'd chunks on flash | A full replica must fit in one rack, and data triples each year |
| [v3, 2013](#v3-2013-bring-back-stories-people-scrolled-past) | Unseen stories can resurface | People read only 57% of the stories in their feed |
| [v4, 2015](#v4-2015-add-cpu-without-buying-ram) | Aggregators moved off the leaf servers | CPU and RAM were added together, and one heavy query could destabilize a replica |
| [v5, 2021](#v5-2021-rank-1-000-candidates-in-passes) | Ranking in passes on separate predictor machines | More than 1,000 eligible posts per user per day |
| [v6, 2022](#v6-2022-split-one-feed-into-home-and-feeds) | Home (ranked, with recommendations) split from Feeds (most recent, connected only) | People wanted "more options" for sorting, and Home was becoming "a discovery engine" |
| [v7, 2023](#v7-2023-retrieve-posts-from-accounts-you-don-t-follow) | Retrieval of content from accounts you don't follow | An index of friends' activity can't return content from outside your network, and that content was now more than 20% of the feed |
| [v8, 2026](#v8-2026-give-each-declared-interest-its-own-retrieval) | Retrieval per declared interest, plus an LLM reranker | Without its own retrieval, "content about a brand-new interest might never enter the ranking pipeline at all" |

Across the eight versions, two moves repeat:
- **When work grew without limit, Facebook capped it per request.** The friend cap bounds the fan-out read (v1). Pass 0 bounds the expensive models (v5). Retrieval narrows billions of posts to hundreds (v7). Each interest gets one turn per request (v8).
- **When two resources were bought together, Facebook split them.** Aggregators moved off the leaf servers (v4), and ranking moved onto predictors (v5).

Through all eight versions, the decision from v1 held: the feed is gathered and ranked when you open the app.

## Choosing where to build a feed

Back to the opening question: if you were designing a feed today, would you precompute it or build it at read time? The constraints, and what Meta's history says about each:

| If your system has… | Favor | Evidence from Meta's history |
|---|---|---|
| Few sources per reader (capped) but unbounded audiences per writer | Build at read time from an index sharded by author | v1: "the number of incoming edges is much smaller than the outgoing ones"; "only bounded (<10k) fan-out read" |
| Ranking or story definitions that change often | Build at read time | v1: "Developing with read-time aggregation is flexible"; "More dynamic: Easier to iterate" |
| Deletes and privacy changes that must apply on the next load | Build at read time, and check at view time | v1: "non-deleted" inventory (2021); privacy checked "each time the content is viewed" (TAO) |
| Unbounded sources per reader, light or chronological ranking, and a very tight read budget | Precompute for typical writers and pull from the largest ones (the textbook hybrid) | Not Meta's documented design. It's the standard answer for asymmetric follow graphs |
| Read-path CPU growing faster than the index | Separate the CPU tier from the memory tier | v4: RAM down 75–80%, efficiency up 40% |
| A large candidate set and an expensive model | Rank in passes: a cheap model cuts candidates before the expensive one runs | v5: 1,000+ eligible posts cut to about 500 at pass 0 |
| Wanted candidates that aren't reachable from the graph | Add retrieval sources and merge them before ranking | v7: more than 20% from accounts you don't follow; v8: four sources per declared interest |

One comparison captures the core trade-off. Under push, a post costs one write per follower, so the heavy tail of large accounts dominates write cost. Under Multifeed-style pull, a post costs one write per replica, and the number of replicas grows with read traffic. Pull also pays for a full in-memory copy of recent activity in every replica. Pull wins when the audience distribution has a heavy tail and the replica count stays modest. Facebook had both, with hundreds of replicas against audiences of millions. The balance shifts toward push when audiences are small and even, read traffic is huge, and ranking is simple enough that a precomputed list is nearly the final answer.

> **Using this in a design interview**
> - Give the textbook hybrid first, then say: "Facebook actually builds the feed at read time. It rejected push, which it called Megafeed, because of write amplification." That contrast is the senior signal.
> - Draw four boxes: frontend, stateless aggregator, about 20 in-memory leaves forming one replica in one rack, and tailers writing to every replica.
> - State the capacity rule: leaves per replica are sized by memory, the number of replicas by QPS. Every query touches every leaf, so only a whole new replica adds read throughput.
> - Show the fan-out is bounded. The index is sharded by author, so 500 friends means about 20 leaf requests, not 500. The 5,000-friend cap keeps it under 10k.
> - Deletes and privacy are enforced at read time, so there are no per-viewer copies to clean up.
> - When the interviewer pushes on scale, walk the next bottlenecks in order: CPU and memory bought together (split the tiers), too many candidates to score (rank in passes), candidates outside the graph (add retrieval sources).
> - Numbers worth memorizing: 10B queries a day at 60 ms average (2012); about 40 leaf requests per query; tailers use 10% of leaf CPU; 75–80% RAM saved by the 2015 split; 1,000+ candidates cut to about 500 (2021); more than 20% of the feed from accounts you don't follow (2023).

## Where Meta's sources go quiet

The public record leaves these questions open. If an interviewer asks about one, say it's undocumented and give your design.

**Resolved by the sources:** how users map to leaves. The answer is "Index sharded by Writer" (HPCA 2012).

**Still open:**
- **Friend lists:** TAO serves the social graph, but no source says whether the aggregator reads Juan's friend list from TAO directly or from a copy.
- **Request count:** why a feed query made ~40 leaf requests when a replica had ~20 leaves.
- **Tailers:** which log they read, and how a leaf catches up after an outage.
- **Retention:** how long a leaf keeps activity, and how Tauren protects quiet users from eviction.
- **The author's own post:** how they see it immediately despite tailer lag.
- **Home feed pagination:** the 2024 details cover the video tab only.
- **Multiple regions:** listed in 2012 under "Challenges for another day," and never covered publicly for feed.
- **Multifeed today:** whether it still exists under that name. 2021 is the last mention of feed aggregators and leaves.

---

## Sources

- Serkan Piantino, "Facebook News Feed: Social data at scale," QCon New York, 2012-06-18 (slides). [PDF](https://qconnewyork.com/ny2016/ny2012/dl/qcon-newyork-2012/slides/facebook%20news-feed%20qcon%202012.pdf)
- Sanjeev Kumar, "Social Networking at Scale," HPCA 2012 keynote (slides 40–49 cover News Feed). [PDF](https://www.ece.lsu.edu/hpca-18/files/HPCA2012_Facebook_Keynote.pdf)
- Facebook, "News Feed FYI: A Window Into News Feed," August 2013. [Meta for Business copy](https://business.meta.com/news/News-Feed-FYI-A-Window-Into-News-Feed/). Date and the name "story bumping": [TechCrunch, 2013-08-06](https://techcrunch.com/2013/08/06/facebook-story-bumping/)
- Nathan Bronson et al., "TAO: Facebook's Distributed Data Store for the Social Graph," USENIX ATC 2013. [Paper](https://www.usenix.org/conference/atc13/technical-sessions/presentation/bronson) · [Talk video](https://www.youtube.com/watch?v=sNIvHttFjdI)
- Mark Marchukov, "TAO: The power of the graph," Engineering at Meta, 2013-06-25. [Post](https://engineering.fb.com/2013/06/25/core-infra/tao-the-power-of-the-graph/)
- Michael Curtiss et al., "Unicorn: A System for Searching the Social Graph," VLDB 2013. [PDF](https://www.vldb.org/pvldb/vol6/p1150-curtiss.pdf)
- Yufei Zhu, "Serving Facebook Multifeed: Efficiency, performance gains through redesign," Engineering at Meta, 2015-03-10. [Post](https://engineering.fb.com/2015/03/10/production-engineering/serving-facebook-multifeed-efficiency-performance-gains-through-redesign/)
- Akos Lada, Meihong Wang, Tak Yan, "How machine learning powers Facebook's News Feed ranking algorithm," Engineering at Meta, 2021-01-26. [Post](https://engineering.fb.com/2021/01/26/ml-applications/news-feed-ranking/)
- Meta, "Introducing Home and Feeds on Facebook," 2022-07-21. [Post](https://about.fb.com/news/2022/07/home-and-feeds-on-facebook/)
- Meta AI, "The AI behind unconnected content recommendations on Facebook and Instagram," 2023-06-29. [Post](https://ai.meta.com/blog/ai-unconnected-content-recommendations-facebook-instagram/)
- Colin Smith et al., "Inside Facebook's video delivery system," Engineering at Meta, 2024-12-10. [Post](https://engineering.fb.com/2024/12/10/video-engineering/inside-facebooks-video-delivery-system/)
- Jiarui Wang et al., "Your Algorithm: Giving People More Ways to Personalize Facebook Recommendations," Engineering at Meta, 2026-11-10. [Post](https://engineering.fb.com/2026/11/10/ml-applications/your-algorithm-giving-people-more-ways-to-personalize-facebook-recommendations/)
