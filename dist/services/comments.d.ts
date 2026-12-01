import { type RequestedField } from "../fields-expr.js";
import { type Page, type PageResult } from "../page.js";
import { type DecodedResponse, type RequestOptions } from "../transport.js";
import { type OwnerInput, type OwnerKind } from "../validation.js";
import type { ServiceContext } from "./context.js";
export interface WriteOptions extends RequestOptions {
    readonly fields: string;
}
export interface ListCommentsOptions extends RequestOptions {
    readonly fields: string;
    readonly page?: Page;
}
/**
 * Selects how many of the latest non-deleted comments to include when reading an issue or article.
 */
export type CommentsSelection = {
    readonly all: true;
} | {
    readonly last: number;
    readonly all?: false;
};
export declare function lastComments(n: number): CommentsSelection;
export declare function allComments(): CommentsSelection;
export declare function checkCommentsSelection(comments?: CommentsSelection): void;
export declare function isCommentsAsked(comments?: CommentsSelection): boolean;
export declare function mergeCommentsField(kind: OwnerKind, asked: readonly RequestedField[], comments?: CommentsSelection): RequestedField[];
export declare function extractSelectedComments(kind: OwnerKind, decoded: DecodedResponse, holder: Record<string, unknown>, comments?: CommentsSelection): Record<string, unknown>[] | undefined;
export declare class CommentsService {
    private readonly ctx;
    constructor(ctx: ServiceContext);
    /**
     * Lists comments on an issue or article, oldest first.
     */
    list(owner: OwnerInput, opts: ListCommentsOptions): Promise<PageResult<Record<string, unknown>>>;
    /**
     * Creates a comment on an issue or article and verifies the returned text.
     */
    create(owner: OwnerInput, text: string, opts: WriteOptions): Promise<Record<string, unknown>>;
    /**
     * Updates a comment on an issue or article.
     * For issue comments, checks first that the comment has not been soft-deleted.
     */
    update(owner: OwnerInput, commentId: string, text: string, opts: WriteOptions): Promise<Record<string, unknown>>;
    /**
     * Deletes a comment on an issue or article.
     */
    delete(owner: OwnerInput, commentId: string, opts?: RequestOptions): Promise<{
        id: string;
    }>;
}
//# sourceMappingURL=comments.d.ts.map