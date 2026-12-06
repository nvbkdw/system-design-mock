---
# Copy to case-studies/<slug>.md, where <slug> is the title in kebab-case:
# "Design a URL shortener" → design-a-url-shortener.md. The page is served at
# /case-study/<slug>/, so changing the title moves it to a new URL.
# Files starting with "_" are skipped; use that for drafts.
title: Design a URL shortener
# Shown under the title, on the list page and in search results.
summary: How a link shortener turns 100M new links a day into sub-50ms redirects worldwide, and what it trades away to get there.
# Publication date. The list shows the newest first.
date: 2026-12-05
# Optional: up to 4 lowercase tags, and your name or GitHub handle.
tags: [storage, caching]
author: your-github-handle
---

Open with a paragraph or two of context: what the system does, who uses it and why it is hard. The body is Markdown that starts at `##`, because the title is the page's only `#` heading. Raw HTML is not allowed.

## Requirements

- **Functional:** create a short link, redirect to the original URL, count clicks.
- **Non-functional:** redirects under 50ms at p99, links never lost.

## Architecture

Fenced `mermaid` blocks render as diagrams:

```mermaid
flowchart LR
  client[Client] --> api[API service]
  api --> cache[(Cache)]
  api --> db[(Link store)]
```

A paragraph that is only a YouTube link, such as `[Talk title](https://www.youtube.com/watch?v=<id>)`, becomes an embedded video titled by the link text. Raw `<iframe>` tags are rejected.

## Trade-offs

What the design chose, what it gave up and which alternatives it rejected.

## What changed at scale

What broke first as the system grew, and how the design evolved.
