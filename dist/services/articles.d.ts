import { type Page, type PageResult } from "../page.js";
import { type RequestOptions } from "../transport.js";
import { type ArticleId } from "../validation.js";
import { type CommentsSelection, type WriteOptions } from "./comments.js";
import type { ServiceContext } from "./context.js";
export interface ShowArticleOptions extends RequestOptions {
    readonly fields: string;
    readonly comments?: CommentsSelection;
}
export interface ListArticlesOptions extends RequestOptions {
    readonly fields: string;
    readonly page?: Page;
}
export interface ArticleInput {
    readonly summary: string;
    readonly content?: string;
    readonly parent?: ArticleId;
}
export interface ArticleUpdate {
    readonly summary?: string;
    readonly content?: string;
    readonly parent?: ArticleId;
    readonly clearContent?: boolean;
    readonly clearParent?: boolean;
}
export declare class ArticlesService {
    private readonly ctx;
    constructor(ctx: ServiceContext);
    show(id: ArticleId, opts: ShowArticleOptions): Promise<Record<string, unknown>>;
    list(query: string, opts: ListArticlesOptions): Promise<PageResult<Record<string, unknown>>>;
    children(parentId: ArticleId, opts: ListArticlesOptions): Promise<PageResult<Record<string, unknown>>>;
    create(project: string, input: ArticleInput, opts: WriteOptions): Promise<Record<string, unknown>>;
    update(id: ArticleId, input: ArticleUpdate, opts: WriteOptions): Promise<Record<string, unknown>>;
    delete(id: ArticleId, opts?: RequestOptions): Promise<{
        idReadable: string;
    }>;
    private readArticleToWrite;
    private readAncestors;
}
//# sourceMappingURL=articles.d.ts.map