import { type MetadataCache } from "./cache.js";
import { ActivitiesService } from "./services/activities.js";
import { ArticlesService } from "./services/articles.js";
import { AttachmentsService } from "./services/attachments.js";
import { CommentsService } from "./services/comments.js";
import { FieldsService } from "./services/fields.js";
import { IssuesService } from "./services/issues.js";
import { LinksService } from "./services/links.js";
import { ProjectsService } from "./services/projects.js";
import { TagsService } from "./services/tags.js";
import { UsersService } from "./services/users.js";
import { WorkItemsService } from "./services/work-items.js";
import { type FetchFn, type RawRequestOptions, type RawResponse } from "./transport.js";
export interface YouTrackClientOptions {
    /**
     * Base URL of the YouTrack instance (e.g. `https://youtrack.example.org` or `https://example.org/youtrack`).
     * Must be http(s) with host and optional path; no userinfo, query, or fragment.
     */
    readonly address: string;
    /**
     * Permanent YouTrack token (`perm:...`). Must be non-empty and free of control characters except TAB.
     */
    readonly token: string;
    /**
     * Custom `fetch` implementation (defaults to `globalThis.fetch`). Useful for testing or custom instrumentation.
     */
    readonly fetch?: FetchFn;
    /**
     * Per-request timeout in milliseconds (defaults to 60_000). Combined with per-call `signal`.
     */
    readonly timeoutMs?: number;
    /**
     * Custom metadata cache (e.g. `MemoryMetadataCache` or `FileMetadataCache`).
     * Takes precedence over `cacheDir`.
     */
    readonly cache?: MetadataCache;
    /**
     * Convenience option: directory for a `FileMetadataCache` scoped to `(address, token)`.
     */
    readonly cacheDir?: string;
}
/**
 * YouTrack REST API client holding all 11 entity services and a raw `request()` escape hatch.
 */
export declare class YouTrackClient {
    readonly address: URL;
    readonly issues: IssuesService;
    readonly articles: ArticlesService;
    readonly comments: CommentsService;
    readonly attachments: AttachmentsService;
    readonly links: LinksService;
    readonly tags: TagsService;
    readonly workItems: WorkItemsService;
    readonly activities: ActivitiesService;
    readonly projects: ProjectsService;
    readonly fields: FieldsService;
    readonly users: UsersService;
    private readonly transport;
    constructor(options: YouTrackClientOptions);
    /**
     * Escape hatch for arbitrary YouTrack REST API requests over the same authenticated,
     * non-retrying, error-classified transport.
     */
    request<T = unknown>(options: RawRequestOptions): Promise<RawResponse<T>>;
}
//# sourceMappingURL=client.d.ts.map