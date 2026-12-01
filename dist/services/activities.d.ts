import { type Page, type PageResult } from "../page.js";
import { type RequestOptions } from "../transport.js";
import { type OwnerInput } from "../validation.js";
import type { ServiceContext } from "./context.js";
export declare const ISSUE_ACTIVITY_CATEGORIES: readonly ["AttachmentsCategory", "CommentTextCategory", "CommentsCategory", "CustomFieldCategory", "DescriptionCategory", "IssueCreatedCategory", "IssueResolvedCategory", "LinksCategory", "SummaryCategory", "TagsCategory", "VcsChangeCategory", "WorkItemCategory"];
export declare const ARTICLE_ACTIVITY_CATEGORIES: readonly ["ArticleCreatedCategory", "ArticleDeletedCategory", "ArticleRestoredCategory", "ArticleSummaryCategory", "ArticleDescriptionCategory", "ArticleProjectCategory", "ArticleAttachmentsCategory", "ArticleVisibilityCategory", "ArticleTagsCategory", "ArticleCommentsCategory"];
export type IssueActivityCategory = (typeof ISSUE_ACTIVITY_CATEGORIES)[number];
export type ArticleActivityCategory = (typeof ARTICLE_ACTIVITY_CATEGORIES)[number];
export type ActivityCategory = IssueActivityCategory | ArticleActivityCategory;
export interface ListActivitiesOptions extends RequestOptions {
    readonly fields: string;
    readonly page?: Page;
    readonly categories?: readonly ActivityCategory[];
}
export declare class ActivitiesService {
    private readonly ctx;
    constructor(ctx: ServiceContext);
    /**
     * Lists activity history of an issue or article, newest first.
     * `total` is `null` unless the page reaches the end of the history.
     */
    list(owner: OwnerInput, opts: ListActivitiesOptions): Promise<PageResult<Record<string, unknown>>>;
    private projectChangedField;
    private projectActivityValues;
    private fetchLinkPhrases;
}
//# sourceMappingURL=activities.d.ts.map