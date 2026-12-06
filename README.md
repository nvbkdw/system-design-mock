# System Design Interview Mock

A practice app for system design interviews. Pick a question from the bank, work through the six phases of a 60-minute interview, write your answer for each phase in a rich-text editor, and export everything as a Markdown file.

It's a static, client-side React app. It runs entirely in the browser, deploys to GitHub Pages, and saves answers in `localStorage`. Nothing is sent to a server.

## Features

- **Question bank** home page, with filters for topic, difficulty and progress, plus search.
- **Practice page** for each question: the problem stays in a sticky left sidebar on wide screens, and your answers are split into six phases with time budgets that add up to 50 minutes of design time:

  | # | Phase | Budget |
  |---|---|---|
  | 1 | Requirements & scope | 7 min |
  | 2 | Estimation | 3 min |
  | 3 | API & data model | 5 min |
  | 4 | High-level architecture | 10 min |
  | 5 | Deep dives | 20 min |
  | 6 | Failures, ops & evolution | 5 min |

  Each phase has a checklist, an "Insert outline" starter and a rich-text editor (TipTap). The editor accepts Markdown shortcuts: `- `, `1. `, `### `, `> `, ```` ``` ````, `**bold**` and `` `code` ``.
- **Diagram panel:** one box-and-arrow diagram and any number of sequence diagrams per question, shared by all phases.
  - On very wide screens (1500px+) it docks as a third column next to your answers so you can draw while you write; otherwise it opens above the phases. There's also a full-screen mode.
  - Shapes: service, database, queue, cache, client and external system, plus free text boxes for annotations and callouts. Arrows can have labels and be marked request or async.
  - Boxes and arrows can carry a note under their label (e.g. "sharded by user_id", "p99 < 50ms"). Notes export as a second line of the Mermaid label.
  - The Sequence tab holds named sequence diagrams (e.g. "Write path", "Read path") written in Mermaid, with a live preview and inline syntax errors. Any Mermaid diagram type works there; sequence diagrams are the usual choice.
  - The Mermaid tab shows every diagram as Mermaid: the canvas as a `flowchart`, then each sequence. The export includes them as fenced `mermaid` blocks under "Diagrams".
  - The canvas is built on React Flow and the preview on Mermaid; each loads only when first needed.
- **Timed mode:** a countdown for each phase and a total clock. You get a warning at one minute left and a prompt to move on when time is up (or take 2 more minutes). Optional beeps, a progress timeline and a budget-vs-actual table are included.
- **Interviewer answers** and **probe areas** for each question, hidden until you open them.
- **Self-review checklist** based on what interviewers score.
- **Markdown export** that opens with a feedback prompt for an AI assistant, then the problem, timing, the diagrams (as Mermaid) and one section per phase. You can preview, copy or download it.
- **Your own question:** paste any prompt and practice it the same way.
- **Tutorial** at `/tutorials/`: a short book on the interview and the patterns to reach for in deep dives.
- **Case studies** at `/case-study/`: a blog-style list, newest first, of worked designs, each on its own page (`/case-study/<title-in-kebab-case>/`) with an outline, Mermaid diagrams and links to older and newer posts.

## Getting started

Requires Node 20.19+; Node 24 is recommended and is what CI uses (see `.nvmrc`).

```sh
npm install
npm run dev        # http://localhost:5173
```

| Script | What it does |
|---|---|
| `npm run dev` | Dev server with hot reload, including the question files |
| `npm run build` | Type-check and build the static site into `dist/` |
| `npm run preview` | Serve `dist/` locally |
| `npm run check` | Validate questions, type-check, lint and run tests (what CI runs) |
| `npm run check:questions` | Validate `questions/*.md` only |
| `npm test` | Unit tests (Vitest) |

## Deploy to GitHub Pages

`.github/workflows/pages.yml` runs `npm run check` and a build on every PR and every push to `main`. On `main` it also deploys `dist/` to Pages.

One-time setup:
1. Push the repo to GitHub.
2. Go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. Push to `main`. The site is published at `https://<user>.github.io/<repo>/`.

This repo's site is served at **https://system-design-interview.xyz/**, a custom domain set in **Settings → Pages → Custom domain** with **Enforce HTTPS** on:
- DNS has apex `A` records for `185.199.108.153`–`185.199.111.153` and `AAAA` records for `2606:50c0:8000::153`–`2606:50c0:8003::153`. A `www` `CNAME` to `<user>.github.io` is optional; GitHub redirects it to the apex.
- No `CNAME` file is needed: Pages deployed by a workflow ignore it and keep the domain in the repo settings.
- The old `github.io` URL redirects to the custom domain, and `configure-pages` returns the custom domain as `SITE_URL`, so canonical URLs and the sitemap follow it after the next deploy.

No base-path configuration is needed:
- Every route is a real file. The build writes `index.html` for home and `q/<id>/index.html` for each question, so GitHub Pages serves refreshes and shared links directly.
- Assets use relative URLs (`base: "./"`), and each page's `<base>` tag points at the site root, so they resolve at any page depth.
- On `main`, CI reads the site URL from `actions/configure-pages` and passes it to the build as `SITE_URL`.
- `public/.nojekyll` turns off Jekyll processing.

## SEO

Each page is generated with its own metadata, so search engines can index every question:

| Page | Metadata | Structured data (JSON-LD) |
|---|---|---|
| Home `/` | Title, description, canonical, Open Graph, Twitter card | `WebSite`, `WebApplication`, `HowTo` (the practice guide), `ItemList` of questions |
| Question `/q/<id>/` | Title, description from the statement's first paragraph, canonical, Open Graph (`article`) | `LearningResource` with the statement, difficulty, tags and the six timed phases, plus `BreadcrumbList` |
| Tutorial `/tutorials/`, chapter `/tutorials/<id>/` | Title, summary, canonical, Open Graph | `Course` with its chapters; each chapter a `LearningResource` with `BreadcrumbList` |
| Case studies `/case-study/` | Title, description, canonical, Open Graph; `noindex` while empty | `Blog` with a `BlogPosting` per case study, plus `BreadcrumbList` |
| Case study `/case-study/<slug>/` | Title, summary, canonical, Open Graph (`article`) | `BlogPosting` with date, author, tags and reading time, plus `BreadcrumbList` |
| Your own question, 404 | `noindex` | none |

- **Crawler-visible content:** each page's HTML also contains the question statement (or the question list on home) for crawlers that don't run JavaScript. React replaces it when the app loads.
- **Sitemap:** `sitemap.xml` lists every generated page except the `noindex` ones.
- **robots.txt:** written to the site root and points at the sitemap. Crawlers only read `robots.txt` at the domain root, so it takes effect on a custom domain like this one. A project site at `https://<user>.github.io/<repo>/` has no root of its own; there, submit `sitemap.xml` in [Google Search Console](https://search.google.com/search-console) instead.

Build locally with the deployed URL to preview the absolute URLs:

```sh
SITE_URL=https://<user>.github.io/<repo>/ npm run build
```

## Adding questions

See [CONTRIBUTING.md](CONTRIBUTING.md). In short: copy `questions/_template.md` to `questions/<id>.md`, fill in the front matter and three sections, then run `npm run check:questions`.

## Adding tutorial chapters

The tutorial at `/tutorials/` is a short book built from `tutorials/<NN>-<id>.md`. `NN` is the chapter number and `<id>` the URL slug, so chapters can be reordered without breaking links. Each file has `title` and `summary` front matter and a Markdown body that starts at `##`; raw HTML is rejected. Numbers must run 1, 2, 3… without gaps. Fenced ` ```mermaid ` blocks render as diagrams in the page, and a paragraph that is only a YouTube link becomes an embedded video. Link within a chapter with `#anchor` and to other chapters with `tutorials/<id>/#anchor`. `npm test` validates the book: format, Mermaid syntax and internal links.

## Adding case studies

Each case study is one Markdown file in `case-studies/`. Copy `case-studies/_template.md`, which documents the format:

- **File name and URL come from the title.** The slug is the title in kebab-case (`Design a URL shortener` → `design-a-url-shortener`), the file must be `case-studies/<slug>.md`, and the page is `/case-study/<slug>/`. Changing a title therefore means renaming the file, and the page moves to a new URL.
- **Front matter:** `title` (up to 100 chars), `summary` (up to 240; shown under the title, on the list and in search results) and `date` (`YYYY-MM-DD`; the list is newest first) are required. `tags` (up to 4, lowercase) and `author` are optional.
- **Body:** Markdown that starts at `##`, with no raw HTML, like tutorial chapters. Fenced ` ```mermaid ` blocks render as diagrams. A paragraph that is only a YouTube link, `[Talk title](https://www.youtube.com/watch?v=<id>)`, becomes an embedded player titled by the link text; a YouTube link inside a sentence stays a link. Link to other pages by their site path: `tutorials/<id>/#anchor`, `case-study/<slug>/`, `q/<id>/`.
- Files starting with `_` are skipped, so a draft can live as `_<slug>.md` until it's ready.

`npm test` validates every case study and the template: format, Mermaid syntax and links. `npm run dev` reloads on save and shows any problem in the browser.

## Architecture

```
questions/*.md                 Question bank source, one file per question
plugins/questionBank.ts        Vite plugin: questions/*.md → `virtual:question-bank`, plus `virtual:question-statements`
                               (statement HTML, practice page only); fails the build on errors
tutorials/*.md                 Tutorial chapters, one file per chapter
plugins/tutorialBook.ts        Vite plugin: tutorials/*.md → `virtual:tutorial-book` (rendered HTML, tutorial page only)
case-studies/*.md              Case studies, one file per case study, named after its title
plugins/caseStudies.ts         Vite plugin: case-studies/*.md → `virtual:case-studies` (entries for the list) and
                               `virtual:case-study/<slug>` (one body each, loaded as its own chunk)
plugins/renderArticle.ts       Markdown → HTML for chapters and case studies: heading ids, outline, in-page links,
                               YouTube embeds
plugins/contentFiles.ts        Reading a content folder; rebuild and reload when it changes
plugins/seoPages.ts            Vite plugin: per-route pages with metadata, sitemap.xml, robots.txt, 404.html
scripts/check-questions.ts     CLI validation for contributors and CI
src/
  main.tsx                     Router basename from <base>; redirects old #/q/<id> links
  app/App.tsx                  Path router (/q/<id>/, /tutorials/<id>/, /case-study/<slug>/); all but home lazy-loaded
  content/
    types.ts                   Question, Phase, RubricItem
    questionFormat.ts          Parser + validator for the question format (pure, tested)
    documentFormat.ts          Front matter + Markdown body rules shared by chapters and case studies (pure, tested)
    tutorialFormat.ts          Parser + validator for tutorial chapters (pure, tested)
    caseStudyFormat.ts         Parser + validator for case studies: title slug, date, reading time (pure, tested)
    questions.ts               Bank + the built-in "your own question" entry
    phases.ts                  Phase definitions, budgets, outlines, rubric
    site.ts, guide.ts          Site name and descriptions; "How to practice" steps
    seo.ts                     Page metadata, JSON-LD, sitemap, robots.txt (pure, tested)
    routes.ts                  URL paths for questions, tutorial chapters and case studies
  timer/
    PhaseTimer.ts              Framework-free timer state machine (tested)
    useTimerState.ts           Subscribes a component to timer ticks
  lib/
    storage.ts                 localStorage records and prefs (fails soft)
    markdown.ts                HTML → Markdown export via Turndown (tested)
    renderMermaid.ts           Lazy-loads Mermaid and renders source to SVG (sequence preview, tutorials)
    time.ts, sound.ts, download.ts, repo.ts, usePrefs.ts
  editor/RichEditor.tsx        TipTap editor with toolbar and outline insert
  diagram/
    types.ts                   Diagram model (boxes, arrows) saved with each question
    sequence.ts                Sequence diagram model (named Mermaid source)
    mermaid.ts                 Diagram → Mermaid flowchart, export blocks, label escaping (pure, tested)
    DiagramPanel.tsx           Panel shell, Mermaid view; lazy-loads the canvas
    SequenceView.tsx           Sequence tab: Mermaid source editor and live preview
    DiagramCanvas.tsx          React Flow canvas: palette, connections, inspector
    BoxNode.tsx, flow.ts       Custom box shapes; model ↔ React Flow conversion
  home/                        Home page and question cards
  reader/                      Shared by tutorials and case studies: Prose (article HTML + Mermaid diagrams),
                               scroll-to-section, reading layout and prose styles
  tutorials/TutorialPage.tsx   Tutorial table of contents and chapter reader
  caseStudies/CaseStudyPage.tsx  Case study list and case study page
  practice/
    PracticeSession.tsx        Owns the timer, record store, prompts and export
    RecordStore.ts             Answer state outside React; slice subscriptions
    TopBar, ProblemHeader, PhaseSection, SelfReview, ExportDialog
  ui/                          Small shared components (SiteHeader, Switch, Toast, ArmedButton, PhaseStrip)
```

### Design decisions

- **Static, client-only.** There's no backend to run or pay for. State lives in `localStorage`, keyed by question id, and the export keeps a permanent copy.
- **Questions in Markdown, compiled at build time.** Contributors edit readable files and get precise validation errors. A Vite plugin bundles the files as JSON, so the browser never fetches or parses Markdown. The same parser runs in the plugin, the CLI and the tests.
- **Framework-free core logic.** The timer, the question parser and the export are plain TypeScript with unit tests. React components stay thin.
- **Timer derived from timestamps.** Elapsed time comes from `Date.now()` differences rather than counting ticks, so throttled background tabs stay accurate. Components subscribe through `useSyncExternalStore`, so only the clock-dependent parts re-render each tick.
- **Answers outside React state.** Editors are uncontrolled. `RecordStore` holds answers and notifies only the components whose slice changed, so typing doesn't re-render the page.
- **Path URLs backed by generated pages.** GitHub Pages has no rewrite rules, so every route is written as a real file at build time (`plugins/seoPages.ts`). That gives each question an indexable URL with its own metadata, without a server or a `404.html` redirect trick. Links from the earlier hash URLs (`#/q/<id>`) redirect to the new paths.
- **Code splitting.** The editor (ProseMirror) ships only with the practice page, which keeps the home page at about 90 KB gzipped. React Flow is a separate chunk of about 60 KB that loads when the diagram panel opens. Mermaid (about 150 KB gzipped, plus the per-diagram-type chunk) loads only when a sequence preview or an article diagram first renders.
- **One chunk per case study.** Case studies are open-ended like blog posts, so their bodies don't share one bundle (the tutorial, a fixed book, does). The list page loads only titles and summaries, and opening a case study downloads just its own HTML.
- **Diagram model separate from React Flow.** The saved diagram is plain data (`src/diagram/types.ts`). The Mermaid export, storage and tests never touch the canvas library, so it could be swapped later. Mermaid uses classic shape syntax (`[( )]`, `{{ }}`) and generated ids (`n1`, `n2`) so GitHub renders it. Box positions are saved in the browser, but they aren't in the Mermaid output because Mermaid lays out the graph itself.
