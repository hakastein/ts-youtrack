import { YouTrackError, quote, type ErrorDetails } from "./errors.js";
import {
  FieldType,
  allValueKeys,
  formatDurationMinutes,
  formatMomentUtc,
  unmodelledTypeMessage,
  type FieldValue,
  type ValueType,
} from "./field-type.js";
import {
  fieldPath,
  formatFieldName,
  formatFields,
  type RequestedField,
} from "./fields-expr.js";
import {
  ALL_RECORDS_WINDOW,
  mayHaveSkippedPastEnd,
  pageWindow,
  type NormalizedPage,
  type PageResult,
  type QueryWindow,
} from "./page.js";
import {
  decodedFault,
  decodedInvalid,
  decodedSent,
  type DecodedResponse,
} from "./transport.js";
import {
  equalFold,
  nearest,
  parseOwner,
  type OwnerKind,
  type Suggestion,
} from "./validation.js";

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function memberOf(value: unknown, key: string): unknown {
  if (!isPlainObject(value)) {
    return undefined;
  }
  return value[key];
}

export function readOptionalText(value: unknown): { text: string; ok: boolean } {
  if (typeof value === "string") {
    return { text: value, ok: true };
  }
  if (value === null || value === undefined) {
    return { text: "", ok: true };
  }
  return { text: "", ok: false };
}

export function parseSafeInt(value: unknown): { value: number; ok: boolean } {
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return { value, ok: true };
  }
  return { value: 0, ok: false };
}

export function readReadableIdAt(
  decoded: DecodedResponse,
  holder: Record<string, unknown>,
  kind: OwnerKind,
  what: string,
): string {
  const raw = holder["idReadable"];
  if (typeof raw !== "string") {
    throw decodedInvalid(
      decoded,
      `the readable id of the ${kind} arrived as something other than a string`,
    );
  }
  try {
    const parsed = parseOwner(raw);
    if (parsed.kind !== kind) {
      throw new Error("wrong kind");
    }
    return parsed.id;
  } catch {
    throw decodedInvalid(
      decoded,
      `the ${kind} arrived with ${quote(raw)} for a readable id, and ${what} is addressed by the readable id the server gave`,
    );
  }
}

export function readReadableId(
  decoded: DecodedResponse,
  kind: OwnerKind,
  what: string,
): string {
  return readReadableIdAt(decoded, decoded.objects[0]!, kind, what);
}

export function responseId(decoded: DecodedResponse, key: string): string | null {
  const val = decoded.objects[0]?.[key];
  return typeof val === "string" ? val : null;
}

// ---------------------------------------------------------------------------
// Mismatch verification
// ---------------------------------------------------------------------------

export interface Mismatch {
  readonly field: string;
  readonly expected: unknown;
  readonly actual: unknown;
}

export function textMismatch(
  wrong: Mismatch[],
  field: string,
  sent: string,
  actual: unknown,
): void {
  if (typeof actual === "string" && actual === sent) {
    return;
  }
  wrong.push({ field, expected: sent, actual: actual === undefined ? null : actual });
}

export function emptyMismatch(wrong: Mismatch[], field: string, actual: unknown): void {
  if (actual === null || actual === undefined) {
    return;
  }
  wrong.push({ field, expected: null, actual });
}

export function emptyObjectMismatch(
  wrong: Mismatch[],
  field: string,
  actual: unknown,
  shownBy: string,
): void {
  if (actual === null || actual === undefined) {
    return;
  }
  const shown = memberOf(actual, shownBy);
  wrong.push({ field, expected: null, actual: shown === undefined ? null : shown });
}

export function throwIfMismatch(
  decoded: DecodedResponse,
  wrong: readonly Mismatch[],
  identity: ErrorDetails = {},
): void {
  if (wrong.length === 0) {
    return;
  }
  throw decodedFault(
    decoded,
    "upstream_invalid",
    "the write went through and the values under mismatch came back as something other than what was written",
    {
      ...identity,
      mismatch: wrong.map((m) => ({
        field: m.field,
        expected: m.expected,
        actual: m.actual,
      })),
    },
  );
}

// ---------------------------------------------------------------------------
// Instance URLs, instants, durations
// ---------------------------------------------------------------------------

const INSTANCE_URL_KEYS = new Set(["url", "thumbnailURL", "avatarUrl", "iconUrl"]);
const TIMESTAMP_KEYS = new Set(["created", "updated", "resolved", "timestamp", "date"]);

