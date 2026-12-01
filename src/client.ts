import {
  FileMetadataCache,
  NoopMetadataCache,
  type MetadataCache,
} from "./cache.js";
import { ActivitiesService } from "./services/activities.js";
import { ArticlesService } from "./services/articles.js";
import { AttachmentsService } from "./services/attachments.js";
import { CommentsService } from "./services/comments.js";
import type { ServiceContext } from "./services/context.js";
import { FieldsService } from "./services/fields.js";
import { IssuesService } from "./services/issues.js";
import { LinksService } from "./services/links.js";
import { ProjectsService } from "./services/projects.js";
import { TagsService } from "./services/tags.js";
import { UsersService } from "./services/users.js";
import { WorkItemsService } from "./services/work-items.js";
import {
  Transport,
  type FetchFn,
  type RawRequestOptions,
  type RawResponse,
} from "./transport.js";
import { checkToken, parseAddress } from "./validation.js";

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
export class YouTrackClient {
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

  private readonly transport: Transport;

  constructor(options: YouTrackClientOptions) {
    const address = parseAddress(options.address);
    checkToken(options.token);
    this.address = address;

    const cache: MetadataCache =
      options.cache ??
      (options.cacheDir
        ? new FileMetadataCache({
            dir: options.cacheDir,
            address: address.toString(),
            token: options.token,
          })
        : new NoopMetadataCache());

    this.transport = new Transport({
      address,
      token: options.token,
      fetchFn: options.fetch ?? globalThis.fetch,
      timeoutMs: options.timeoutMs,
    });

    const ctx: ServiceContext = {
      transport: this.transport,
      cache,
    };

    this.fields = new FieldsService(ctx);
    this.issues = new IssuesService(ctx, this.fields);
    this.articles = new ArticlesService(ctx);
    this.comments = new CommentsService(ctx);
    this.attachments = new AttachmentsService(ctx);
    this.links = new LinksService(ctx);
    this.tags = new TagsService(ctx);
    this.workItems = new WorkItemsService(ctx);
    this.activities = new ActivitiesService(ctx);
    this.projects = new ProjectsService(ctx);
    this.users = new UsersService(ctx);
  }

  /**
   * Escape hatch for arbitrary YouTrack REST API requests over the same authenticated,
   * non-retrying, error-classified transport.
   */
  request<T = unknown>(options: RawRequestOptions): Promise<RawResponse<T>> {
    return this.transport.rawRequest<T>(options);
  }
}
