import { useEffect } from "react";
import { useLocation } from "react-router-dom";

/** A newly opened `page` starts at the top, unless the URL's #hash points at a section on it. */
export function useScrollToSection(page: unknown) {
  const { hash } = useLocation();
  useEffect(() => {
    const target = hash && document.getElementById(decodeURIComponent(hash.slice(1)));
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [page, hash]);
}
