import { YouTrackError } from "./errors.js";
/**
 * Default page size when `Page.limit` is omitted or 0.
 */
export const DEFAULT_LIMIT = 50;
export const MAX_INT32 = 2147483647;
export const TOP_ALL = -1;
export const ALL_RECORDS_WINDOW = { top: TOP_ALL };
export function parsePage(page, maxLimit = MAX_INT32) {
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
export function pageWindow(page, extraTop = 0) {
    const w = {
        top: page.limit + extraTop,
        ...(page.skip > 0 ? { skip: page.skip } : {}),
    };
    return w;
}
export function mayHaveSkippedPastEnd(page, returned) {
    return returned === 0 && page.skip > 0;
}
//# sourceMappingURL=page.js.map