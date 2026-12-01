import { type Warning } from "../errors.js";
import { FieldType, type FieldValue } from "../field-type.js";
import { type Page, type PageResult } from "../page.js";
import { type RequestOptions } from "../transport.js";
import { type IssueId } from "../validation.js";
import { type CommentsSelection, type WriteOptions } from "./comments.js";
import type { ServiceContext } from "./context.js";
import { type FieldsService } from "./fields.js";
import { type LinkDirection } from "./links.js";
import { type TagRef } from "./tags.js";
export interface ProjectRef {
    readonly id: string;
    readonly shortName: string;
    readonly name: string;
}
export interface IssueField {
    readonly name: string;
    readonly localizedName: string;
    readonly type: FieldType;
    readonly values: FieldValue[];
}
export interface LinkTypeInfo {
    readonly name: string;
    readonly sourceToTarget: string;
    readonly targetToSource: string;
}
export interface IssueRef {
    readonly id: string;
    readonly idReadable: string;
}
export interface IssueLink {
    readonly direction: LinkDirection;
    readonly type: LinkTypeInfo;
    readonly issues: IssueRef[];
}
/**
 * Strongly typed Issue returned by `issues.get()` and `issues.writeFields()`.
 */
export interface Issue {
    readonly id: string;
    readonly idReadable: string;
    readonly summary: string;
    readonly description: string;
    readonly project: ProjectRef;
    readonly fields: IssueField[];
    readonly links: IssueLink[];
}
export interface FieldWrite {
    readonly name: string;
    readonly values?: readonly string[];
    readonly clear?: boolean;
}
export interface ShowIssueOptions extends RequestOptions {
    readonly fields: string;
    readonly comments?: CommentsSelection;
}
export interface ListIssuesOptions extends RequestOptions {
    readonly fields: string;
    readonly page?: Page;
    /**
     * Called before searching when YouTrack interprets parts of `query` as free text
     * rather than structured search conditions.
     */
    readonly onWarning?: (warning: Warning) => void;
}
export interface IssueInput {
    readonly summary: string;
    readonly description?: string;
    readonly fields?: readonly FieldWrite[];
    readonly tags?: readonly TagRef[];
    readonly star?: boolean;
}
export interface IssueUpdate {
    readonly summary?: string;
    readonly description?: string;
    readonly clearDescription?: boolean;
    readonly fields?: readonly FieldWrite[];
    readonly star?: boolean;
}
/**
 * Looks up a custom field on a typed `Issue` by `name`, then by `localizedName` (case-insensitive).
 */
export declare function findIssueField(issue: Issue, name: string): IssueField | undefined;
/**
 * Returns the textual value keys of an `IssueField`.
 */
export declare function fieldTexts(field: IssueField): string[];
export declare class IssuesService {
    private readonly ctx;
    private readonly fieldsService;
    constructor(ctx: ServiceContext, fieldsService: FieldsService);
    show(id: IssueId, opts: ShowIssueOptions): Promise<Record<string, unknown>>;
    list(query: string, opts: ListIssuesOptions): Promise<PageResult<Record<string, unknown>>>;
    /**
     * Reads an issue as a strongly typed `Issue` with custom fields ordered by project ordinal
     * and links.
     */
    get(id: IssueId, opts?: RequestOptions): Promise<Issue>;
    create(project: string, input: IssueInput, opts: WriteOptions): Promise<Record<string, unknown>>;
    update(id: IssueId, input: IssueUpdate, opts: WriteOptions): Promise<Record<string, unknown>>;
    /**
     * Updates one or more custom fields on an issue using project metadata resolution and
     * post-write verification, returning the updated typed `Issue`.
     */
    writeFields(id: IssueId, writes: readonly FieldWrite[], opts?: RequestOptions): Promise<Issue>;
    delete(id: IssueId, opts?: RequestOptions): Promise<{
        idReadable: string;
    }>;
    private parseUpdateInput;
    private executeUpdate;
    private unstarCreated;
    private prepareIssueRequest;
    private readProjectWriteMetadata;
    private readIssueToWrite;
    private countIssuesWithRetry;
    private countIssuesOnce;
    private checkFreeText;
}
//# sourceMappingURL=issues.d.ts.map