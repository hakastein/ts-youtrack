import { formatFields, parseFields } from "../fields-expr.js";
import { ALL_RECORDS_WINDOW, fetchPageList, projectObject } from "../normalize.js";
import { parsePage, type Page, type PageResult } from "../page.js";
import type { RequestOptions } from "../transport.js";
import { parseProjectCode } from "../validation.js";
import type { ServiceContext } from "./context.js";

export interface ShowProjectOptions extends RequestOptions {
  readonly fields: string;
}

export interface ListProjectsOptions extends RequestOptions {
  readonly fields: string;
  readonly page?: Page;
}

export class ProjectsService {
  private readonly ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.ctx = ctx;
  }

  async show(code: string, opts: ShowProjectOptions): Promise<Record<string, unknown>> {
    const projectCode = parseProjectCode(code);
    const requested = parseFields(opts?.fields ?? "");
    const decoded = await this.ctx.transport.readJson({
      path: `admin/projects/${encodeURIComponent(projectCode)}`,
      query: { fields: formatFields(requested) },
      expectList: false,
      signal: opts.signal,
    });
    return projectObject(decoded, requested, decoded.objects[0]!);
  }

  async list(opts: ListProjectsOptions): Promise<PageResult<Record<string, unknown>>> {
    const page = parsePage(opts?.page);
    const requested = parseFields(opts?.fields ?? "");
    const fieldsParam = formatFields(requested);
    return fetchPageList({
      plural: "projects",
      page,
      fetchWindow: (w) =>
        this.ctx.transport.readJson({
          path: "admin/projects",
          query: { fields: fieldsParam, $top: w.top, $skip: w.skip },
          expectList: true,
          signal: opts.signal,
        }),
      fetchAllIds: () =>
        this.ctx.transport.readJson({
          path: "admin/projects",
          query: { fields: "id", $top: ALL_RECORDS_WINDOW.top },
          expectList: true,
          signal: opts.signal,
        }),
      mapItem: (decoded, raw) => projectObject(decoded, requested, raw),
    });
  }
}
