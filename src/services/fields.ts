import type { CatalogueField, ProjectField } from "../cache.js";
import { YouTrackError, quote } from "../errors.js";
import { unmodelledTypeMessage } from "../field-type.js";
import {
  formatFields,
  parseFields,
  withFields,
  type RequestedField,
} from "../fields-expr.js";
import {
  FieldNameResolver,
  fieldInfoRequested,
  isPlainObject,
  parseSafeInt,
  projectObject,
  readFieldInfoObj,
  readFieldNamesObj,
  type FieldInfo,
} from "../normalize.js";
import { TOP_ALL, type PageResult } from "../page.js";
import {
  buildResponseDetails,
  decodedFault,
  decodedInvalid,
  decodedSent,
  type DecodedResponse,
  type RequestOptions,
} from "../transport.js";
import { isInternalId, parseProjectCode } from "../validation.js";
import type { ServiceContext } from "./context.js";

const PROJECT_READ_PERMISSION = "jetbrains.jetpass.project-read";
const BROKEN_FIELD = "a custom field of the project is not a JSON object";
const BROKEN_FIELD_INFO =
  "the name or the type of a custom field is not of the shape the specification gives it";
const BROKEN_PLACEMENT =
  "the id, the ordinal or the emptiness of a custom field is not of the shape the specification gives it";
const BROKEN_CATALOGUE = "a custom field of the instance is named in some shape other than text";

export interface ProjectMetadata {
  readonly fields: ProjectField[];
  readonly fromCache: boolean;
}

export interface BundleValue {
  readonly id: string;
  readonly name: string;
  readonly archived: boolean;
}

export interface FieldBundle {
  readonly field: ProjectField;
  readonly values: BundleValue[];
}

export interface ShowFieldOptions extends RequestOptions {
  readonly fields: string;
}

export interface ListFieldsOptions extends RequestOptions {
  readonly fields: string;
}

export interface CatalogOptions extends RequestOptions {
  /**
   * When true, bypasses the metadata cache and reads the instance field catalogue from the server.
   */
  readonly fresh?: boolean;
}

const PROJECT_META_FIELDS: RequestedField[] = [
  {
    name: "customFields",
    children: [
      { name: "id" },
      { name: "ordinal" },
      { name: "canBeEmpty" },
      fieldInfoRequested(),
    ],
  },
];

const CATALOGUE_FIELDS: RequestedField[] = [{ name: "name" }, { name: "localizedName" }];

export function metadataCacheTarget(code: string): string {
  return `/api/admin/projects/${code}?fields=${formatFields(PROJECT_META_FIELDS)}`;
}

export function catalogueCacheTarget(): string {
  return `/api/admin/customFieldSettings/customFields?fields=${formatFields(CATALOGUE_FIELDS)}`;
}

export function readProjectFieldItem(item: unknown): { field?: ProjectField; reason?: string } {
  if (!isPlainObject(item)) {
    return { reason: BROKEN_FIELD };
  }
  const id = item["id"];
  const canBeEmpty = item["canBeEmpty"];
  if (typeof id !== "string" || typeof canBeEmpty !== "boolean") {
    return { reason: BROKEN_PLACEMENT };
  }
  const info = readFieldInfoObj(item);
  if (!info.ok) {
    return { reason: BROKEN_FIELD_INFO };
  }
  return {
    field: {
      id,
      name: info.name,
      localizedName: info.localizedName,
      type: info.type,
      canBeEmpty,
    },
  };
}

function noFieldsDenied(decoded: DecodedResponse, code: string): YouTrackError {
  return decodedFault(
    decoded,
    "denied",
    "not one custom field of the project arrived, and a token without the right under permission is sent an empty list",
    { project: code, permission: PROJECT_READ_PERMISSION },
  );
}

function isStaleCacheError(err: unknown): boolean {
  return err instanceof YouTrackError && (err.code === "not_found" || err.code === "upstream_invalid");
}

function fieldInfosOf(fields: readonly ProjectField[]): FieldInfo[] {
  return fields.map((f) => ({ name: f.name, localizedName: f.localizedName, kind: f.type }));
}

function checkFieldName(name: string): void {
  if (name === "") {
    throw new YouTrackError("bad_usage", "the name of a custom field is empty");
  }
}

interface FieldReadResult {
  readonly field: ProjectField;
  readonly requested: RequestedField[];
  readonly answer: DecodedResponse;
}

