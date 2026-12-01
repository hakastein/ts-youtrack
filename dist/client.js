import { FileMetadataCache, NoopMetadataCache, } from "./cache.js";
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
import { Transport, } from "./transport.js";
import { checkToken, parseAddress } from "./validation.js";
/**
 * YouTrack REST API client holding all 11 entity services and a raw `request()` escape hatch.
 */
export class YouTrackClient {
    address;
    issues;
    articles;
    comments;
    attachments;
    links;
    tags;
    workItems;
    activities;
    projects;
    fields;
    users;
    transport;
    constructor(options) {
        const address = parseAddress(options.address);
        checkToken(options.token);
        this.address = address;
        const cache = options.cache ??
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
        const ctx = {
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
    request(options) {
        return this.transport.rawRequest(options);
    }
}
//# sourceMappingURL=client.js.map