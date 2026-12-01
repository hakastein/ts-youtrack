import { quote } from "../errors.js";
import { formatFields, parseFields } from "../fields-expr.js";
import { ALL_RECORDS_WINDOW, checkMoreThanAsked, fetchPageList, projectObject, readOptionalText, } from "../normalize.js";
import { pageWindow, parsePage } from "../page.js";
import { decodedInvalid, notFoundAs, } from "../transport.js";
import { FIND_BY_LOGIN_OR_NAME, parseLogin, rejectRewritten, } from "../validation.js";
const USER_RECORD_FIELDS = "id,login,fullName,email,banned";
function readUser(decoded, obj) {
    const id = obj["id"];
    const login = obj["login"];
    const fullName = obj["fullName"];
    const banned = obj["banned"];
    const email = readOptionalText(obj["email"]);
    if (typeof id !== "string" ||
        typeof login !== "string" ||
        typeof fullName !== "string" ||
        typeof banned !== "boolean" ||
        !email.ok) {
        throw decodedInvalid(decoded, "a user is not of the shape the specification gives it");
    }
    return { id, login, fullName, email: email.text, banned };
}
export class UsersService {
    ctx;
    constructor(ctx) {
        this.ctx = ctx;
    }
    async show(login, opts) {
        const validLogin = parseLogin(login);
        const requested = parseFields(opts?.fields ?? "");
        try {
            const decoded = await this.ctx.transport.readJson({
                path: `users/${encodeURIComponent(validLogin)}`,
                query: { fields: formatFields(requested) },
                expectList: false,
                signal: opts.signal,
            });
            return projectObject(decoded, requested, decoded.objects[0]);
        }
        catch (err) {
            notFoundAs(err, `the server has no user of the login ${quote(validLogin)}, and ${FIND_BY_LOGIN_OR_NAME}`);
        }
    }
    async list(query, opts) {
        rejectRewritten("the query", query);
        const page = parsePage(opts?.page);
        const requested = parseFields(opts?.fields ?? "");
        const fieldsParam = formatFields(requested);
        return fetchPageList({
            plural: "users",
            page,
            fetchWindow: (w) => this.ctx.transport.readJson({
                path: "users",
                query: { query, fields: fieldsParam, $top: w.top, $skip: w.skip },
                expectList: true,
                signal: opts.signal,
            }),
            fetchAllIds: () => this.ctx.transport.readJson({
                path: "users",
                query: { query, fields: "id", $top: ALL_RECORDS_WINDOW.top },
                expectList: true,
                signal: opts.signal,
            }),
            mapItem: (decoded, raw) => projectObject(decoded, requested, raw),
        });
    }
    async me(opts) {
        const decoded = await this.ctx.transport.readJson({
            path: "users/me",
            query: { fields: USER_RECORD_FIELDS },
            expectList: false,
            signal: opts?.signal,
        });
        return readUser(decoded, decoded.objects[0]);
    }
    async find(query, limitOrOpts) {
        rejectRewritten("the query", query);
        const limit = typeof limitOrOpts === "number" ? limitOrOpts : (limitOrOpts?.limit ?? 0);
        const signal = typeof limitOrOpts === "number" ? undefined : limitOrOpts?.signal;
        const page = parsePage({ limit });
        const w = pageWindow(page);
        const decoded = await this.ctx.transport.readJson({
            path: "users",
            query: { query, fields: USER_RECORD_FIELDS, $top: w.top, $skip: w.skip },
            expectList: true,
            signal,
        });
        checkMoreThanAsked(decoded, "users", page.limit, page.limit);
        return decoded.objects.map((raw) => readUser(decoded, raw));
    }
}
//# sourceMappingURL=users.js.map