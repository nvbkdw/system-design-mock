export type Difficulty = "easy" | "medium" | "hard";

/** A question from the bank, compiled from questions/<id>.md. */
export interface Question {
  id: string;
  title: string;
  tags: string[];
  difficulty: Difficulty;
  order?: number;
  author?: string;
  /** The full problem, as Markdown. Rendered for the practice page at build time. */
  statement: string;
  /** Plain-text first paragraph of the statement, for cards and search snippets. */
  summary: string;
  /** What the interviewer answers when asked clarifying questions. */
  clarify: string[];
  /** Areas the interviewer pushes on. */
  probes: string[];
}

export interface Phase {
  id: string;
  title: string;
  short: string;
  minutes: number;
  goal: string;
  prompts: string[];
  placeholder: string;
  /** Starter HTML inserted by "Insert outline". */
  outline: string;
}

export interface RubricItem {
  id: string;
  text: string;
}

export const CUSTOM_QUESTION_ID = "custom";

/** A ## heading in a rendered article, for its outline and deep links. */
export interface Section {
  id: string;
  title: string;
}

/** An article body (tutorial chapter, case study) rendered to HTML at build time. */
export interface RenderedArticle {
  html: string;
  /** The ## headings, in order. */
  sections: Section[];
}

/** A tutorial chapter, compiled from tutorials/<NN>-<id>.md. */
export interface Chapter {
  id: string;
  /** 1-based position in the book, from the file name prefix. */
  number: number;
  title: string;
  /** One or two sentences for the table of contents and meta description. */
  summary: string;
  /** The chapter body (Markdown after the front matter). */
  markdown: string;
}

export type RenderedChapter = Chapter & RenderedArticle;

/** A case study, compiled from case-studies/<slug>.md. */
export interface CaseStudy {
  /** URL slug: the title in kebab-case, which is also the file name. */
  slug: string;
  title: string;
  /** One or two sentences for the list page, the lede and the meta description. */
  summary: string;
  /** Publication date, YYYY-MM-DD. */
  date: string;
  tags: string[];
  author?: string;
  /** Estimated reading time in whole minutes. */
  readingMinutes: number;
  /** The body (Markdown after the front matter). */
  markdown: string;
}

/** A case study without its body: what the list page carries. */
export type CaseStudyEntry = Omit<CaseStudy, "markdown">;

export type RenderedCaseStudy = CaseStudy & RenderedArticle;
