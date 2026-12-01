import { YouTrackError, quote } from "../errors.js";
import {
  formatDurationMinutes,
  formatMomentUtc,
  noonUtcMillis,
  parseStrictDateOnly,
  parseStrictRfc3339,
} from "../field-type.js";
import {
  cloneFields,
  fieldPath,
  formatFields,
  parseFields,
  withFields,
  type RequestedField,
} from "../fields-expr.js";
import {
  ALL_RECORDS_WINDOW,
  USE_DEFAULT,
  emptyMismatch,
  emptyObjectMismatch,
  fetchPageList,
  isPlainObject,
  matchUniqueName,
  memberOf,
  nearestFieldNames,
  parseSafeInt,
  projectObject,
  readReadableId,
  readReadableIdAt,
  responseId,
  textMismatch,
  throwIfMismatch,
  type FieldInfo,
  type Mismatch,
  type ProjectHooks,
} from "../normalize.js";
import { parsePage, type Page, type PageResult } from "../page.js";
import {
  decodedFault,
  decodedInvalid,
  type DecodedResponse,
  type RequestOptions,
} from "../transport.js";
import {
  equalFold,
  parseChildId,
  parseIssueId,
  rejectRewritten,
  type IssueId,
} from "../validation.js";
import type { WriteOptions } from "./comments.js";
import type { ServiceContext } from "./context.js";

export interface ListWorkItemsOptions extends RequestOptions {
  readonly fields: string;
  readonly page?: Page;
}

export interface AttributeWrite {
  readonly name: string;
  readonly value?: string;
  readonly clear?: boolean;
}

export interface WorkItemInput {
  /**
   * Duration in whole minutes (non-negative integer). Zero is left for YouTrack to judge.
   */
  readonly durationMinutes: number;
  /**
   * Calendar day (`YYYY-MM-DD`) or its UTC midnight (`YYYY-MM-DDT00:00:00Z`).
   */
  readonly date?: string;
  readonly text?: string;
  readonly type?: string;
  readonly attributes?: readonly AttributeWrite[];
}

export interface WorkItemUpdate {
  readonly durationMinutes?: number;
  readonly date?: string;
  readonly text?: string;
  readonly type?: string;
  readonly clearText?: boolean;
  readonly clearType?: boolean;
  readonly attributes?: readonly AttributeWrite[];
}

export interface DeletedWorkItem {
  readonly id: string;
  readonly issue: { readonly idReadable: string };
}

const WORK_ITEM_TEXT = "the text of the work item";
const NOTHING_TO_WRITE =
  "the update writes nothing into the work item: it names no part to write and " +
  "none to empty, and a part it names none of is left as the work item holds it";
const TYPE_BOTH_WAYS = "the update both writes the type of work of the work item and takes it away";
const TEXT_BOTH_WAYS = "the update both writes the text of the work item and empties it";
const UNNAMED_WORK_ITEM_TYPE =
  "the type of work to write has no name: the types a work item may be written against " +
  "are the time tracking settings of its project, and a type is taken away by emptying it";
const BROKEN_WORK_ITEM_TYPE = "the id or the name of a type of work of the project is not text";
const BROKEN_ATTRIBUTE =
  "an attribute of work items of the project, or a value of one, arrived without its id or its name";

interface ParsedWorkDate {
  readonly text: string;
  readonly noon: number;
}

interface ProjectWorkItemType {
  readonly id: string;
  readonly name: string;
}

interface ProjectWorkItemAttribute {
  readonly id: string;
  readonly name: string;
  readonly values: ProjectWorkItemType[];
}

interface ProjectTimeTracking {
  readonly project: string;
  readonly types: ProjectWorkItemType[];
  readonly attributes: ProjectWorkItemAttribute[];
  readonly response: DecodedResponse;
}

interface ResolvedWorkType {
  readonly id: string;
  readonly name: string;
}

