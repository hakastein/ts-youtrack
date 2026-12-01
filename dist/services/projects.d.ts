import { type Page, type PageResult } from "../page.js";
import type { RequestOptions } from "../transport.js";
import type { ServiceContext } from "./context.js";
export interface ShowProjectOptions extends RequestOptions {
    readonly fields: string;
}
export interface ListProjectsOptions extends RequestOptions {
    readonly fields: string;
    readonly page?: Page;
}
export declare class ProjectsService {
    private readonly ctx;
    constructor(ctx: ServiceContext);
    show(code: string, opts: ShowProjectOptions): Promise<Record<string, unknown>>;
    list(opts: ListProjectsOptions): Promise<PageResult<Record<string, unknown>>>;
}
//# sourceMappingURL=projects.d.ts.map