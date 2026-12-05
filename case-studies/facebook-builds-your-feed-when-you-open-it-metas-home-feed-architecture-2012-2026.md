---
title: Facebook builds your feed when you open it: Meta's home feed architecture, 2012–2026
summary: Facebook rejected fan-out on write in 2012 and still builds your feed when you open it. How that read-time design outlived four bottlenecks: rack memory, coupled CPU and RAM, ranking compute, and candidates from outside your friends.
date: 2026-12-05
tags: [news feed, fan-out, ranking, storage]
---

Ask a system design guide how to build a news feed and you'll usually get fan-out on write. When someone posts, you copy the post ID into every follower's feed list, and you pull celebrities' posts at read time because copying those would cost too much. Facebook weighed the push half of that design, called it Megafeed, and rejected it. Since at least 2012, your Facebook feed has been assembled when you open the app: a server asks about twenty in-memory machines for your friends' recent activity, merges what comes back, and ranks it. That read-time design has outlived every redesign since. What changed was the bottleneck. First it was memory per rack. Then it was CPU and RAM that could only be bought together. Then it was the compute needed to rank more than 1,000 candidates. Finally it was that the best candidates no longer came from your friends. This post follows one feed load through each era, using Meta's own talks and posts, and marks where the public record stops.

**Who this is for.** You know the textbook feed design (fan-out on write, fan-out on read, the celebrity hybrid) and the general ideas of sharding, replication and scatter-gather. You may be preparing for a system design interview. You haven't read Meta's primary sources. By the end you should be able to sketch Multifeed's read and write paths from memory, explain why Facebook added capacity by adding whole replicas, and say which constraint would make you choose a precomputed feed instead.

**How to read the evidence.** Quotes come from the sources listed at the end, each tagged with its year. Where the sources are silent and I reconstruct a mechanism, the claim is marked *(inference)*. Ranking model internals, ads, integrity classifiers, client rendering and Instagram are out of scope.

**The feed in eight moves.** Each row is a change Meta published and the constraint that forced it. The rest of the post takes them in order.

| Year | What changed | The constraint that forced it |
|---|---|---|
| 2012 | Pull (Multifeed) chosen over push (Megafeed) | Write amplification made push storage expensive |
| 2012 | Leaf storage rebuilt as mmap'd chunks on flash | A full replica must fit in one rack, and data triples each year |
| 2013 | Unseen stories can resurface | People read only 57% of the stories in their feed |
| 2015 | Aggregators moved off the leaf servers | CPU and RAM were added together, and one heavy query could destabilize a replica |
| 2021 | Ranking in passes on separate predictor machines | More than 1,000 eligible posts per user per day |
| 2022 | Home (ranked, with recommendations) split from Feeds (most recent, connected only) | People wanted "more options" for sorting, and Home was becoming "a discovery engine" |
| 2023 | Retrieval of content from accounts you don't follow | An index of friends' activity can't return content from outside your network, and that content was now more than 20% of the feed |
| 2026 | Retrieval per declared interest, plus an LLM reranker | Without its own retrieval, "content about a brand-new interest might never enter the ranking pipeline at all" |

---

## The answer most guides give: push, with a celebrity exception

This design is the baseline every later section is measured against, so here it is in brief:

- **Write path:** a new post's ID is inserted into a capped feed list for each follower, usually only for followers who were recently active.
- **Read path:** read your own list, add recent posts from the few large accounts you follow, then rank.
- **Celebrity exception:** accounts above a follower threshold aren't fanned out, because one post from an account with 100 million followers would mean 100 million inserts.

Facebook compared exactly this shape with the alternative. The table frames that comparison in the terms the rest of this post uses.

| | Push (Megafeed-style) | Pull (Multifeed-style) |
|---|---|---|
| Work per post | One insert per follower | One append per replica of the index |
| Work per feed load | Read one list | Query every shard of one replica, then merge |
| Deletes and privacy changes | Find and fix every copy | Filter when the feed is read |
| Changing what counts as a story | Backfill existing lists *(inference)* | The next query sees the change |

The trade is write amplification against read amplification. The 2012 decision comes down to which one Facebook could bound.

## 2012: Facebook chose to gather at read time

