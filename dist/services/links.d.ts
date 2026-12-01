import { type RequestedField } from "../fields-expr.js";
import { type DecodedResponse, type RequestOptions } from "../transport.js";
import { type IssueId } from "../validation.js";
import type { WriteOptions } from "./comments.js";
import type { ServiceContext } from "./context.js";
export type LinkDirection = "OUTWARD" | "INWARD" | "BOTH";
export interface ListLinksOptions extends RequestOptions {
    readonly fields: string;
}
export interface LinksListResult {
    readonly total: number;
    readonly returned: number;
    readonly truncated: boolean;
    readonly links: Record<string, Record<string, unknown>[]>;
}
export interface LinkRemovedResult {
    readonly idReadable: string;
    readonly removed: Record<string, Array<{
        readonly idReadable: string;
    }>>;
}
export declare function extractLinkEnd(decoded: DecodedResponse, link: Record<string, unknown>): {
    direction: string;
    linkType: Record<string, unknown>;
};
export declare function extractLinkTargets(decoded: DecodedResponse, link: Record<string, unknown>): Record<string, unknown>[];
export declare function extractIssueLinkObjects(decoded: DecodedResponse, value: unknown): Record<string, unknown>[];
export declare function phraseFields(): RequestedField[];
export declare function linkRequestFields(targetFields: readonly RequestedField[]): RequestedField[];
export declare function projectLinksBlock(decoded: DecodedResponse, targetFields: readonly RequestedField[], rawValue: unknown): {
    links: Record<string, Record<string, unknown>[]>;
    received: number;
    printed: number;
};
export declare class LinksService {
    private readonly ctx;
    constructor(ctx: ServiceContext);
    /**
     * Lists linked issues grouped by link phrase.
     */
    list(id: IssueId, opts: ListLinksOptions): Promise<LinksListResult>;
    /**
     * Adds a link from `id` to `target` using a link phrase (case-insensitive, supports localized phrases).
     */
    add(id: IssueId, phrase: string, target: IssueId, opts: WriteOptions): Promise<LinksListResult>;
    /**
     * Removes a link from `id` to `target` named by `phrase`.
     */
    remove(id: IssueId, phrase: string, target: IssueId, opts?: RequestOptions): Promise<LinkRemovedResult>;
    private parseWriteArgs;
    private prepareWrite;
    private readLinkedIssue;
}
//# sourceMappingURL=links.d.ts.map