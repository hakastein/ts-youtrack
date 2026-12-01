import { formatFields, parseFields } from "../fields-expr.js";
import { ALL_RECORDS_WINDOW, fetchPageList, projectObject } from "../normalize.js";
import { parsePage } from "../page.js";
import { parseProjectCode } from "../validation.js";
export class ProjectsService {
    ctx;
    constructor(ctx) {
        this.ctx = ctx;
    }
    async show(code, opts) {
        const projectCode = parseProjectCode(code);
        const requested = parseFields(opts?.fields ?? "");
        const decoded = await this.ctx.transport.readJson({
            path: `admin/projects/${encodeURIComponent(projectCode)}`,
            query: { fields: formatFields(requested) },
            expectList: false,
            signal: opts.signal,
        });
        return projectObject(decoded, requested, decoded.objects[0]);
    }
    async list(opts) {
        const page = parsePage(opts?.page);
        const requested = parseFields(opts?.fields ?? "");
        const fieldsParam = formatFields(requested);
        return fetchPageList({
            plural: "projects",
            page,
            fetchWindow: (w) => this.ctx.transport.readJson({
                path: "admin/projects",
                query: { fields: fieldsParam, $top: w.top, $skip: w.skip },
                expectList: true,
                signal: opts.signal,
            }),
            fetchAllIds: () => this.ctx.transport.readJson({
                path: "admin/projects",
                query: { fields: "id", $top: ALL_RECORDS_WINDOW.top },
                expectList: true,
                signal: opts.signal,
            }),
            mapItem: (decoded, raw) => projectObject(decoded, requested, raw),
        });
    }
}
//# sourceMappingURL=projects.js.map