The clearest statement of the decision is four bullets on one slide. In June 2012, Serkan Piantino of Facebook NYC presented the News Feed backend at QCon New York. He named the two options: Megafeed, "Broadcast writes to your friends," and Multifeed, "Multi-fetch and aggregate stories at read time." Then he gave the verdict (QCon 2012, slide 11):

> Chose Multifeed
> - Write amplification makes the storage needs expensive in Megafeed
> - Developing with read-time aggregation is flexible
> - Memory and network easier to engineer around
> - Never have huge fan-out write to do, only bounded (<10k) fan-out read

A second Facebook talk that year, Sanjeev Kumar's HPCA 2012 keynote "Social Networking at Scale," gives the same choice in graph terms. Push means "Distribute actions by reader … Write broadcasts, read one location." Pull means "Distribute actions by writer … Write one location, read gathers." The keynote gives two reasons for pull: it is "More dynamic: Easier to iterate," and "In a social graph, the number of incoming edges is much smaller than the outgoing ones." The slide places two numbers side by side, 9,000,000 and 621, without labels. My reading is that 9,000,000 is the audience of a large Page and 621 is the number of sources one reader follows *(inference)*. Either way, the asymmetry is the argument. A writer's audience is unbounded, so push has an unbounded worst case. A reader's sources are capped by the product (Facebook limits friends to 5,000), so pull's worst case is bounded. That is the "<10k" on the QCon slide.

The scale this served in 2012 (QCon, slide 7):
- 10 billion homepage views and feed queries per day
- 60 ms average latency
- 99.999% average query success rate

## One feed load in 2012: one aggregator, ~20 leaves, one rack

Every later redesign changes some part of this request path, so it's worth walking through once in detail. Meta's 2021 ranking post uses a hypothetical user named Juan, and so does this post. Assume Juan has 500 friends. Two of them have posted recently: Wei, a photo of a cocker spaniel, and Saanvi, a video from a morning run.

The pieces (QCon 2012, HPCA 2012, Meta 2015):
- **Aggregator:** the query engine. It is stateless and CPU-heavy. It gathers, aggregates, ranks and filters.
- **Leaf:** "indexes most recent News Feed actions and stores them in memory" (2015). In 2012 leaves were "In-memory (mostly) databases" and made up "About 50% of the total LOC."
- **Replica:** a group of leaves that together hold the entire index. HPCA calls it a set: "Each set (10s of machines) has the entire index." The 2015 post says "Usually 20 leaf servers."
- **Tailer:** the pipeline that "directs user actions and feedback into a leaf storage layer in real time" (2015).
- **Persistent storage:** "raw logs and snapshots for reloading a leaf from scratch" (2015).

**Figure 1. A feed load touches one aggregator and every leaf in one replica. The whole replica sits in one rack because that traffic is heavy.**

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
  T[[Tailers: actions routed by author]] --> R1
  T --> R2[Replicas 2 to N: same index]
  S[(Raw logs and snapshots)] -.->|reload a leaf| R1