interface ResolvedAttribute {
  readonly id: string;
  readonly name: string;
  readonly value?: ResolvedWorkType;
}

function parseWorkDurationMinutes(minutes: number): number {
  if (typeof minutes !== "number" || !Number.isFinite(minutes)) {
    throw new YouTrackError(
      "bad_usage",
      `the duration ${minutes} is no whole number of minutes`,
    );
  }
  if (minutes < 0) {
    throw new YouTrackError(
      "bad_usage",
      `the duration ${minutes}m is negative, and a work item holds a whole number of minutes`,
    );
  }
  if (!Number.isInteger(minutes)) {
    throw new YouTrackError(
      "bad_usage",
      `the duration ${minutes}m is no whole number of minutes: YouTrack keeps a work item as the minutes it comes to, and a second is no part of what a work item holds`,
    );
  }
  return minutes;
}

function parseWorkDate(text: string): ParsedWorkDate {
  const dateOnly = parseStrictDateOnly(text);
  if (dateOnly) {
    return { text, noon: noonUtcMillis(dateOnly.year, dateOnly.month, dateOnly.day) };
  }
  const rfc = parseStrictRfc3339(text);
  if (!rfc) {
    throw new YouTrackError(
      "bad_usage",
      `the day ${quote(text)} is neither a calendar day, as in 2026-09-01, nor midnight UTC of one, as in 2026-09-01T00:00:00Z: a work item is written against a day, and YouTrack keeps no moment of it`,
    );
  }
  if (rfc.utcHour !== 0 || rfc.utcMinute !== 0 || rfc.utcSecond !== 0 || rfc.utcMs !== 0 || rfc.subMillisecond) {
    throw new YouTrackError(
      "bad_usage",
      `the day ${quote(text)} names a time of day, and a work item is written against a day: YouTrack would file the moment under the calendar day of the time zone of whoever wrote it, which is not the caller's to know`,
    );
  }
  if (rfc.offsetMinutes !== 0) {
    throw new YouTrackError(
      "bad_usage",
      `the day ${quote(text)} is midnight UTC written in an offset of its own, and a day goes in as the day it is written in: a calendar day, as in 2026-09-01, or midnight UTC of one with Z or +00:00 on it, as a work item reads it back`,
    );
  }
  return { text, noon: noonUtcMillis(rfc.utcYear, rfc.utcMonth, rfc.utcDay) };
}

function checkAttributes(written?: readonly AttributeWrite[]): void {
  if (!written) return;
  for (let i = 0; i < written.length; i++) {
    const attr = written[i]!;
    if (attr.name === "") {
      throw new YouTrackError(
        "bad_usage",
        "an attribute to write has no name, and every attribute of the work items of a project has one",
      );
    }
    const val = attr.value ?? "";
    if (attr.clear && val !== "") {
      throw new YouTrackError(
        "bad_usage",
        `the call both sets the attribute ${quote(attr.name)} and empties it`,
      );
    }
    if (!attr.clear && val === "") {
      throw new YouTrackError(
        "bad_usage",
        `the attribute ${quote(attr.name)} is set to a value of no name: an attribute holds one of the values it takes, or is emptied`,
      );
    }
    if (written.slice(0, i).some((earlier) => equalFold(earlier.name, attr.name))) {
      throw new YouTrackError(
        "bad_usage",
        `the call names the attribute ${quote(attr.name)} twice, in any letter case`,
      );
    }
  }
}

function sameDayUtc(aMs: number, bMs: number): boolean {
  return new Date(aMs).toISOString().slice(0, 10) === new Date(bMs).toISOString().slice(0, 10);
}

function attributesRequested(): RequestedField[] {
  return [
    { name: "id" },
    { name: "name" },
    { name: "value", children: [{ name: "id" }, { name: "name" }] },
  ];
}