function isAbsoluteRelativePath(text: string): boolean {
  if (!text.startsWith("/") || text.startsWith("//")) {
    return false;
  }
  // Reject scheme prefixes or backslashes
  return !text.includes("\\");
}

export function resolveInstanceUrlField(
  decoded: DecodedResponse,
  atPath: string,
  value: unknown,
): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string" || !isAbsoluteRelativePath(value)) {
    throw decodedFault(
      decoded,
      "upstream_invalid",
      `${atPath} is an address of the instance, and what arrived for it is no absolute path`,
      { field: atPath, upstream_value: value },
    );
  }
  return new URL(value, decoded.address).toString();
}

export function formatDurationNode(decoded: DecodedResponse, value: unknown): string {
  if (!isPlainObject(value)) {
    throw decodedInvalid(decoded, "a duration arrived as something other than a JSON object");
  }
  if (!("minutes" in value)) {
    throw decodedInvalid(
      decoded,
      "a duration arrived without the minutes it holds, which is what says how long it is",
    );
  }
  const mins = parseSafeInt(value["minutes"]);
  if (!mins.ok) {
    throw decodedInvalid(decoded, "the minutes of a duration are no whole number of them");
  }
  return formatDurationMinutes(mins.value);
}

export function formatInstantNode(decoded: DecodedResponse, key: string, value: unknown): string {
  const ms = parseSafeInt(value);
  if (!ms.ok) {
    throw decodedInvalid(
      decoded,
      `${key} is a time, and what arrived for it is no whole number of milliseconds since the epoch`,
    );
  }
  return formatMomentUtc(ms.value);
}

export interface ProjectHooks {
  readonly onField?: (
    field: RequestedField,
    value: unknown,
    parents: readonly string[],
  ) => unknown | typeof USE_DEFAULT;
}

export const USE_DEFAULT = Symbol("USE_DEFAULT");

/**
 * Projects a raw JSON object returned by YouTrack into a clean plain object
 * matching the caller's `requested` fields expression order and normalizing
 * timestamps, durations, and instance-relative URLs.
 */
export function projectObject(
  decoded: DecodedResponse,
  requested: readonly RequestedField[],
  obj: Record<string, unknown>,
  hooks?: ProjectHooks,
  parents: readonly string[] = [],
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const field of requested) {
    if (!(field.name in obj)) {
      continue;
    }
    const raw = obj[field.name];
    result[field.name] = projectFieldValue(decoded, field, raw, hooks, parents);
  }
  return result;
}

function projectFieldValue(
  decoded: DecodedResponse,
  field: RequestedField,
  value: unknown,
  hooks?: ProjectHooks,
  parents: readonly string[] = [],
): unknown {
  if (hooks?.onField) {
    const custom = hooks.onField(field, value, parents);
    if (custom !== USE_DEFAULT) {
      return custom;
    }
  }
  if (INSTANCE_URL_KEYS.has(field.name)) {
    return resolveInstanceUrlField(decoded, fieldPath(parents, field.name), value);
  }
  if (value === null || value === undefined) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.map((item) => projectSingleValue(decoded, field, item, hooks, parents));
  }
  return projectSingleValue(decoded, field, value, hooks, parents);
}

function projectSingleValue(
  decoded: DecodedResponse,
  field: RequestedField,
  value: unknown,
  hooks?: ProjectHooks,
  parents: readonly string[] = [],
): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (field.name === "duration" && isPlainObject(value) && "minutes" in value) {
    return formatDurationNode(decoded, value);
  }
  if (TIMESTAMP_KEYS.has(field.name) && typeof value === "number") {
    return formatInstantNode(decoded, field.name, value);
  }
  if (isPlainObject(value)) {
    if (field.children !== undefined) {
      return projectObject(decoded, field.children, value, hooks, [...parents, field.name]);
    }
    return value;
  }
  return value;
}

// ---------------------------------------------------------------------------
// Pagination helper
// ---------------------------------------------------------------------------

export function checkMoreThanAsked(
  decoded: DecodedResponse,
  plural: string,
  limit: number,
  top: number,
): void {
  if (decoded.objects.length > top) {
    throw decodedFault(decoded, "upstream_invalid", `more ${plural} arrived than were asked for`, {
      limit,
      returned: decoded.objects.length,
    });
  }
}

