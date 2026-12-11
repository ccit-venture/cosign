/**
 * Paging helpers shared by the public lists (explore, profile, feed) and the
 * admin tables.
 *
 * Every list that renders cards must page: an unbounded list is what made the
 * D1 explore page build an `IN (?,…)` with more than 100 parameters (hard error
 * from D1, not a slow page).
 */

export type PageMeta = {
  /** 1-based, clamped to the real range so `?page=999` shows the last page. */
  page: number;
  pages: number;
  total: number;
  perPage: number;
  /** 1-based index of the first row on this page (0 when there are no rows). */
  from: number;
  to: number;
};

/** Read `?page=`; anything that is not a positive integer becomes 1. */
export function parsePage(raw: string | undefined | null): number {
  const value = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(value) && value > 0 ? value : 1;
}

/** Clamp `page` into `[1, pages]` and describe the slice for the pager. */
export function pageMeta(total: number, page: number, perPage: number): PageMeta {
  const pages = Math.max(1, Math.ceil(total / perPage));
  const current = Math.min(Math.max(1, page), pages);
  const from = total === 0 ? 0 : (current - 1) * perPage + 1;
  const to = Math.min(total, current * perPage);
  return { page: current, pages, total, perPage, from, to };
}
