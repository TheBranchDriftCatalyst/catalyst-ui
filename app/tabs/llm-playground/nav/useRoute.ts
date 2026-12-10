import { useEffect, useState } from "react";
import { PAGES } from "../pages/index.js";
import type { PageId } from "../pages/types.js";

export type { PageId } from "../pages/types.js";

const canonicalPath = `${import.meta.env.BASE_URL}catalyst/llmplayground`;
const legacyPath = `${import.meta.env.BASE_URL}projects/llmplayground`;
const defaultPage = PAGES[0];

function readPage(): PageId {
  const pathname = window.location.pathname.replace(/\/+$/, "");
  const parentPath = pathname.startsWith(`${legacyPath}/`) ? legacyPath : canonicalPath;
  const childPath = pathname.slice(parentPath.length);
  return PAGES.find(page => page.path === childPath)?.id ?? defaultPage.id;
}

export function useRoute(): [PageId, (page: PageId) => void] {
  const [page, setPage] = useState(readPage);

  useEffect(() => {
    const onPopState = () => setPage(readPage());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = (id: PageId) => {
    const nextPage = PAGES.find(page => page.id === id) ?? defaultPage;
    const pathname = canonicalPath + (nextPage === defaultPage ? "" : nextPage.path);
    const { search, hash } = window.location;
    if (window.location.pathname !== pathname) {
      window.history.pushState({}, "", pathname + search + hash);
    }
    setPage(nextPage.id);
  };

  return [page, navigate];
}
