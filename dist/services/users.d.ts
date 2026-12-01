import { type Page, type PageResult } from "../page.js";
import { type RequestOptions } from "../transport.js";
import type { ServiceContext } from "./context.js";
export interface User {
    readonly id: string;
    readonly login: string;
    readonly fullName: string;
    readonly email: string;
    readonly banned: boolean;
}
export interface ShowUserOptions extends RequestOptions {
    readonly fields: string;
}
export interface ListUsersOptions extends RequestOptions {
    readonly fields: string;
    readonly page?: Page;
}
export interface FindUsersOptions extends RequestOptions {
    readonly limit?: number;
}
export declare class UsersService {
    private readonly ctx;
    constructor(ctx: ServiceContext);
    show(login: string, opts: ShowUserOptions): Promise<Record<string, unknown>>;
    list(query: string, opts: ListUsersOptions): Promise<PageResult<Record<string, unknown>>>;
    me(opts?: RequestOptions): Promise<User>;
    find(query: string, limitOrOpts?: number | FindUsersOptions): Promise<User[]>;
}
//# sourceMappingURL=users.d.ts.map