type FieldAskFn = (found: ProjectField) => { requested: RequestedField[]; modelled: boolean };

export class FieldsService {
  private readonly ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.ctx = ctx;
  }

  /**
   * Returns project custom field metadata from cache if available, otherwise fetches from YouTrack
   * and stores it in the cache.
   */
  async metadata(project: string, opts?: RequestOptions): Promise<ProjectMetadata> {
    const code = parseProjectCode(project);
    const { metadata } = await this.loadMetadata(code, opts?.signal);
    return metadata;
  }

  /**
   * Always reads project custom field metadata from YouTrack and stores it in the cache.
   */
  async readMetadata(project: string, opts?: RequestOptions): Promise<ProjectMetadata> {
    const code = parseProjectCode(project);
    const { metadata } = await this.fetchMetadata(code, opts?.signal);
    return metadata;
  }

  /**
   * Lists every custom field of the project in project ordinal order.
   * Rejects an empty list as `denied` (missing `jetbrains.jetpass.project-read`).
   */
  async list(
    project: string,
    opts: ListFieldsOptions,
  ): Promise<PageResult<Record<string, unknown>>> {
    const code = parseProjectCode(project);
    const requested = parseFields(opts?.fields ?? "");
    const asked = withFields(requested, { name: "ordinal" });
    const decoded = await this.ctx.transport.readJson({
      path: `admin/projects/${encodeURIComponent(code)}/customFields`,
      query: { fields: formatFields(asked), $top: TOP_ALL },
      expectList: true,
      signal: opts.signal,
    });
    if (decoded.objects.length === 0) {
      throw noFieldsDenied(decoded, code);
    }
    const placed: Array<{ ordinal: number; item: Record<string, unknown> }> = [];
    for (const obj of decoded.objects) {
      const ord = parseSafeInt(obj["ordinal"]);
      if (!ord.ok) {
        throw decodedInvalid(decoded, "the ordinal of a custom field is not a whole number");
      }
      placed.push({ ordinal: ord.value, item: obj });
    }
    placed.sort((a, b) => a.ordinal - b.ordinal);
    const items = placed.map((p) => projectObject(decoded, requested, p.item));
    return {
      items,
      total: items.length,
      returned: items.length,
      truncated: false,
    };
  }

  /**
   * Reads a single project custom field by name or localized name (case-insensitive).
   */
  async show(
    project: string,
    name: string,
    opts: ShowFieldOptions,
  ): Promise<Record<string, unknown>> {
    const code = parseProjectCode(project);
    checkFieldName(name);
    const requested = parseFields(opts?.fields ?? "");
    const read = await this.readField(
      code,
      name,
      () => ({ requested, modelled: true }),
      opts.signal,
    );
    return projectObject(read.answer, read.requested, read.answer.objects[0]!);
  }

  /**
   * Reads the bundle of allowed values for a project custom field (`enum`, `state`, `version`,
   * `build`, or `ownedField`). Rejects fields without a bundle as `bad_usage`.
   */
  async bundle(project: string, fieldName: string, opts?: RequestOptions): Promise<FieldBundle> {
    const code = parseProjectCode(project);
    checkFieldName(fieldName);
    const read = await this.readField(
      code,
      fieldName,
      (found) => {
        if (!found.type.known()) {
          return { requested: [], modelled: false };
        }
        const asked: RequestedField[] = [fieldInfoRequested(), { name: "canBeEmpty" }];
        if (found.type.hasBundle()) {
          asked.push({
            name: "bundle",
            children: [
              {
                name: "values",
                children: [{ name: "id" }, { name: "name" }, { name: "archived" }],
              },
            ],
          });
        }
        return { requested: asked, modelled: true };
      },
      opts?.signal,
    );
    const obj = read.answer.objects[0]!;
    const canBeEmpty = obj["canBeEmpty"];
    if (typeof canBeEmpty !== "boolean") {
      throw decodedInvalid(read.answer, BROKEN_PLACEMENT);
    }
    const field: ProjectField = { ...read.field, canBeEmpty };
    if (!field.type.hasBundle()) {
      throw new YouTrackError(
        "bad_usage",
        `the custom field ${quote(field.name)} is a ${field.type.toString()} field, and a ${field.type.valueType} field holds no bundle of values`,
      );
    }
    const bundleObj = obj["bundle"];
    if (!isPlainObject(bundleObj)) {
      throw decodedInvalid(read.answer, "the bundle of the custom field is not a JSON object");
    }
    const rawValues = bundleObj["values"];
    if (!Array.isArray(rawValues)) {
      throw decodedInvalid(read.answer, "the values of the bundle are not a JSON array");
    }
    const values: BundleValue[] = [];
    for (const item of rawValues) {
      if (!isPlainObject(item)) {
        throw decodedInvalid(read.answer, "a value of the bundle is not a JSON object");
      }
      const id = item["id"];
      const name = item["name"];
      const archived = item["archived"];
      if (typeof id !== "string" || typeof name !== "string" || typeof archived !== "boolean") {
        throw decodedInvalid(
          read.answer,
          "a value of the bundle is not of the shape the specification gives it",
        );
      }
      values.push({ id, name, archived });
    }
    return { field, values };
  }

  /**
   * Returns the instance-wide custom field catalogue (`name` and `localizedName`).
   */
  async catalog(opts?: CatalogOptions): Promise<CatalogueField[]> {
    const target = catalogueCacheTarget();
    if (!opts?.fresh) {
      const cached = await this.ctx.cache.getFieldCatalogue(target);
      if (cached !== null) {
        return cached;
      }
    }
    const { catalogue } = await this.fetchCatalogue(opts?.signal);
    await this.ctx.cache.setFieldCatalogue(target, catalogue);
    return catalogue;
  }

  /**
   * Internal: resolves custom field names under top-level `customFields(...)` against the
   * instance catalogue (cached with miss-retry).
   * @internal
   */
  async resolveIssueCustomFieldNames(
    requested: RequestedField[],
    signal?: AbortSignal,
  ): Promise<void> {
    const own = requested.find((f) => f.name === "customFields" && !f.quoted);
    if (!own || own.children === undefined) {
      return;
    }
    const target = catalogueCacheTarget();
    const cached = await this.ctx.cache.getFieldCatalogue(target);
    if (cached !== null) {
      const resolver = new FieldNameResolver(cached);
      const resolved = resolver.resolveRequestedFields(own.children);
      if (resolver.isResolved) {
        own.children = resolved;
        return;
      }
    }
    const { decoded, catalogue } = await this.fetchCatalogue(signal);
    await this.ctx.cache.setFieldCatalogue(target, catalogue);
    const resolver = new FieldNameResolver(catalogue);
    const resolved = resolver.resolveRequestedFields(own.children);
    const err = resolver.buildError(
      decodedSent(decoded),
      "fields",
      formatFields(requested),
      "the instance",
    );
    if (err) {
      throw err;
    }
    own.children = resolved;
  }

  private async fetchCatalogue(
    signal?: AbortSignal,
  ): Promise<{ decoded: DecodedResponse; catalogue: CatalogueField[] }> {
    const decoded = await this.ctx.transport.readJson({
      path: "admin/customFieldSettings/customFields",
      query: { fields: formatFields(CATALOGUE_FIELDS), $top: TOP_ALL },
      expectList: true,
      signal,
    });
    const catalogue: CatalogueField[] = [];
    for (const obj of decoded.objects) {
      const names = readFieldNamesObj(obj);
      if (!names.ok) {
        throw decodedInvalid(decoded, BROKEN_CATALOGUE);
      }
      catalogue.push({ name: names.name, localizedName: names.localizedName });
    }
    return { decoded, catalogue };
  }

  private async loadMetadata(
    code: string,
    signal?: AbortSignal,
  ): Promise<{ metadata: ProjectMetadata; sentRequest?: string }> {
    const cached = await this.ctx.cache.getProjectFields(metadataCacheTarget(code));
    if (cached !== null) {
      return { metadata: { fields: cached, fromCache: true } };
    }
    return this.fetchMetadata(code, signal);
  }

  private async fetchMetadata(
    code: string,
    signal?: AbortSignal,
  ): Promise<{ metadata: ProjectMetadata; sentRequest: string }> {
    const decoded = await this.ctx.transport.readJson({
      path: `admin/projects/${encodeURIComponent(code)}`,
      query: { fields: formatFields(PROJECT_META_FIELDS) },
      expectList: false,
      signal,
    });
    const rawList = decoded.objects[0]!["customFields"];
    if (!Array.isArray(rawList)) {
      throw decodedInvalid(decoded, "the custom fields of the project are not a JSON array");
    }
    const placed: Array<{ ordinal: number; field: ProjectField }> = [];
    for (const item of rawList) {
      const parsed = readProjectFieldItem(item);
      if (parsed.reason !== undefined) {
        throw decodedInvalid(decoded, parsed.reason);
      }
      const ord = parseSafeInt((item as Record<string, unknown>)["ordinal"]);
      if (!ord.ok) {
        throw decodedInvalid(decoded, BROKEN_PLACEMENT);
      }
      placed.push({ ordinal: ord.value, field: parsed.field! });
    }
    if (placed.length === 0) {
      throw noFieldsDenied(decoded, code);
    }
    placed.sort((a, b) => a.ordinal - b.ordinal);
    const fields = placed.map((p) => p.field);
    await this.ctx.cache.setProjectFields(metadataCacheTarget(code), fields);
    return {
      metadata: { fields, fromCache: false },
      sentRequest: decodedSent(decoded),
    };
  }

  private async readField(
    code: string,
    name: string,
    ask: FieldAskFn,
    signal?: AbortSignal,
  ): Promise<FieldReadResult> {
    let { metadata, sentRequest } = await this.loadMetadata(code, signal);
    const attempt = await this.readFieldFrom(code, name, ask, metadata, sentRequest, signal);
    if (!attempt.stale) {
      return attempt.result!;
    }
    const fresh = await this.fetchMetadata(code, signal);
    metadata = fresh.metadata;
    sentRequest = fresh.sentRequest;
    const second = await this.readFieldFrom(code, name, ask, metadata, sentRequest, signal);
    return second.result!;
  }

  private async readFieldFrom(
    code: string,
    name: string,
    ask: FieldAskFn,
    metadata: ProjectMetadata,
    sentRequest: string | undefined,
    signal?: AbortSignal,
  ): Promise<{ result?: FieldReadResult; stale: boolean }> {
    const resolver = new FieldNameResolver(fieldInfosOf(metadata.fields));
    const idx = resolver.place(name, name);
    if (idx < 0) {
      if (metadata.fromCache) {
        return { stale: true };
      }
      throw resolver.buildError(sentRequest, "project", code, "the project")!;
    }
    const found = metadata.fields[idx]!;
    if (!isInternalId(found.id)) {
      if (metadata.fromCache) {
        return { stale: true };
      }
      throw new YouTrackError(
        "upstream_invalid",
        `the id ${quote(found.id)} of a custom field is not two numbers with a dash between them`,
        { details: sentRequest ? { request: sentRequest } : {} },
      );
    }
    const { requested, modelled } = ask(found);
    if (!modelled) {
      if (metadata.fromCache) {
        return { stale: true };
      }
      throw new YouTrackError("upstream_invalid", unmodelledTypeMessage(found.type), {
        details: sentRequest ? { request: sentRequest } : {},
      });
    }
    const asked = withFields(requested, fieldInfoRequested());
    let answer: DecodedResponse;
    try {
      answer = await this.ctx.transport.readJson({
        path: `admin/projects/${encodeURIComponent(code)}/customFields/${encodeURIComponent(found.id)}`,
        query: { fields: formatFields(asked) },
        expectList: false,
        signal,
      });
    } catch (err) {
      if (metadata.fromCache && isStaleCacheError(err)) {
        return { stale: true };
      }
      throw err;
    }

    const answered = readFieldInfoObj(answer.objects[0]!);
    if (!answered.ok) {
      if (metadata.fromCache) {
        return { stale: true };
      }
      throw decodedInvalid(answer, BROKEN_FIELD_INFO);
    }
    if (
      answered.name !== found.name ||
      answered.localizedName !== found.localizedName ||
      answered.type.valueType !== found.type.valueType ||
      answered.type.multi !== found.type.multi
    ) {
      if (metadata.fromCache) {
        return { stale: true };
      }
      const details = {
        ...buildResponseDetails(answer.method, answer.url, answer.status),
        project: code,
        field: found.name,
        upstream_body: answer.bodyText,
      };
      throw new YouTrackError(
        "upstream_failed",
        "the custom field the id addresses is no longer the one the name resolved to",
        { details },
      );
    }
    return { result: { field: found, requested, answer }, stale: false };
  }
}
