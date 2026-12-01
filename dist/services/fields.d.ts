import type { CatalogueField, ProjectField } from "../cache.js";
import { type RequestedField } from "../fields-expr.js";
import { type PageResult } from "../page.js";
import { type RequestOptions } from "../transport.js";
import type { ServiceContext } from "./context.js";
export interface ProjectMetadata {
    readonly fields: ProjectField[];
    readonly fromCache: boolean;
}
export interface BundleValue {
    readonly id: string;
    readonly name: string;
    readonly archived: boolean;
}
export interface FieldBundle {
    readonly field: ProjectField;
    readonly values: BundleValue[];
}
export interface ShowFieldOptions extends RequestOptions {
    readonly fields: string;
}
export interface ListFieldsOptions extends RequestOptions {
    readonly fields: string;
}
export interface CatalogOptions extends RequestOptions {
    /**
     * When true, bypasses the metadata cache and reads the instance field catalogue from the server.
     */
    readonly fresh?: boolean;
}
export declare function metadataCacheTarget(code: string): string;
export declare function catalogueCacheTarget(): string;
export declare function readProjectFieldItem(item: unknown): {
    field?: ProjectField;
    reason?: string;
};
export declare class FieldsService {
    private readonly ctx;
    constructor(ctx: ServiceContext);
    /**
     * Returns project custom field metadata from cache if available, otherwise fetches from YouTrack
     * and stores it in the cache.
     */
    metadata(project: string, opts?: RequestOptions): Promise<ProjectMetadata>;
    /**
     * Always reads project custom field metadata from YouTrack and stores it in the cache.
     */
    readMetadata(project: string, opts?: RequestOptions): Promise<ProjectMetadata>;
    /**
     * Lists every custom field of the project in project ordinal order.
     * Rejects an empty list as `denied` (missing `jetbrains.jetpass.project-read`).
     */
    list(project: string, opts: ListFieldsOptions): Promise<PageResult<Record<string, unknown>>>;
    /**
     * Reads a single project custom field by name or localized name (case-insensitive).
     */
    show(project: string, name: string, opts: ShowFieldOptions): Promise<Record<string, unknown>>;
    /**
     * Reads the bundle of allowed values for a project custom field (`enum`, `state`, `version`,
     * `build`, or `ownedField`). Rejects fields without a bundle as `bad_usage`.
     */
    bundle(project: string, fieldName: string, opts?: RequestOptions): Promise<FieldBundle>;
    /**
     * Returns the instance-wide custom field catalogue (`name` and `localizedName`).
     */
    catalog(opts?: CatalogOptions): Promise<CatalogueField[]>;
    /**
     * Internal: resolves custom field names under top-level `customFields(...)` against the
     * instance catalogue (cached with miss-retry).
     * @internal
     */
    resolveIssueCustomFieldNames(requested: RequestedField[], signal?: AbortSignal): Promise<void>;
    private fetchCatalogue;
    private loadMetadata;
    private fetchMetadata;
    private readField;
    private readFieldFrom;
}
//# sourceMappingURL=fields.d.ts.map