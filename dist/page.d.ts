/**
 * Default page size when `Page.limit` is omitted or 0.
 */
export declare const DEFAULT_LIMIT = 50;
export declare const MAX_INT32 = 2147483647;
export declare const TOP_ALL = -1;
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
export declare const ALL_RECORDS_WINDOW: QueryWindow;
export declare function parsePage(page?: Page, maxLimit?: number): NormalizedPage;
export declare function pageWindow(page: NormalizedPage, extraTop?: number): QueryWindow;
export declare function mayHaveSkippedPastEnd(page: NormalizedPage, returned: number): boolean;
//# sourceMappingURL=page.d.ts.map