export async function fetchPageList<T>(options: {
  plural: string;
  page: NormalizedPage;
  fetchWindow: (w: QueryWindow) => Promise<DecodedResponse>;
  mapItem: (decoded: DecodedResponse, raw: Record<string, unknown>) => T;
  countTotal?: () => Promise<number | null>;
  fetchAllIds?: () => Promise<DecodedResponse>;
}): Promise<PageResult<T>> {
  const { plural, page, fetchWindow, mapItem } = options;
  const decoded = await fetchWindow(pageWindow(page));
  checkMoreThanAsked(decoded, plural, page.limit, page.limit);

  const items = decoded.objects.map((raw) => mapItem(decoded, raw));
  const returned = items.length;
  let total: number | null = page.skip + returned;

  const pageIsFull = returned === page.limit;
  if (pageIsFull || mayHaveSkippedPastEnd(page, returned)) {
    if (options.countTotal) {
      total = await options.countTotal();
    } else if (options.fetchAllIds) {
      const all = await options.fetchAllIds();
      total = all.objects.length;
    } else {
      total = null;
    }
    if (total !== null && returned > 0 && total < page.skip + returned) {
      throw decodedFault(
        decoded,
        "upstream_failed",
        `fewer ${plural} were counted than arrived: they changed between the requests`,
        { total, returned },
      );
    }
  }

  const truncated = total === null ? null : total > page.skip + returned;
  return { items, total, returned, truncated };
}

export { ALL_RECORDS_WINDOW };

// ---------------------------------------------------------------------------
// Custom field metadata & name resolution
// ---------------------------------------------------------------------------

export interface FieldInfo {
  readonly name: string;
  readonly localizedName: string;
  readonly kind?: FieldType;
}

export function findFieldMatches(name: string, catalogue: readonly FieldInfo[]): number[] {
  const byName: number[] = [];
  const byTranslation: number[] = [];
  for (let i = 0; i < catalogue.length; i++) {
    const f = catalogue[i]!;
    if (equalFold(name, f.name)) {
      byName.push(i);
    } else if (f.localizedName !== "" && equalFold(name, f.localizedName)) {
      byTranslation.push(i);
    }
  }
  return byName.length > 0 ? byName : byTranslation;
}

