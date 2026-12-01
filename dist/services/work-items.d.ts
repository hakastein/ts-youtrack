import { type Page, type PageResult } from "../page.js";
import { type RequestOptions } from "../transport.js";
import { type IssueId } from "../validation.js";
import type { WriteOptions } from "./comments.js";
import type { ServiceContext } from "./context.js";
export interface ListWorkItemsOptions extends RequestOptions {
    readonly fields: string;
    readonly page?: Page;
}
export interface AttributeWrite {
    readonly name: string;
    readonly value?: string;
    readonly clear?: boolean;
}
export interface WorkItemInput {
    /**
     * Duration in whole minutes (non-negative integer). Zero is left for YouTrack to judge.
     */
    readonly durationMinutes: number;
    /**
     * Calendar day (`YYYY-MM-DD`) or its UTC midnight (`YYYY-MM-DDT00:00:00Z`).
     */
    readonly date?: string;
    readonly text?: string;
    readonly type?: string;
    readonly attributes?: readonly AttributeWrite[];
}
export interface WorkItemUpdate {
    readonly durationMinutes?: number;
    readonly date?: string;
    readonly text?: string;
    readonly type?: string;
    readonly clearText?: boolean;
    readonly clearType?: boolean;
    readonly attributes?: readonly AttributeWrite[];
}
export interface DeletedWorkItem {
    readonly id: string;
    readonly issue: {
        readonly idReadable: string;
    };
}
export declare class WorkItemsService {
    private readonly ctx;
    constructor(ctx: ServiceContext);
    list(issueId: IssueId, opts: ListWorkItemsOptions): Promise<PageResult<Record<string, unknown>>>;
    create(issueId: IssueId, input: WorkItemInput, opts: WriteOptions): Promise<Record<string, unknown>>;
    update(issueId: IssueId, workItemId: string, input: WorkItemUpdate, opts: WriteOptions): Promise<Record<string, unknown>>;
    delete(issueId: IssueId, workItemId: string, opts?: RequestOptions): Promise<DeletedWorkItem>;
    private resolveSettings;
    private parseTimeTracking;
}
//# sourceMappingURL=work-items.d.ts.map