function expandWorkItemFields(expression: string, requested: readonly RequestedField[]): RequestedField[] {
  const expanded = cloneFields(requested) ?? [];
  const walk = (fields: RequestedField[], parents: readonly string[]): void => {
    for (const f of fields) {
      if (f.name === "duration") {
        if (f.children !== undefined) {
          throw new YouTrackError(
            "bad_usage",
            `${fieldPath(parents, f.name)} is printed as the ISO 8601 period of the minutes it holds, as in PT1H30M, so no name stands under it`,
          );
        }
        f.children = [{ name: "minutes" }];
      } else if (f.name === "attributes") {
        if (f.children !== undefined) {
          throw new YouTrackError(
            "bad_usage",
            `fields ${quote(expression)}: ${fieldPath(parents, f.name)} holds the attributes of a work item, which are printed as the value each holds under its name, so no name stands under it`,
          );
        }
        f.children = attributesRequested();
      } else if (f.children !== undefined) {
        walk(f.children, [...parents, f.name]);
      }
    }
  };
  walk(expanded, []);
  return expanded;
}

function projectAttributes(decoded: DecodedResponse, raw: unknown): Record<string, string | null> {
  if (!Array.isArray(raw)) {
    throw decodedInvalid(
      decoded,
      "the attributes of the work item arrived as something other than an array",
    );
  }
  const out: Record<string, string | null> = {};
  for (const item of raw) {
    const name = memberOf(item, "name");
    if (typeof name !== "string") {
      throw decodedInvalid(decoded, "an attribute of the work item arrived without a name");
    }
    if (name in out) {
      throw decodedInvalid(decoded, `two attributes of the work item are named ${quote(name)}`);
    }
    const valObj = memberOf(item, "value");
    if (valObj === null || valObj === undefined) {
      out[name] = null;
    } else {
      const valName = memberOf(valObj, "name");
      if (typeof valName !== "string") {
        throw decodedInvalid(
          decoded,
          `the value of the attribute ${quote(name)} arrived without a name`,
        );
      }
      out[name] = valName;
    }
  }
  return out;
}

function workItemProjectHooks(decoded: DecodedResponse): ProjectHooks {
  return {
    onField: (field, value) => {
      if (field.name === "attributes") {
        return projectAttributes(decoded, value);
      }
      return USE_DEFAULT;
    },
  };
}

function verifyWorkItemDuration(wrong: Mismatch[], expectedMinutes: number, rawDuration: unknown): void {
  const mins = parseSafeInt(memberOf(rawDuration, "minutes"));
  if (mins.ok && mins.value === expectedMinutes) {
    return;
  }
  wrong.push({
    field: "duration",
    expected: formatDurationMinutes(expectedMinutes),
    actual: mins.ok ? formatDurationMinutes(mins.value) : null,
  });
}

function verifyWorkItemDate(wrong: Mismatch[], expected: ParsedWorkDate, rawDate: unknown): void {
  const ms = parseSafeInt(rawDate);
  if (ms.ok && sameDayUtc(ms.value, expected.noon)) {
    return;
  }
  wrong.push({
    field: "date",
    expected: expected.text,
    actual: ms.ok ? formatMomentUtc(ms.value) : null,
  });
}

function verifyWorkItemType(wrong: Mismatch[], expected: ResolvedWorkType, rawType: unknown): void {
  if (memberOf(rawType, "id") === expected.id) {
    return;
  }
  const actualName = memberOf(rawType, "name");
  wrong.push({
    field: "type",
    expected: expected.name,
    actual: actualName === undefined ? null : actualName,
  });
}

function verifyWorkItemAttributes(
  wrong: Mismatch[],
  expected: readonly ResolvedAttribute[],
  rawAttrs: unknown,
): void {
  const list = Array.isArray(rawAttrs) ? rawAttrs : [];
  for (const attr of expected) {
    const found = list.find((item) => memberOf(item, "id") === attr.id);
    const kept = found !== undefined ? memberOf(found, "value") : undefined;
    if (!attr.value) {
      emptyObjectMismatch(wrong, attr.name, kept, "name");
      continue;
    }
    if (found !== undefined && memberOf(kept, "id") === attr.value.id) {
      continue;
    }
    const actualName = memberOf(kept, "name");
    wrong.push({
      field: attr.name,
      expected: attr.value.name,
      actual: actualName === undefined ? null : actualName,
    });
  }
}

