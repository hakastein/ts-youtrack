import { YouTrackError } from "./errors.js";

/**
 * Default page size when `Page.limit` is omitted or 0.
 */
export const DEFAULT_LIMIT = 50;

export const MAX_INT32 = 2147483647;
export const TOP_ALL = -1;

/**
 * A window over a list: `skip` records passed over, then at most `limit` records.
 */
export interface Page {
  readonly skip?: number;
  readonly limit?: number;
}

export interface NormalizedPage {
  readonly skip: number;
  readonly limit: number;
}

/**
 * Standardized paginated result returned by list operations.
 */
export interface PageResult<T> {
  readonly items: T[];
  readonly total: number | null;
  readonly returned: number;
  readonly truncated: boolean | null;
}

export interface QueryWindow {
  readonly top: number;
  readonly skip?: number;
}

export const ALL_RECORDS_WINDOW: QueryWindow = { top: TOP_ALL };

export function parsePage(page?: Page, maxLimit = MAX_INT32): NormalizedPage {
  const rawLimit = page?.limit ?? 0;
  const limit = rawLimit === 0 ? DEFAULT_LIMIT : rawLimit;
  const skip = page?.skip ?? 0;

  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
    throw new YouTrackError("bad_usage", `limit ${limit} is not between 1 and ${maxLimit}`);
  }
  if (!Number.isInteger(skip) || skip < 0 || skip > MAX_INT32) {
    throw new YouTrackError("bad_usage", `skip ${skip} is not between 0 and ${MAX_INT32}`);
  }
  return { skip, limit };
}

export function pageWindow(page: NormalizedPage, extraTop = 0): QueryWindow {
  const w: QueryWindow = {
    top: page.limit + extraTop,
    ...(page.skip > 0 ? { skip: page.skip } : {}),
  };
  return w;
}

export function mayHaveSkippedPastEnd(page: NormalizedPage, returned: number): boolean {
  return returned === 0 && page.skip > 0;
}
