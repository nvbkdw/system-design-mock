import { Suspense, use, useEffect } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { caseStudies, loadCaseStudy } from "virtual:case-studies";
import { CASE_STUDIES_ROUTE, caseStudyPath, caseStudyRoute } from "../content/routes";
import { CASE_STUDIES_DESCRIPTION, CASE_STUDIES_NAME, CASE_STUDIES_TITLE, caseStudyPageTitle } from "../content/site";
import type { CaseStudyEntry, RenderedArticle } from "../content/types";
import { formatDate } from "../lib/time";
import { Prose } from "../reader/Prose";
import { useScrollToSection } from "../reader/useScrollToSection";
import { SiteHeader } from "../ui/SiteHeader";
import "../reader/reader.css";
import "./caseStudies.css";

/** /case-study/ lists the case studies, newest first; /case-study/<slug>/ shows one. */
export function CaseStudyPage() {
  const { slug } = useParams();
  const entry = caseStudies.find((c) => c.slug === slug);
  if (slug && !entry) return <Navigate to={CASE_STUDIES_ROUTE} replace />;
  return (
    <>
      <SiteHeader />
      {entry ? (
        <Suspense fallback={<p className="wrap loading">Loading…</p>}>
          <CaseStudyView entry={entry} />
        </Suspense>
      ) : (
        <CaseStudyList />
      )}
    </>
  );
}

// `use` needs the same promise on every render, so each body is requested once per session.
const bodies = new Map<string, Promise<RenderedArticle>>();
function bodyOf(slug: string): Promise<RenderedArticle> {
  let body = bodies.get(slug);
  if (!body) bodies.set(slug, (body = loadCaseStudy(slug)));
  return body;
}

/** "Dec 5, 2026 · 12 min read" */
function PostMeta({ entry }: { entry: CaseStudyEntry }) {
  return (
    <p className="eyebrow">
      <time dateTime={entry.date}>{formatDate(entry.date)}</time> · {entry.readingMinutes} min read
    </p>
  );
}

function Tags({ tags }: { tags: string[] }) {
  if (!tags.length) return null;
  return (
    <ul className="post-tags" aria-label="Tags">
      {tags.map((tag) => (
        <li key={tag}>{tag}</li>
      ))}
    </ul>
  );
}

function CaseStudyList() {
  useEffect(() => {
    document.title = CASE_STUDIES_TITLE;
    window.scrollTo(0, 0);
  }, []);

  return (
    <main className="wrap blog">
      <header className="blog-head">
        <p className="eyebrow">Case studies</p>
        <h1 className="blog-title">{CASE_STUDIES_NAME}</h1>
        <p className="blog-lede">{CASE_STUDIES_DESCRIPTION}</p>
      </header>
      {caseStudies.length ? (
        <ol className="post-list">
          {caseStudies.map((c) => (
            <li key={c.slug} className="post-card">
              <PostMeta entry={c} />
              <h2 className="post-card-title">
                <Link to={caseStudyRoute(c.slug)}>{c.title}</Link>
              </h2>
              <p className="post-card-summary">{c.summary}</p>
              <Tags tags={c.tags} />
            </li>
          ))}
        </ol>
      ) : (
        <p className="blog-empty">No case studies yet. Check back soon.</p>
      )}
    </main>
  );
}

function CaseStudyView({ entry }: { entry: CaseStudyEntry }) {
  const { html, sections } = use(bodyOf(entry.slug));
  const index = caseStudies.indexOf(entry);
  const newer = caseStudies[index - 1];
  const older = caseStudies[index + 1];

  useEffect(() => {
    document.title = caseStudyPageTitle(entry.title);
  }, [entry]);

  useScrollToSection(entry);

  return (
    <div className="wrap reader">
      <aside className="reader-toc" aria-label="On this page">
        <Link className="post-back" to={CASE_STUDIES_ROUTE}>
          ← All case studies
        </Link>
        {sections.length > 0 && (
          <ul className="post-outline">
            {sections.map((s) => (
              // Hrefs resolve against <base> (the site root), so they carry the page path.
              <li key={s.id}>
                <a href={`${caseStudyPath(entry.slug)}#${s.id}`}>{s.title}</a>
              </li>
            ))}
          </ul>
        )}
      </aside>

      <main className="reader-main">
        <article>
          <header className="post-head">
            <PostMeta entry={entry} />
            <h1 className="post-title">{entry.title}</h1>
            <p className="post-lede">{entry.summary}</p>
            {entry.author && <p className="post-author">By {entry.author}</p>}
            <Tags tags={entry.tags} />
          </header>
          <Prose html={html} />
        </article>

        <nav className="pager" aria-label="More case studies">
          {older ? (
            <Link className="pager-link" to={caseStudyRoute(older.slug)}>
              <span className="pager-dir">Older</span>
              {older.title}
            </Link>
          ) : (
            <span />
          )}
          {newer ? (
            <Link className="pager-link pager-next" to={caseStudyRoute(newer.slug)}>
              <span className="pager-dir">Newer</span>
              {newer.title}
            </Link>
          ) : (
            <Link className="pager-link pager-next" to={CASE_STUDIES_ROUTE}>
              <span className="pager-dir">Done reading?</span>
              All case studies
            </Link>
          )}
        </nav>
      </main>
    </div>
  );
}
