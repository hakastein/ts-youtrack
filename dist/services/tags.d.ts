import { type Page, type PageResult } from "../page.js";
import { type RequestOptions } from "../transport.js";
import { type OwnerInput } from "../validation.js";
import type { WriteOptions } from "./comments.js";
import type { ServiceContext } from "./context.js";
import { type HungTag } from "./star.js";
export interface ListTagsOptions extends RequestOptions {
    readonly fields: string;
    readonly page?: Page;
}
export interface TagSharing {
    readonly visibleFor?: readonly string[];
    readonly updatableBy?: readonly string[];
    readonly taggableBy?: readonly string[];
}
export interface TagOptions extends RequestOptions {
    readonly ownedBy?: string;
}
export interface TagRef {
    readonly name: string;
    readonly ownedBy?: string;
}
export interface PrintedTag {
    readonly name: string;
    readonly owner: {
        readonly login: string;
    };
}
export interface TagAddedResult {
    readonly idReadable: string;
    readonly added: PrintedTag;
}
export interface TagRemovedResult {
    readonly idReadable: string;
    readonly removed: PrintedTag;
}
export declare function rejectNoTagName(name: string): void;
export declare function resolveTagsToHang(ctx: ServiceContext, sought: readonly TagRef[], signal?: AbortSignal): Promise<HungTag[]>;
export declare function attachHungTagsDetail(err: unknown, tags: readonly HungTag[]): never;
export declare class TagsService {
    private readonly ctx;
    constructor(ctx: ServiceContext);
    list(opts: ListTagsOptions): Promise<PageResult<Record<string, unknown>>>;
    create(name: string, sharing: TagSharing | undefined, opts: WriteOptions): Promise<Record<string, unknown>>;
    delete(name: string, opts?: TagOptions): Promise<PrintedTag>;
    add(owner: OwnerInput, name: string, opts?: TagOptions): Promise<TagAddedResult>;
    remove(owner: OwnerInput, name: string, opts?: TagOptions): Promise<TagRemovedResult>;
    private resolveTagging;
}
//# sourceMappingURL=tags.d.ts.map