```

The request, step by step:
1. The frontend sends Juan's feed query to an aggregator. If that aggregator is unreachable, the frontend picks another: "If an aggregator is inaccessible, just pick another" (HPCA 2012).
2. The aggregator gets Juan's friend list. The sources don't say from where. The graph cache, TAO, is the likely place *(inference)*.
3. The index is "sharded by Writer" (HPCA 2012), so each friend's activity lives on exactly one leaf of a replica. The aggregator groups Juan's 500 friend IDs by leaf. If they spread evenly, that is about 25 friends per leaf. It sends each leaf the IDs it owns *(inference: the batching)*. The keynote states the consequence: "Every read (query) involves one aggregator and every leaf in the set." The QCon talk counts "~40 requests per feed query" and doesn't say why that is twice the number of leaves.
4. Each leaf finds Wei, Saanvi and its other assigned friends, scans each one's recent activity newest first, and returns what it finds.
5. The aggregator does the rest of the job as the QCon talk lists it: "Gather it in a central place; Group into stories; Rank stories by relevance; Serialize the results." A story is what the aggregator builds by grouping actions about one object, for example a photo plus the comments on it.
6. If a leaf is down, the aggregator retries that part on another replica: "If a leaf is inaccessible, failover the request to a different set" (HPCA 2012).

Two constraints from the keynote shape everything after this. There is "Very high network load between aggregator and leafs," so it is "Important to keep a full leaf set within a single rack." And Facebook "Uses Flash on leafs to ensure this." A replica can only be as large as one rack, which makes the next section, how a leaf stores data, a capacity question.

## Inside a leaf: from STL maps to mmap'd chunks on flash

The leaf decides how much history fits in a rack, so its storage format sets the capacity of the whole system. The QCon talk spends most of its slides on it, including two wrong turns.

The requirements (slide 16):
- "Must store a number of users on each leaf"
- "Once we find a user, we want to scan his/her activity in time order"
- "Want to have an easy way of adding new activity without locking"
- "Most natural data structure is a hashtable to a linked list"

The format went through five generations:

| Generation | Format | Why it moved on |
|---|---|---|
| v1 | `stl::unordered_map<int64_t, list<action*> >` | "Storage overhead due to internal structures, alignment"; "Tons of pointer dereference, cache invalidation"; "Memory fragmentation, so CPU usage trends upward"; "Memory leakage leading to process restarts" |
| v1.5 | `boost::multi_index_container` plus jemalloc | "Slowed memory leakage quite a bit," but the shape didn't change |
| v2: memory pools | "Allocate a huge array once," "Round robin insert actions into it," STL index on top | "Requires fixed size actions"; still limited by RAM |
| v3: Tauren | About 1 GB `mmap`'d chunks, an index to each user's newest action, then a linked list | Became a reusable template; the format itself stayed |
| v4: Centrifuge | "Store stuff in RAM in a big priority queue (b-tree actually)," "Store stuff on disk in a big sorted file," merge them periodically | Handles keys that arrive in any order and gives locality on disk |

**The instructive wrong turn: letting the kernel manage it.** Flash had arrived: "Read latency and throughput about 10% of main RAM," "Sizes of 1TB or more," and persistent. The obvious idea was to put everything on flash, `mmap` it, and "let the kernel do the work of picking pages to keep in RAM, when to flush changes to disk." If the process crashed, it could "restart and mmap yourself back to life." In practice (slide 25) the kernel "Syncs written pages aggressively," is "Optimized for spinning disks, not flash," and "When the kernel does something, it tends to grab locks. End up with unresponsive servers during syncs." Facebook kept `mmap` and `madvise` but took the decisions about syncing and eviction back into the application. Anyone tempted to treat a memory-mapped file as a free database runs into the same problem.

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

Slide 26 describes the design:
- "Mmap large chunks (~1GB) of address space"
- "Some are volatile and writable, others are persistent and read only"
- "Do your own syncing of a volatile chunk to persistent chunk"
- "Keep a separate index into the first action by a user (in a volatile chunk) and linked list down the rest of the way"
- "Write variable sized actions if you want"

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
- **Reuse:** "Lots of products at Facebook look like feed, need fast graph reads," so Tauren became a C++ template over a stored type, an index key and an order key that "Assumes things come in roughly sorted by order key." It was "Used on a number of projects at Facebook." Centrifuge dropped the ordering assumption: "things can come in any order and still be sorted on disk."

The talk's own retrospective is modest. The slide says, "We wouldn't necessarily have written from scratch today" and names Redis and LevelDB. Centrifuge, a RAM b-tree merged into a sorted file, is close to a one-level LSM tree.

## How a leaf decides what to forget

Juan's feed can only show what a leaf still holds, so eviction policy is a product decision as well as a storage one. Two numbers from slide 20 set the pressure. Total data is limited by "how much data can be 'local' (i.e. within a single rack)," and "Total data and query volume triples each year." Server memory grows over time, "but we don't retrofit."

Each generation handled the limit differently:
- **Memory pools: a global ring.** Round-robin insertion overwrites the oldest slot on the leaf, whoever it belongs to. A friend of Juan's who posts once a month would lose that post when the ring wraps. So the allocator could "scan for spaces" and use something "more complicated than round robin … (e.g. keep at least 2 actions per user)." That puts a per-user minimum under time-based eviction.
- **Tauren: drop whole chunks.** "When you run out of space, just unmap/delete old data, and set a global limit so you know not to follow pointers off the end." Eviction costs one `munmap` per chunk, with no per-user cleanup and no compaction. Lists that pointed into the dropped chunk are cut short the next time a reader reaches `global_limit`. Recent chunks stay in RAM, older ones sit on flash, and you "Decide when/if to hit flash/disk."
- **Centrifuge: retention is up to the application.** "Make your own decision about what to keep," applied when RAM is merged into the file. This works like a compaction filter in an LSM store.

Why does the per-user minimum matter? Slide 20 names the users who suffer most from time-based eviction: "Increasing focus on 'needy' users. Few friends, less recent activity." Their feed has to reach further back in time, which is exactly the data a time-ordered log drops first. The slides don't say how Tauren protects quiet users. Copying a user's last few records forward into the newest chunk before the oldest one is dropped would do it *(inference)*.

Meta never published the retention window. The 2021 post defines eligible inventory as posts made "since his last login," so a leaf must keep at least as much history as a typical gap between logins *(inference)*.

## Tailers: one write per replica, not per follower

Pull doesn't remove write cost. It moves it into the tailers and makes it a different shape. Because the index is "sharded by Writer" and every replica "has the entire index," each action has to reach one leaf in every replica (HPCA 2012). That work is visible on the leaves: "The leaf server spends 10 percent of CPU to execute these real-time updates" (2015).

The difference shows up when you count copies.
- **Juan posts once.** Push inserts the post into 500 friends' lists. Multifeed appends it once per replica. By 2015 Facebook had "added hundreds of replicas to accommodate the traffic growth over time." So for an ordinary user, the number of copies is about the same order either way.
- **A Page with 9,000,000 fans posts once.** Push inserts 9,000,000 times. Multifeed still appends once per replica.

So the win isn't fewer writes for the average post. Write cost stops depending on audience size and depends on the number of replicas instead, and the number of replicas is set by read traffic. That is what "Never have huge fan-out write to do" means in practice. *(The counting is mine. The inputs are the sources'.)*

What the tailer path implies for freshness and correctness:
- **Friends see a post seconds later, not instantly.** The delay is tailer lag into each replica. The sources don't say how the author sees their own post right away.
- **Deletes don't chase copies.** The 2021 inventory is "any non-deleted post," filtered when the feed is read, so a delete delivered through the tailer takes effect on the next query.
- **Privacy is checked when content is shown.** The TAO paper says Facebook checks privacy "each time the content is viewed" (TAO, 2013). The 2024 video post says "ranking can't execute these privacy checks." They run in the serving layer.
- **Catching up after an outage isn't documented for Multifeed.** Unicorn, Facebook's social-graph search index from the same period, documents one approach. Each index server records the timestamp of the last update it applied per category. After a network partition or a machine replacement, the tailer asks for those timestamps and resends the missing updates. That is a comparison, not a description of Multifeed.

## Why another replica was the only way to add read capacity

This is the least intuitive rule in the system. Every query touches every leaf in a replica, so a replica can serve about as many queries per second as its busiest leaf can handle. Adding leaves to a replica doesn't help:
- Each query now fans out to more leaves, so the slowest response tends to get slower.
- Each leaf holds fewer authors, but the fixed cost per request stays the same.
- The replica must still fit in one rack.

More leaves per replica buy memory, not throughput. So there are two separate knobs:
- **Leaves per replica:** sized by memory, enough RAM and flash to hold the whole index inside one rack.
- **Number of replicas:** sized by queries per second, plus spare replicas for failover.

The 2012 numbers give a sense of the load. 10 billion queries a day is about 116,000 queries per second on average. At about 40 leaf requests per query, that is roughly 4.6 million leaf requests per second across the fleet, before peaks. *(Arithmetic on the QCon figures.)* The rule had a hidden cost while aggregators shared servers with leaves. The 2015 section covers it.

## 2013: story bumping made "what you haven't seen" part of the query

Before 2013, the candidate set was roughly what your friends had done since your last visit. In August 2013 Facebook began explaining News Feed changes in a "News Feed FYI" series. The first post gave the size of the problem: "on average 1,500 potential stories from friends, people they follow and Pages," from which News Feed would "prioritize an average of 300 stories out of these 1,500 stories to show each day."

Then it changed the candidate set. Stories "that people did not scroll down far enough to see can reappear near the top of News Feed" if they "are still getting lots of likes and comments." Press coverage called this story bumping. The measured effect:
- "Previously, people read 57% of the stories in their News Feeds, on average."
- "When the unread stories were resurfaced, the fraction of stories read increased to 70%."
- In "a recent test with a small number of users," likes, comments and shares rose 5% on organic stories from friends and 8% on organic stories from Pages.

Here is what that asks of the architecture *(inference throughout this paragraph)*. Suppose Juan opened Facebook yesterday and never scrolled down to Wei's photo. Today that photo is a candidate again. Three things follow:
- Leaves must keep activity from before Juan's last visit.
- The read path needs per-viewer state: which stories were already shown, and which were actually seen.
- "Still getting lots of likes and comments" is cheap to detect in an index sorted by author, because a friend's comment on Wei's photo is a new action by that friend. It sits at the head of the friend's list, and the aggregator groups it with the photo into one story.

The 2021 post later names both behaviors: "unread bumping logic," for fresh posts ranked in previous sessions but not yet seen, and "action-bumping logic," for posts Juan has seen that "triggered an interesting conversation among his friends."

## 2015: separating aggregators from leaves after one heavy user destabilized a replica

The 2012 layout put an aggregator and a leaf on every server: "Each replica had 20 aggregators and 20 leaves." That made the replica rule expensive. "The capacity was planned based on the CPU demand to serve user requests," so every increment of aggregator CPU arrived with a full RAM copy of the index. The 2015 post's verdict: "It became clear that there was memory over-build since it was not the resource needed when more replicas were added."

Sharing servers also made replicas fragile. Yufei Zhu's 2015 post describes the failure that ended the layout. "A heavy request from a user with a lot of friends" could spike the aggregator's CPU, and then "the leaf running on the same server could become unstable." From there it spread: "Any aggregator (and its corresponding server) that interacted with the leaf could also become unstable, leading to a cascade of problems within the replica."

Sharing servers had a steady-state cost as well. Aggregator and leaf threads competed for CPU caches, which caused "cache conflict and resource contention" and extra context switches. Real-time updates took 10% of leaf CPU.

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

The redesign used two server types. "Server type A" had intensive CPU capacity and ran aggregators. "Server type B" had large memory and ran leaves. The reported results:
- "By adjusting the ratio between the aggregators and leaves, we can reduce the overall CPU-to-RAM ratio from 20:20 to 20:5 or 20:4. This is a 75 percent to 80 percent reduction in RAM consumption." The post doesn't define the ratio. Read as aggregator servers to leaf servers per replica, it means each memory server now holds what four or five old leaves held *(inference)*.
- 40% better efficiency across Multifeed's memory and CPU, and "Average client latency from aggregator is 10 percent lower."
- "Any aggregator failure is an independent event, it won't affect other aggregators and leaves."
- They went "from conceptual design to final deployment in only a few months," retrofitting the existing setup.

In Juan's terms, nothing changed about the query. It still fans out to every leaf of one replica. But a replica is now defined by memory alone, aggregators form a separate pool sized by CPU, and a heavy query from someone with 5,000 friends can no longer destabilize a leaf.

## 2021: ranking 1,000+ candidates in passes

By 2021 gathering candidates was no longer the hard part. Scoring them was. Meta's ranking post, by Akos Lada, Meihong Wang and Tak Yan, describes a request path you'll recognize from 2012: "Our system architecture uses a Web/PHP layer, which queries the feed aggregator," and "the feed aggregator fetches actions and objects, along with an object summary, from the feed leaf databases." The leaves now return enough about each object to compute ranking features without a second lookup.

The scale: Meta needs to score posts "for more than 2 billion people (more than 1,000 posts per user, per day, on average)," "in real time." The eligible inventory for Juan is "any non-deleted post shared with Juan by a friend, Group, or Page" made since his last login, plus the two bumping rules from 2013.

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
- **Pass 0:** "a lightweight model is run to select approximately 500 of the most relevant posts for Juan."
- **Pass 1:** "the main scoring pass, where each story is scored independently and then all ~500 eligible posts are ordered by score." The score is a weighted sum of predicted outcomes, Vᵢⱼₜ = wᵢⱼₜ₁Yᵢⱼₜ₁ + … + wᵢⱼₜₖYᵢⱼₜₖ. The models run "for all candidate stories in parallel on multiple machines, called predictors."
- **Pass 2:** "the contextual pass," where "contextual features, such as content-type diversity rules, are added."

The post's own example settles Juan's feed: the system "would rank Saanvi's running video higher than Wei's cocker spaniel photo," because it predicts a higher probability that Juan will like the video.

Two points carry over from the earlier eras. First, the aggregator and leaves described in 2012 are still named in 2021. The new tier, predictors, gives ranking its own CPU pool, the same move as the 2015 split: CPU-heavy work gets machines of its own. Second, pass 0 is the compute version of bounding fan-out on read: like the friend cap, it limits the expensive work per query, whatever the size of the inventory.

## 2022: Home and Feeds split one feed into two read paths

In July 2022 Meta split the product into two surfaces, and the split shows two kinds of read query side by side. From "Introducing Home and Feeds on Facebook":

- **Home:** "the tab you first see when you open Facebook to discover new content." It is "uniquely personalized to you through our machine learning ranking system," which "takes into account thousands of signals." The post says, "We're investing in AI to best serve recommended content," and describes Home as becoming "more of a discovery engine."
- **Feeds:** "a new way to find the most recent posts from your friends, Favorites, Pages and groups." It shows "the content from the people and communities you're already connected with on Facebook." "There are no Suggested For You posts in Feeds and ads are included."
- **The reason given:** "We understand you may want more options when it comes to sorting and seeing your content."

Here is how that maps onto the architecture *(inference)*. Feeds is what a Multifeed-style query returns with ranking switched off: connected sources only, ordered by recency. Home is the 2021 pipeline plus a second kind of candidate, recommended content that doesn't come from Juan's connections at all. In the 2021 description, every eligible post came from a friend, Group or Page Juan was connected to. Home is where recommendations become a first-class source next to those connections.

## 2023–2026: when the best posts don't come from your friends

An index of your friends' activity can only return what your connections did. Once more than a fifth of the feed comes from elsewhere, candidates need another source. Three Meta posts describe it.

**2023: retrieval over content outside your network.** Meta AI's June 2023 post separates the two kinds of candidate. Connected content is "the most relevant content from their particular connections — the friends, accounts, Groups, and Pages they've chosen to follow." Unconnected content comes from "the tens of billions of pieces of content that are outside of a person's network." Citing Mark Zuckerberg's earnings call, the post says "more than 20 percent of content in a person's Facebook and Instagram feeds is now recommended by AI from people, groups, or accounts they don't follow." On retrieval: "We built retrieval systems that take just hundredths of a second to narrow billions of pieces of content down to thousands and then to a few hundred." Ranking then selects "based on pointwise and listwise predictions."

**2024: one shared feed stack.** The December 2024 post on Facebook's video delivery system describes the video tab, not the home feed, but it shows the common machinery: "we've built a common infrastructure to build, define, and configure various types of feeds," naming "the main News Feed, Marketplace, Groups." What it says about that machinery:
- **Pipeline:** "candidate retrieval from multiple types of retrieval ML models, various filtering, point-wise ranking, list-wise ranking, and heuristic-diversity control."
- **Load-dependent ranking:** "elastic ranking" lets "dynamic variants of the ranking queries … run based on system load and capacity availability."
- **Privacy:** "ranking can't execute these privacy checks," so the server runs them.
- **Pagination:** a tail load is requested when the client's in-memory pool "has three or fewer video stories." The "contract between ranking and server is dynamic page size, while the contract between server and client is fixed page size."

**2026: retrieval per declared interest.** The November 2026 "Your Algorithm" post lets people state interests in their own words. "Each interest in Interested In drives four dedicated retrieval sources":
- "Two find matching content directly (through search and through clusters of closely related topics)."
- "Two extend reach through the content graph and item-to-item similarity."

The surrounding controls:
- "Retrieval also fetches candidates for only one interest per request, so every interest gets a turn."
- A control layer "caps each interest's daily contribution."
- "New interests receive extra weight for a limited period."
- An LLM turns typed phrases into clean topics.
- After ranking, "a fine-tuned LLM reviews the ranked list" to remove content matching a recent "Not Interested In."
- On the device, "cache invalidation … removes matching candidates that are already queued for display."

**Figure 5. By 2026 the home feed merges candidates from several retrieval sources before ranking in stages, and friends' content is one of those sources. This combines the 2023, 2024 and 2026 posts. The exact order of merging and filtering is my reading.**

```mermaid
flowchart LR
  C[Connected content: friends, Groups, Pages you follow] --> M[Merge candidates]
  U[Unconnected content: ML retrieval, billions to a few hundred] --> M
  I[Per-interest retrieval: search, topic clusters, content graph, item-to-item] --> M
  M --> F[Filtering]
  F --> PW[Pointwise ranking]
  PW --> LW[Listwise ranking and diversity]
  LW --> LLM[LLM reranker: removes Not Interested In matches]
  LLM --> SV[Server: privacy checks, page sizing]
  SV --> CL[Client: in-memory pool, tail loads]
