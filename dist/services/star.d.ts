import type { ServiceContext } from "./context.js";
export interface HungTag {
    readonly id: string;
    readonly name: string;
    readonly owner: string;
}
export declare function readStarId(ctx: ServiceContext, fresh: boolean, signal?: AbortSignal): Promise<{
    id: string;
    fromCache: boolean;
}>;
/**
 * Refuses the current user's star tag among tags hung on an issue.
 * If matched via cache, re-reads from the server before refusing.
 */
export declare function rejectStarTags(ctx: ServiceContext, tags: readonly HungTag[], signal?: AbortSignal): Promise<void>;
//# sourceMappingURL=star.d.ts.map