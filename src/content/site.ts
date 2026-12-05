// Site-wide names and descriptions, shared by the app and the generated page metadata.
import { TOTAL_MINUTES } from "./phases";

export const SITE_NAME = "System Design Interview Mock";

export const HOME_TITLE = `${SITE_NAME} · Practice timed system design interviews`;

export const SITE_DESCRIPTION =
  `Free system design interview practice. Work through a ${TOTAL_MINUTES}-minute mock interview in six timed phases, ` +
  "from requirements and estimation to deep dives and failure modes, then export your answer as Markdown for AI feedback.";

/** Browser tab and search result title for a question page. */
export const questionPageTitle = (questionTitle: string) => `${questionTitle} · ${SITE_NAME}`;

export const TUTORIALS_NAME = "System Design Interview Tutorial";

export const TUTORIALS_TITLE = `${TUTORIALS_NAME} · ${SITE_NAME}`;

export const TUTORIALS_DESCRIPTION =
  "A free tutorial on system design interviews: how the interview runs, the six phases of a strong answer, " +
  "how to prepare, and the distributed application patterns to reach for in deep dives.";

/** Browser tab and search result title for a tutorial chapter. */
export const chapterPageTitle = (chapterTitle: string) => `${chapterTitle} · ${TUTORIALS_NAME}`;

export const CASE_STUDIES_NAME = "System Design Case Studies";

export const CASE_STUDIES_TITLE = `${CASE_STUDIES_NAME} · ${SITE_NAME}`;

export const CASE_STUDIES_DESCRIPTION =
  "System design case studies, one system per post: the problem, the requirements, the architecture " +
  "and the trade-offs behind it, with diagrams.";

/** Browser tab and search result title for a case study. */
export const caseStudyPageTitle = (title: string) => `${title} · ${CASE_STUDIES_NAME}`;