export class WorkItemsService {
  private readonly ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.ctx = ctx;
  }

  async list(
    issueId: IssueId,
    opts: ListWorkItemsOptions,
  ): Promise<PageResult<Record<string, unknown>>> {
    const id = parseIssueId(issueId);
    const page = parsePage(opts?.page);
    const requested = parseFields(opts?.fields ?? "");
    const asked = expandWorkItemFields(opts.fields, requested);
    const basePath = `issues/${encodeURIComponent(id)}/timeTracking/workItems`;
    const fieldsParam = formatFields(asked);
    return fetchPageList({
      plural: "workItems",
      page,
      fetchWindow: (w) =>
        this.ctx.transport.readJson({
          path: basePath,
          query: { fields: fieldsParam, $top: w.top, $skip: w.skip },
          expectList: true,
          signal: opts.signal,
        }),
      fetchAllIds: () =>
        this.ctx.transport.readJson({
          path: basePath,
          query: { fields: "id", $top: ALL_RECORDS_WINDOW.top },
          expectList: true,
          signal: opts.signal,
        }),
      mapItem: (decoded, raw) =>
        projectObject(decoded, requested, raw, workItemProjectHooks(decoded)),
    });
  }

  async create(
    issueId: IssueId,
    input: WorkItemInput,
    opts: WriteOptions,
  ): Promise<Record<string, unknown>> {
    const id = parseIssueId(issueId);
    const minutes = parseWorkDurationMinutes(input.durationMinutes);
    const text = input.text ?? "";
    rejectRewritten(WORK_ITEM_TEXT, text);
    const day = input.date !== undefined && input.date !== "" ? parseWorkDate(input.date) : undefined;
    checkAttributes(input.attributes);
    const requested = parseFields(opts?.fields ?? "");
    const expandedRequested = expandWorkItemFields(opts.fields, requested);

    const typeName = input.type !== undefined && input.type !== "" ? input.type : undefined;
    const { targetIssueId, workType, attributes } = await this.resolveSettings(
      id,
      typeName,
      input.attributes ?? [],
      opts.signal,
    );

    const body: Record<string, unknown> = {
      duration: { minutes },
    };
    if (workType) body["type"] = { id: workType.id };
    if (day) body["date"] = day.noon;
    if (text !== "") body["text"] = text;
    if (attributes.length > 0) {
      body["attributes"] = attributes.map((a) => ({
        id: a.id,
        value: a.value ? { id: a.value.id } : null,
      }));
    }

    const verifyFields: RequestedField[] = [
      { name: "id" },
      { name: "duration", children: [{ name: "minutes" }] },
      { name: "date" },
      { name: "text" },
      { name: "issue", children: [{ name: "idReadable" }] },
    ];
    if (workType) {
      verifyFields.push({ name: "type", children: [{ name: "id" }, { name: "name" }] });
    }
    if (attributes.length > 0) {
      verifyFields.push({ name: "attributes", children: attributesRequested() });
    }
    const asked = withFields(expandedRequested, ...verifyFields);

    return this.ctx.transport.writeJson({
      method: "POST",
      path: `issues/${encodeURIComponent(targetIssueId)}/timeTracking/workItems`,
      query: { fields: formatFields(asked) },
      body,
      expectList: false,
      signal: opts.signal,
      verify: (decoded) => {
        const item = decoded.objects[0]!;
        const wrong: Mismatch[] = [];
        verifyWorkItemDuration(wrong, minutes, item["duration"]);
        if (day) verifyWorkItemDate(wrong, day, item["date"]);
        if (text !== "") textMismatch(wrong, "text", text, item["text"]);
        if (workType) verifyWorkItemType(wrong, workType, item["type"]);
        verifyWorkItemAttributes(wrong, attributes, item["attributes"]);
        const owning = memberOf(item["issue"], "idReadable");
        throwIfMismatch(decoded, wrong, {
          issue: typeof owning === "string" ? owning : null,
          id: responseId(decoded, "id"),
        });
      },
      output: (decoded) =>
        projectObject(decoded, requested, decoded.objects[0]!, workItemProjectHooks(decoded)),
    });
  }

  async update(
    issueId: IssueId,
    workItemId: string,
    input: WorkItemUpdate,
    opts: WriteOptions,
  ): Promise<Record<string, unknown>> {
    const id = parseIssueId(issueId);
    const itemId = parseChildId(workItemId, "work item", "the issue");
    const hasChange =
      input.durationMinutes !== undefined ||
      input.date !== undefined ||
      input.text !== undefined ||
      input.type !== undefined ||
      Boolean(input.clearText) ||
      Boolean(input.clearType) ||
      (input.attributes?.length ?? 0) > 0;
    if (!hasChange) {
      throw new YouTrackError("bad_usage", NOTHING_TO_WRITE);
    }
    if (input.clearType && input.type !== undefined) {
      throw new YouTrackError("bad_usage", TYPE_BOTH_WAYS);
    }
    if (input.clearText && input.text !== undefined) {
      throw new YouTrackError("bad_usage", TEXT_BOTH_WAYS);
    }
    if (input.text !== undefined) {
      rejectRewritten(WORK_ITEM_TEXT, input.text);
    }
    const minutes =
      input.durationMinutes !== undefined ? parseWorkDurationMinutes(input.durationMinutes) : undefined;
    const day = input.date !== undefined ? parseWorkDate(input.date) : undefined;
    if (input.type !== undefined && input.type === "") {
      throw new YouTrackError("bad_usage", UNNAMED_WORK_ITEM_TYPE);
    }
    checkAttributes(input.attributes);
    const requested = parseFields(opts?.fields ?? "");
    const expandedRequested = expandWorkItemFields(opts.fields, requested);

    const { targetIssueId, workType, attributes } = await this.resolveSettings(
      id,
      input.type,
      input.attributes ?? [],
      opts.signal,
    );

    const body: Record<string, unknown> = {};
    const verifyFields: RequestedField[] = [];
    if (minutes !== undefined) {
      body["duration"] = { minutes };
      verifyFields.push({ name: "duration", children: [{ name: "minutes" }] });
    }
    if (day !== undefined) {
      body["date"] = day.noon;
      verifyFields.push({ name: "date" });
    }
    if (input.clearText) {
      body["text"] = null;
      verifyFields.push({ name: "text" });
    } else if (input.text !== undefined) {
      body["text"] = input.text;
      verifyFields.push({ name: "text" });
    }
    if (input.clearType) {
      body["type"] = null;
      verifyFields.push({ name: "type", children: [{ name: "name" }] });
    } else if (workType) {
      body["type"] = { id: workType.id };
      verifyFields.push({ name: "type", children: [{ name: "id" }, { name: "name" }] });
    }
    if (attributes.length > 0) {
      body["attributes"] = attributes.map((a) => ({
        id: a.id,
        value: a.value ? { id: a.value.id } : null,
      }));
      verifyFields.push({ name: "attributes", children: attributesRequested() });
    }

    const asked = withFields(expandedRequested, ...verifyFields);
    return this.ctx.transport.writeJson({
      method: "POST",
      path: `issues/${encodeURIComponent(targetIssueId)}/timeTracking/workItems/${encodeURIComponent(itemId)}`,
      query: { fields: formatFields(asked) },
      body,
      expectList: false,
      signal: opts.signal,
      verify: (decoded) => {
        const item = decoded.objects[0]!;
        const wrong: Mismatch[] = [];
        if (minutes !== undefined) verifyWorkItemDuration(wrong, minutes, item["duration"]);
        if (day !== undefined) verifyWorkItemDate(wrong, day, item["date"]);
        if (input.text !== undefined) {
          textMismatch(wrong, "text", input.text, item["text"]);
        } else if (input.clearText) {
          emptyMismatch(wrong, "text", item["text"]);
        }
        if (input.clearType) {
          emptyObjectMismatch(wrong, "type", item["type"], "name");
        } else if (workType) {
          verifyWorkItemType(wrong, workType, item["type"]);
        }
        verifyWorkItemAttributes(wrong, attributes, item["attributes"]);
        throwIfMismatch(decoded, wrong, { issue: targetIssueId, id: itemId });
      },
      output: (decoded) =>
        projectObject(decoded, requested, decoded.objects[0]!, workItemProjectHooks(decoded)),
    });
  }

  async delete(
    issueId: IssueId,
    workItemId: string,
    opts?: RequestOptions,
  ): Promise<DeletedWorkItem> {
    const id = parseIssueId(issueId);
    const itemId = parseChildId(workItemId, "work item", "the issue");
    const decoded = await this.ctx.transport.readJson({
      path: `issues/${encodeURIComponent(id)}/timeTracking/workItems/${encodeURIComponent(itemId)}`,
      query: { fields: "id,issue(idReadable)" },
      expectList: false,
      signal: opts?.signal,
    });
    const obj = decoded.objects[0]!;
    if (obj["id"] !== itemId) {
      throw decodedInvalid(
        decoded,
        `the work item asked for under id ${quote(itemId)} arrived under another id`,
      );
    }
    const holder = obj["issue"];
    if (!isPlainObject(holder)) {
      throw decodedInvalid(
        decoded,
        "the issue the work item hangs from arrived as something other than an object",
      );
    }
    const readable = readReadableIdAt(decoded, holder, "issue", "a deletion");
    await this.ctx.transport.writeEmpty({
      method: "DELETE",
      path: `issues/${encodeURIComponent(readable)}/timeTracking/workItems/${encodeURIComponent(itemId)}`,
      signal: opts?.signal,
    });
    return { id: itemId, issue: { idReadable: readable } };
  }

  private async resolveSettings(
    issueId: string,
    typeName: string | undefined,
    attrWrites: readonly AttributeWrite[],
    signal?: AbortSignal,
  ): Promise<{
    targetIssueId: string;
    workType?: ResolvedWorkType;
    attributes: ResolvedAttribute[];
  }> {
    const withAttributes = attrWrites.length > 0;
    if (typeName === undefined && !withAttributes) {
      return { targetIssueId: issueId, attributes: [] };
    }
    const settingsFields = withAttributes
      ? "workItemTypes(id,name),attributes(id,name,values(id,name))"
      : "workItemTypes(id,name)";
    const decoded = await this.ctx.transport.readJson({
      path: `issues/${encodeURIComponent(issueId)}`,
      query: {
        fields: `idReadable,project(shortName,plugins(timeTrackingSettings(${settingsFields})))`,
      },
      expectList: false,
      signal,
    });
    const readable = readReadableId(decoded, "issue", "a write");
    const tt = this.parseTimeTracking(decoded, withAttributes);

    let workType: ResolvedWorkType | undefined;
    if (typeName !== undefined) {
      const cat: FieldInfo[] = tt.types.map((t) => ({ name: t.name, localizedName: "" }));
      const idx = matchUniqueName(typeName, cat);
      if (idx < 0) {
        throw decodedFault(
          tt.response,
          "unknown_name",
          "the name under unknown is not one type of work the project writes work items against",
          {
            project: tt.project,
            unknown: [{ type: typeName, nearest: nearestFieldNames(typeName, cat) }],
          },
        );
      }
      workType = { id: tt.types[idx]!.id, name: typeName };
    }

    const attributes: ResolvedAttribute[] = [];
    if (withAttributes) {
      const attrCat: FieldInfo[] = tt.attributes.map((a) => ({ name: a.name, localizedName: "" }));
      const unknown: unknown[] = [];
      for (const asked of attrWrites) {
        const idx = matchUniqueName(asked.name, attrCat);
        if (idx < 0) {
          unknown.push({
            attribute: asked.name,
            nearest: nearestFieldNames(asked.name, attrCat),
          });
          continue;
        }
        const attr = tt.attributes[idx]!;
        if (asked.clear) {
          attributes.push({ id: attr.id, name: attr.name });
          continue;
        }
        const valCat: FieldInfo[] = attr.values.map((v) => ({ name: v.name, localizedName: "" }));
        const vIdx = matchUniqueName(asked.value!, valCat);
        if (vIdx < 0) {
          unknown.push({
            attribute: attr.name,
            value: asked.value,
            nearest: nearestFieldNames(asked.value!, valCat),
          });
          continue;
        }
        attributes.push({
          id: attr.id,
          name: attr.name,
          value: { id: attr.values[vIdx]!.id, name: asked.value! },
        });
      }
      if (unknown.length > 0) {
        throw decodedFault(
          tt.response,
          "unknown_name",
          "the names under unknown are not attributes of the work items of the project, or values they take",
          { project: tt.project, unknown },
        );
      }
    }

    return { targetIssueId: readable, workType, attributes };
  }

  private parseTimeTracking(decoded: DecodedResponse, withAttributes: boolean): ProjectTimeTracking {
    const project = decoded.objects[0]!["project"];
    if (!isPlainObject(project)) {
      throw decodedInvalid(decoded, "the project of the issue is not a JSON object");
    }
    const code = project["shortName"];
    if (typeof code !== "string") {
      throw decodedInvalid(decoded, "the short name of the project is not text");
    }
    const plugins = project["plugins"];
    if (!isPlainObject(plugins)) {
      throw decodedInvalid(decoded, "the plugins of the project are not a JSON object");
    }
    const settings = plugins["timeTrackingSettings"];
    if (!isPlainObject(settings)) {
      throw decodedInvalid(decoded, "the time tracking settings of the project are not a JSON object");
    }
    const rawTypes = settings["workItemTypes"];
    if (!Array.isArray(rawTypes)) {
      throw decodedInvalid(decoded, "the types of work of the project are not a JSON array");
    }
    const types: ProjectWorkItemType[] = [];
    for (const item of rawTypes) {
      if (!isPlainObject(item) || typeof item["id"] !== "string" || typeof item["name"] !== "string") {
        throw decodedInvalid(decoded, BROKEN_WORK_ITEM_TYPE);
      }
      types.push({ id: item["id"], name: item["name"] });
    }
    const attributes: ProjectWorkItemAttribute[] = [];
    if (withAttributes) {
      const rawAttrs = settings["attributes"];
      if (!Array.isArray(rawAttrs)) {
        throw decodedInvalid(decoded, "the attributes of work items of the project are not a JSON array");
      }
      for (const item of rawAttrs) {
        const aId = memberOf(item, "id");
        const aName = memberOf(item, "name");
        const rawVals = memberOf(item, "values");
        if (typeof aId !== "string" || typeof aName !== "string" || !Array.isArray(rawVals)) {
          throw decodedInvalid(decoded, BROKEN_ATTRIBUTE);
        }
        const vals: ProjectWorkItemType[] = [];
        for (const v of rawVals) {
          const vId = memberOf(v, "id");
          const vName = memberOf(v, "name");
          if (typeof vId !== "string" || typeof vName !== "string") {
            throw decodedInvalid(decoded, BROKEN_ATTRIBUTE);
          }
          vals.push({ id: vId, name: vName });
        }
        attributes.push({ id: aId, name: aName, values: vals });
      }
    }
    return { project: code, types, attributes, response: decoded };
  }
}