export function canonicalNames(catalogue: readonly FieldInfo[]): string[] {
  return catalogue.map((f) => f.name).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function nearestFieldNames(asked: string, catalogue: readonly FieldInfo[]): string[] {
  const among: Suggestion[] = catalogue.map((f) => ({
    name: f.name,
    ...(f.localizedName !== "" ? { also: [f.localizedName] } : {}),
  }));
  return nearest(asked, among, canonicalNames(catalogue));
}

export function matchUniqueName(name: string, catalogue: readonly FieldInfo[]): number {
  let places = findFieldMatches(name, catalogue);
  if (places.length > 1) {
    places = places.filter((idx) => catalogue[idx]!.name === name);
  }
  return places.length === 1 ? places[0]! : -1;
}

export class FieldNameResolver {
  private readonly catalogue: readonly FieldInfo[];
  private readonly reported = new Set<string>();
  readonly unknown: Array<{ field: string; nearest: string[] }> = [];
  readonly ambiguous: Array<{ field: string; candidates: string[] }> = [];

  constructor(catalogue: readonly FieldInfo[]) {
    this.catalogue = catalogue;
  }

  place(name: string, written = name): number {
    const places = findFieldMatches(name, this.catalogue);
    if (places.length === 1) {
      return places[0]!;
    }
    if (!this.reported.has(written)) {
      this.reported.add(written);
      if (places.length === 0) {
        this.unknown.push({
          field: written,
          nearest: nearestFieldNames(name, this.catalogue),
        });
      } else {
        const matched = places.map((i) => this.catalogue[i]!);
        this.ambiguous.push({
          field: written,
          candidates: canonicalNames(matched),
        });
      }
    }
    return -1;
  }

  resolveRequestedFields(asked: readonly RequestedField[]): RequestedField[] {
    const resolved: RequestedField[] = [];
    const seen = new Set<string>();
    for (const item of asked) {
      const written = fieldPath(["customFields"], formatFieldName(item));
      const idx = this.place(item.name, written);
      if (idx >= 0) {
        const canonical = this.catalogue[idx]!.name;
        if (!seen.has(canonical)) {
          seen.add(canonical);
          resolved.push({ name: canonical, fromCaller: true });
        }
      }
    }
    return resolved;
  }

  get isResolved(): boolean {
    return this.unknown.length === 0 && this.ambiguous.length === 0;
  }

  buildError(
    requestStr: string | undefined,
    againstKey: string,
    againstValue: string,
    amongLabel: string,
  ): YouTrackError | null {
    if (this.isResolved) {
      return null;
    }
    let message = `the names under unknown are not custom fields of ${amongLabel}`;
    if (this.unknown.length === 0) {
      message = `the names under ambiguous are the names of more than one custom field of ${amongLabel} each`;
    } else if (this.ambiguous.length > 0) {
      message += ", and each name under ambiguous is the name of more than one";
    }
    const details: ErrorDetails = {};
    if (requestStr) {
      details["request"] = requestStr;
    }
    details[againstKey] = againstValue;
    if (this.unknown.length > 0) {
      details["unknown"] = this.unknown;
    }
    if (this.ambiguous.length > 0) {
      details["ambiguous"] = this.ambiguous;
    }
    return new YouTrackError("unknown_name", message, { details });
  }
}

// ---------------------------------------------------------------------------
// Custom fields parsing on issues
// ---------------------------------------------------------------------------

export function fieldTypeRequested(): RequestedField {
  return { name: "fieldType", children: [{ name: "valueType" }, { name: "isMultiValue" }] };
}

export function fieldInfoRequested(): RequestedField {
  return {
    name: "field",
    children: [{ name: "name" }, { name: "localizedName" }, fieldTypeRequested()],
  };
}

export function customFieldsRequested(translated: boolean, includeValueMeta = false): RequestedField[] {
  const valueChildren: RequestedField[] = allValueKeys().map((k) => ({ name: k }));
  if (includeValueMeta) {
    valueChildren.push({ name: "id" }, { name: "localizedName" });
  }
  const fieldChildren: RequestedField[] = [fieldTypeRequested()];
  if (translated) {
    fieldChildren.push({ name: "localizedName" });
  }
  return [
    { name: "name" },
    { name: "value", children: valueChildren },
    {
      name: "projectCustomField",
      children: [
        { name: "id" },
        { name: "ordinal" },
        { name: "field", children: fieldChildren },
      ],
    },
  ];
}

export function readFieldTypeObj(field: unknown): { type: FieldType; ok: boolean } {
  const kindObj = memberOf(field, "fieldType");
  const vt = memberOf(kindObj, "valueType");
  const multi = memberOf(kindObj, "isMultiValue");
  if (typeof vt !== "string" || typeof multi !== "boolean") {
    return { type: new FieldType("", false), ok: false };
  }
  return { type: new FieldType(vt as ValueType, multi), ok: true };
}

export function readFieldNamesObj(field: unknown): { name: string; localizedName: string; ok: boolean } {
  const name = memberOf(field, "name");
  const loc = readOptionalText(memberOf(field, "localizedName"));
  if (typeof name !== "string" || !loc.ok) {
    return { name: "", localizedName: "", ok: false };
  }
  return { name, localizedName: loc.text, ok: true };
}

export function readFieldInfoObj(obj: unknown): {
  name: string;
  localizedName: string;
  type: FieldType;
  ok: boolean;
} {
  const field = memberOf(obj, "field");
  const names = readFieldNamesObj(field);
  const ft = readFieldTypeObj(field);
  return {
    name: names.name,
    localizedName: names.localizedName,
    type: ft.type,
    ok: names.ok && ft.ok,
  };
}

export interface ParsedIssueCustomField {
  readonly name: string;
  readonly localizedName: string;
  readonly type: FieldType;
  readonly value: unknown;
  readonly ordinal: number;
  readonly binding: string;
}

function bindingNumbers(id: string): [number, number] | null {
  const dash = id.indexOf("-");
  if (dash < 0) {
    return null;
  }
  const aStr = id.slice(0, dash);
  const bStr = id.slice(dash + 1);
  if (!/^\d+$/.test(aStr) || !/^\d+$/.test(bStr)) {
    return null;
  }
  return [Number(aStr), Number(bStr)];
}

export function compareIssueCustomFields(
  a: ParsedIssueCustomField,
  b: ParsedIssueCustomField,
): number {
  if (a.ordinal !== b.ordinal) {
    return a.ordinal - b.ordinal;
  }
  const an = bindingNumbers(a.binding);
  const bn = bindingNumbers(b.binding);
  if (an && bn) {
    return an[0] - bn[0] || an[1] - bn[1];
  }
  return a.binding < b.binding ? -1 : a.binding > b.binding ? 1 : 0;
}

export function readIssueCustomFields(
  decoded: DecodedResponse,
  raw: unknown,
): ParsedIssueCustomField[] {
  if (!Array.isArray(raw)) {
    throw decodedInvalid(
      decoded,
      "the custom fields of the issue arrived as something other than an array",
    );
  }
  const fields: ParsedIssueCustomField[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isPlainObject(item)) {
      throw decodedInvalid(decoded, "a custom field of the issue is not a JSON object");
    }
    const name = item["name"];
    if (typeof name !== "string") {
      throw decodedInvalid(decoded, "the name of a custom field of the issue is not text");
    }
    const place = item["projectCustomField"];
    const binding = memberOf(place, "id");
    const fieldObj = memberOf(place, "field");
    const ft = readFieldTypeObj(fieldObj);
    const loc = readOptionalText(memberOf(fieldObj, "localizedName"));
    if (typeof binding !== "string" || !ft.ok || !loc.ok) {
      throw decodedInvalid(
        decoded,
        `the project's field the custom field ${quote(name)} stands for is not of the shape the specification gives it`,
      );
    }
    const ord = parseSafeInt(memberOf(place, "ordinal"));
    if (!ord.ok) {
      throw decodedInvalid(
        decoded,
        `the place of the custom field ${quote(name)} among the fields of the project is no whole number`,
      );
    }
    if (!ft.type.known()) {
      throw decodedInvalid(decoded, unmodelledTypeMessage(ft.type));
    }
    if (seen.has(name)) {
      throw decodedInvalid(
        decoded,
        `two custom fields of the issue are named ${quote(name)}`,
      );
    }
    seen.add(name);
    fields.push({
      name,
      localizedName: loc.text,
      type: ft.type,
      value: item["value"],
      ordinal: ord.value,
      binding,
    });
  }
  return fields;
}