```

None of the posts after 2021 names Multifeed, aggregators or leaves. The friends source in Figure 5 is my placeholder for whatever serves connected content today. A pull over an index sorted by author is the design the public record last described, not one it confirms for 2026 *(inference)*. What did survive is the principle from 2012: candidates are gathered and ranked when you open the app, not precomputed into a list for you.

## Where Meta's sources go quiet

The public record leaves these questions open. If an interviewer asks about one, say it's undocumented and give your design.

**Resolved by the sources:** how users map to leaves. The answer is "Index sharded by Writer" (HPCA 2012).

**Still open:**
- **Friend lists:** where the aggregator gets Juan's friend list. TAO is likely but not stated.
- **Request count:** why a feed query made ~40 leaf requests when a replica had ~20 leaves.
- **Tailers:** which log they read, and how a leaf catches up after an outage.
- **Retention:** how long a leaf keeps activity, and how Tauren protects quiet users from eviction.
- **The author's own post:** how they see it immediately despite tailer lag.
- **Home feed pagination:** the 2024 details cover the video tab only.
- **Multiple regions:** listed in 2012 under "Challenges for another day," and never covered publicly for feed.
- **Multifeed today:** whether it still exists under that name. 2021 is the last mention of feed aggregators and leaves.

## Choosing where to build a feed

Back to the opening question: when do you precompute a feed, and when do you build it at read time? The constraints, and what Meta's history says about each:

| If your system has… | Favor | Evidence from Meta's history |
|---|---|---|
| Few sources per reader (capped) but unbounded audiences per writer | Build at read time from an index sharded by author | "the number of incoming edges is much smaller than the outgoing ones"; "only bounded (<10k) fan-out read" |
| Ranking or story definitions that change often | Build at read time | "Developing with read-time aggregation is flexible"; "More dynamic: Easier to iterate" |
| Deletes and privacy changes that must apply on the next load | Build at read time, and check at view time | "non-deleted" inventory (2021); privacy checked "each time the content is viewed" (TAO) |
| Unbounded sources per reader, light or chronological ranking, and a very tight read budget | Precompute for typical writers and pull from the largest ones (the textbook hybrid) | Not Meta's documented design. It's the standard answer for asymmetric follow graphs |
| Read-path CPU growing faster than the index | Separate the CPU tier from the memory tier | 2015: RAM down 75–80%, efficiency up 40% |
| A large candidate set and an expensive model | Rank in passes: a cheap model cuts candidates before the expensive one runs | 2021: 1,000+ eligible posts cut to about 500 at pass 0 |
| Wanted candidates that aren't reachable from the graph | Add retrieval sources and merge them before ranking | 2023: more than 20% from accounts you don't follow |

One comparison captures the core trade-off. Under push, a post costs one write per follower, so the heavy tail of large accounts dominates write cost. Under Multifeed-style pull, a post costs one write per replica, and the number of replicas grows with read traffic. Pull also pays for a full in-memory copy of recent activity in every replica. Pull wins when the audience distribution has a heavy tail and the replica count stays modest. Facebook had both, with hundreds of replicas against audiences of millions. The balance shifts toward push when audiences are small and even, read traffic is huge, and ranking is simple enough that a precomputed list is nearly the final answer.

> **Using this in a design interview**
> - Give the textbook hybrid first, then say: "Facebook actually builds the feed at read time. It rejected push, which it called Megafeed, because of write amplification." That contrast is the senior signal.
> - Draw four boxes: frontend, stateless aggregator, about 20 in-memory leaves forming one replica in one rack, and tailers writing to every replica.
> - State the capacity rule: leaves per replica are sized by memory, the number of replicas by QPS. Every query touches every leaf, so only a whole new replica adds read throughput.
> - Show the fan-out is bounded. The index is sharded by author, so 500 friends means about 20 leaf requests, not 500. The 5,000-friend cap keeps it under 10k.
> - Deletes and privacy are enforced at read time, so there are no per-viewer copies to clean up.
> - For a ranked feed: gather 1,000+ candidates, cut them to about 500 with a cheap model, score them on separate predictor machines, then apply diversity rules.
> - For a modern feed: friends' content is one candidate source next to embedding-based retrieval of unconnected content (more than 20% of the feed since 2023).
> - Numbers worth memorizing: 10B queries a day at 60 ms average (2012); about 40 leaf requests per query; tailers use 10% of leaf CPU; 75–80% RAM saved by the 2015 split.

---

## Sources

- Serkan Piantino, "Facebook News Feed: Social data at scale," QCon New York, 2012-06-18 (slides). [PDF](https://qconnewyork.com/ny2016/ny2012/dl/qcon-newyork-2012/slides/facebook%20news-feed%20qcon%202012.pdf)
- Sanjeev Kumar, "Social Networking at Scale," HPCA 2012 keynote (slides 40–49 cover News Feed). [PDF](https://www.ece.lsu.edu/hpca-18/files/HPCA2012_Facebook_Keynote.pdf)
- Facebook, "News Feed FYI: A Window Into News Feed," August 2013. [Meta for Business copy](https://business.meta.com/news/News-Feed-FYI-A-Window-Into-News-Feed/). Date and the name "story bumping": [TechCrunch, 2013-08-06](https://techcrunch.com/2013/08/06/facebook-story-bumping/)
- Nathan Bronson et al., "TAO: Facebook's Distributed Data Store for the Social Graph," USENIX ATC 2013. [Paper](https://www.usenix.org/conference/atc13/technical-sessions/presentation/bronson)
- Michael Curtiss et al., "Unicorn: A System for Searching the Social Graph," VLDB 2013. [PDF](https://www.vldb.org/pvldb/vol6/p1150-curtiss.pdf)
- Yufei Zhu, "Serving Facebook Multifeed: Efficiency, performance gains through redesign," Engineering at Meta, 2015-03-10. [Post](https://engineering.fb.com/2015/03/10/production-engineering/serving-facebook-multifeed-efficiency-performance-gains-through-redesign/)
- Akos Lada, Meihong Wang, Tak Yan, "How machine learning powers Facebook's News Feed ranking algorithm," Engineering at Meta, 2021-01-26. [Post](https://engineering.fb.com/2021/01/26/ml-applications/news-feed-ranking/)
- Meta, "Introducing Home and Feeds on Facebook," 2022-07-21. [Post](https://about.fb.com/news/2022/07/home-and-feeds-on-facebook/)
- Meta AI, "The AI behind unconnected content recommendations on Facebook and Instagram," 2023-06-29. [Post](https://ai.meta.com/blog/ai-unconnected-content-recommendations-facebook-instagram/)
- "Inside Facebook's video delivery system," Engineering at Meta, 2024-12-10. [Post](https://engineering.fb.com/2024/12/10/video-engineering/inside-facebooks-video-delivery-system/)
- Jiarui Wang et al., "Your Algorithm: Giving People More Ways to Personalize Facebook Recommendations," Engineering at Meta, 2026-11-10. [Post](https://engineering.fb.com/2026/11/10/ml-applications/your-algorithm-giving-people-more-ways-to-personalize-facebook-recommendations/)