export function extractCustomFieldValues(
  decoded: DecodedResponse,
  f: ParsedIssueCustomField,
): { values: FieldValue[]; rawItems: unknown[] } {
  let rawList: unknown[];
  if (f.value === null || f.value === undefined) {
    return { values: [], rawItems: [] };
  }
  if (Array.isArray(f.value)) {
    if (!f.type.multi) {
      throw decodedInvalid(
        decoded,
        `the custom field ${quote(f.name)} holds one value by its type and arrived as a list`,
      );
    }
    rawList = f.value;
  } else {
    if (f.type.multi) {
      throw decodedInvalid(
        decoded,
        `the custom field ${quote(f.name)} holds more than one value by its type and arrived as something other than a list`,
      );
    }
    rawList = [f.value];
  }
  const values: FieldValue[] = [];
  const rawItems: unknown[] = [];
  for (const item of rawList) {
    const res = f.type.readRaw(item);
    if (res.reason !== undefined) {
      throw decodedInvalid(decoded, `custom field ${quote(f.name)}: ${res.reason}`);
    }
    if (res.present && res.value) {
      values.push(res.value);
      rawItems.push(item);
    }
  }
  return { values, rawItems };
}

export function formatCustomFieldProjectedValue(
  decoded: DecodedResponse,
  f: ParsedIssueCustomField,
): { value: unknown; present: boolean } {
  const { values, rawItems } = extractCustomFieldValues(decoded, f);
  if (values.length === 0) {
    return { value: f.type.multi ? [] : null, present: false };
  }
  const mapped = values.map((v, idx) => {
    const raw = rawItems[idx];
    if (
      typeof raw === "number" &&
      (f.type.valueType === "integer" || f.type.valueType === "float")
    ) {
      return raw;
    }
    return v.text;
  });
  return {
    value: f.type.multi ? mapped : mapped[0],
    present: true,
  };
}

export function projectCustomFields(
  decoded: DecodedResponse,
  asked: RequestedField,
  raw: unknown,
): Record<string, unknown> {
  const fields = readIssueCustomFields(decoded, raw);
  const out: Record<string, unknown> = {};
  if (asked.children === undefined) {
    const sorted = [...fields].sort(compareIssueCustomFields);
    for (const f of sorted) {
      const formatted = formatCustomFieldProjectedValue(decoded, f);
      if (formatted.present) {
        out[f.name] = formatted.value;
      }
    }
    return out;
  }
  const infos: FieldInfo[] = fields.map((f) => ({
    name: f.name,
    localizedName: f.localizedName,
    kind: f.type,
  }));
  for (const child of asked.children) {
    const matches = findFieldMatches(child.name, infos);
    if (matches.length === 0) {
      continue;
    }
    const f = fields[matches[0]!]!;
    const formatted = formatCustomFieldProjectedValue(decoded, f);
    out[f.name] = formatted.value;
  }
  return out;
}

export function formatFieldsForError(requested: readonly RequestedField[]): string {
  return formatFields(requested);
}

export { decodedSent };
