import type { ProjectField } from "../cache.js";
import { YouTrackError, quote, type Warning } from "../errors.js";
import { FieldType, unmodelledTypeMessage, type FieldValue } from "../field-type.js";
import {
  cloneFields,
  fieldPath,
  findFieldPath,
  formatFields,
  parseFields,
  withFields,
  type RequestedField,
} from "../fields-expr.js";
import {
  FieldNameResolver,
  USE_DEFAULT,
  compareIssueCustomFields,
  customFieldsRequested,
  emptyMismatch,
  extractCustomFieldValues,
  fetchPageList,
  fieldInfoRequested,
  findFieldMatches,
  isPlainObject,
  memberOf,
  parseSafeInt,
  projectCustomFields,
  projectObject,
  readIssueCustomFields,
  readOptionalText,
  readReadableId,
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
  decodedSent,
  type DecodedResponse,
  type RequestOptions,
} from "../transport.js";
import {
  DESCRIPTION_REWRITES,
  LINE_BREAK_REWRITES,
  STRING_FIELD_REWRITES,
  equalFold,
  parseIssueId,
  parseProjectCode,
  rejectReplaced,
  rejectRewritten,
  type IssueId,
} from "../validation.js";
import {
  checkCommentsSelection,
  extractSelectedComments,
  mergeCommentsField,
  type CommentsSelection,
  type WriteOptions,
} from "./comments.js";
import type { ServiceContext } from "./context.js";
import { readProjectFieldItem, type FieldsService } from "./fields.js";
import {
  extractIssueLinkObjects,
  extractLinkEnd,
  extractLinkTargets,
  linkRequestFields,
  projectLinksBlock,
  type LinkDirection,
} from "./links.js";
import { rejectStarTags, type HungTag } from "./star.js";
import {
  attachHungTagsDetail,
  rejectNoTagName,
  resolveTagsToHang,
  type TagRef,
} from "./tags.js";

export interface ProjectRef {
  readonly id: string;
  readonly shortName: string;
  readonly name: string;
}

export interface IssueField {
  readonly name: string;
  readonly localizedName: string;
  readonly type: FieldType;
  readonly values: FieldValue[];
}

export interface LinkTypeInfo {
  readonly name: string;
  readonly sourceToTarget: string;
  readonly targetToSource: string;
}

export interface IssueRef {
  readonly id: string;
  readonly idReadable: string;
}

export interface IssueLink {
  readonly direction: LinkDirection;
  readonly type: LinkTypeInfo;
  readonly issues: IssueRef[];
}

/**
 * Strongly typed Issue returned by `issues.get()` and `issues.writeFields()`.
 */
export interface Issue {
  readonly id: string;
  readonly idReadable: string;
  readonly summary: string;
  readonly description: string;
  readonly project: ProjectRef;
  readonly fields: IssueField[];
  readonly links: IssueLink[];
}

export interface FieldWrite {
  readonly name: string;
  readonly values?: readonly string[];
  readonly clear?: boolean;
}

export interface ShowIssueOptions extends RequestOptions {
  readonly fields: string;
  readonly comments?: CommentsSelection;
}

export interface ListIssuesOptions extends RequestOptions {
  readonly fields: string;
  readonly page?: Page;
  /**
   * Called before searching when YouTrack interprets parts of `query` as free text
   * rather than structured search conditions.
   */
  readonly onWarning?: (warning: Warning) => void;
}

export interface IssueInput {
  readonly summary: string;
  readonly description?: string;
  readonly fields?: readonly FieldWrite[];
  readonly tags?: readonly TagRef[];
  readonly star?: boolean;
}

export interface IssueUpdate {
  readonly summary?: string;
  readonly description?: string;
  readonly clearDescription?: boolean;
  readonly fields?: readonly FieldWrite[];
  readonly star?: boolean;
}

/**
 * Looks up a custom field on a typed `Issue` by `name`, then by `localizedName` (case-insensitive).
 */
export function findIssueField(issue: Issue, name: string): IssueField | undefined {
  const infos: FieldInfo[] = issue.fields.map((f) => ({
    name: f.name,
    localizedName: f.localizedName,
    kind: f.type,
  }));
  const matches = findFieldMatches(name, infos);
  return matches.length > 0 ? issue.fields[matches[0]!] : undefined;
}

/**
 * Returns the textual value keys of an `IssueField`.
 */
export function fieldTexts(field: IssueField): string[] {
  return field.values.map((v) => v.text);
}

const STILL_COUNTING = -1;
const FREE_TEXT_STYLE = "text";
const FREE_TEXT_MESSAGE =
  "part of the search names no field of the instance and is looked for as text";
const FIELD_BASED_CONDITION = "FieldBasedCondition";

const SUMMARY_EMPTY = "is empty, and YouTrack files no issue without a title";
const DESCRIPTION_EMPTY =
  "is empty, and YouTrack keeps an empty description as none: an update empties the " +
  "description outright when it is asked to, and leaves a description it is not given as the issue holds it";
const NOTHING_TO_WRITE =
  "the call writes nothing into the issue: an update names at least one part to write, and a " +
  "part it does not name is left as the issue holds it";
const NO_FIELD_TO_WRITE =
  "the call writes no custom field into the issue, and a write of the fields names at least one";
const DESCRIPTION_BOTH_WAYS = "the call both writes the description of the issue and empties it";
const MISSING_MESSAGE =
  "the custom fields under missing are required by the project and the call fills none of them";
const EMPTIED_MESSAGE =
  "the custom fields under missing are required by the project and the call empties them";
const INVALID_MESSAGE =
  "the values under invalid are not values the fields they name can be given, and nothing was sent";
const HIDDEN_MESSAGE =
  "the custom fields under invalid do not stand on the issue the call would file, and nothing was sent";
const SET_AND_CLEARED_MESSAGE =
  "the call writes a value into the custom field and empties it both, and one write leaves it one way";
const BROKEN_LINK_SLOT = "a link of the issue is not of the shape the specification gives it";
const BROKEN_FIELD_INFO =
  "the name or the type of a custom field is not of the shape the specification gives it";
const BROKEN_PROJECT = "the id or the short name of the project is not text";
const BROKEN_ISSUE_FIELD = "the name or the class of a custom field of the issue is not text";

const LINK_BLOCK_KEYS = new Set(["links", "parent", "subtasks"]);

interface FieldCondition {
  readonly kind: string;
  readonly controls: string;
  readonly values: string[];
  readonly showForNullValue: boolean;
}

interface WriteProjectField extends ProjectField {
  readonly defaults: string[];
  readonly condition: FieldCondition;
}

interface ProjectWriteMetadata {
  readonly id: string;
  readonly code: string;
  readonly fields: WriteProjectField[];
  readonly response: DecodedResponse;
}

interface ResolvedFieldWrite {
  readonly field: WriteProjectField;
  readonly className: string;
  readonly values: string[];
  readonly sent: unknown[];
  readonly sentKeys: string[];
  readonly cleared: boolean;
}

interface ParsedIssueWriteInput {
  readonly summary?: string;
  readonly description?: string;
  readonly clearsDescription: boolean;
  readonly named: Array<{ name: string; value: string }>;
  readonly cleared: string[];
  readonly tags: readonly TagRef[];
  readonly star?: boolean;
}

function rejectIssueCommentsField(expression: string, requested: readonly RequestedField[]): void {
  const path = findFieldPath("comments", requested);
  if (path !== null) {
    throw new YouTrackError(
      "bad_usage",
      `fields ${quote(expression)}: ${path} holds the comments of an issue, which come a record at a time in a list of its comments, and with the issue itself in a read of it that asks for them`,
    );
  }
}

function rejectIssueLinkSubfields(expression: string, requested: readonly RequestedField[]): void {
  const walk = (fields: readonly RequestedField[], parents: readonly string[]): void => {
    for (const f of fields) {
      if (LINK_BLOCK_KEYS.has(f.name) && f.children !== undefined) {
        for (const child of f.children) {
          if (child.name !== "issues") {
            throw new YouTrackError(
              "bad_usage",
              `fields ${quote(expression)}: ${fieldPath(parents, f.name)} is printed as the phrase each link goes by against the issues it holds, so issues is the only name that stands under it`,
            );
          }
        }
      }
      if (f.children !== undefined && f.name !== "customFields") {
        walk(f.children, [...parents, f.name]);
      }
    }
  };
  walk(requested, []);
}

function targetOutputFieldsOfLink(field: RequestedField): RequestedField[] {
  const issuesChild = field.children?.find((c) => c.name === "issues");
  if (issuesChild?.children !== undefined) {
    return cloneFields(issuesChild.children) ?? [{ name: "idReadable" }];
  }
  return [{ name: "idReadable" }];
}

function expandIssueBlocks(requested: RequestedField[]): void {
  const walk = (fields: RequestedField[]): void => {
    for (const f of fields) {
      if (f.name === "customFields") {
        f.children = customFieldsRequested(false);
      } else if (LINK_BLOCK_KEYS.has(f.name)) {
        const target = targetOutputFieldsOfLink(f);
        f.children = linkRequestFields(target);
      } else if (f.children !== undefined) {
        walk(f.children);
      }
    }
  };
  walk(requested);
}

function countCustomFieldBlocks(requested: readonly RequestedField[]): number {
  let count = 0;
  const walk = (fields: readonly RequestedField[]): void => {
    for (const f of fields) {
      if (f.name === "customFields") {
        count++;
      } else if (f.children !== undefined) {
        walk(f.children);
      }
    }
  };
  walk(requested);
  return count;
}

function customFieldsQueryFilter(requested: readonly RequestedField[]): string[] | undefined {
  const own = requested.find((f) => f.name === "customFields" && !f.quoted);
  if (!own || own.children === undefined) {
    return undefined;
  }
  if (countCustomFieldBlocks(requested) > 1) {
    return undefined;
  }
  return own.children.map((c) => c.name);
}

function issueProjectHooks(decoded: DecodedResponse): ProjectHooks {
  return {
    onField: (field, value) => {
      if (field.name === "customFields") {
        return projectCustomFields(decoded, field, value);
      }
      if (LINK_BLOCK_KEYS.has(field.name)) {
        if (value === null || value === undefined) {
          return null;
        }
        const { links } = projectLinksBlock(decoded, targetOutputFieldsOfLink(field), value);
        return links;
      }
      return USE_DEFAULT;
    },
  };
}

function issueRecordFields(): RequestedField[] {
  return [
    { name: "id" },
    { name: "idReadable" },
    { name: "summary" },
    { name: "description" },
    { name: "project", children: [{ name: "id" }, { name: "shortName" }, { name: "name" }] },
    { name: "customFields", children: customFieldsRequested(true, true) },
    {
      name: "links",
      children: [
        { name: "direction" },
        {
          name: "linkType",
          children: [
            { name: "name" },
            { name: "sourceToTarget" },
            { name: "targetToSource" },
          ],
        },
        { name: "issues", children: [{ name: "id" }, { name: "idReadable" }] },
      ],
    },
  ];
}

function readTypedIssue(decoded: DecodedResponse): Issue {
  const obj = decoded.objects[0]!;
  const id = obj["id"];
  const idReadable = obj["idReadable"];
  const summary = obj["summary"];
  if (typeof id !== "string" || typeof idReadable !== "string" || typeof summary !== "string") {
    throw decodedInvalid(decoded, "the id, the readable id or the summary of the issue is not text");
  }
  const desc = readOptionalText(obj["description"]);
  if (!desc.ok) {
    throw decodedInvalid(decoded, "the description of the issue is neither text nor null");
  }
  const projRaw = obj["project"];
  if (
    !isPlainObject(projRaw) ||
    typeof projRaw["id"] !== "string" ||
    typeof projRaw["shortName"] !== "string" ||
    typeof projRaw["name"] !== "string"
  ) {
    throw decodedInvalid(
      decoded,
      "the project of the issue is not of the shape the specification gives it",
    );
  }
  const project: ProjectRef = {
    id: projRaw["id"],
    shortName: projRaw["shortName"],
    name: projRaw["name"],
  };

  const parsedFields = readIssueCustomFields(decoded, obj["customFields"]);
  parsedFields.sort(compareIssueCustomFields);
  const fields: IssueField[] = parsedFields.map((pf) => {
    const { values } = extractCustomFieldValues(decoded, pf);
    return {
      name: pf.name,
      localizedName: pf.localizedName,
      type: pf.type,
      values,
    };
  });

  const links: IssueLink[] = [];
  const rawLinks = obj["links"];
  if (rawLinks !== null && rawLinks !== undefined) {
    if (!Array.isArray(rawLinks)) {
      throw decodedInvalid(decoded, "the links of the issue are neither a JSON array nor null");
    }
    const slots = extractIssueLinkObjects(decoded, rawLinks);
    for (const slot of slots) {
      const { direction, linkType } = extractLinkEnd(decoded, slot);
      const typeName = linkType["name"];
      const forward = readOptionalText(linkType["sourceToTarget"]);
      const backward = readOptionalText(linkType["targetToSource"]);
      if (typeof typeName !== "string" || !forward.ok || !backward.ok) {
        throw decodedInvalid(decoded, BROKEN_LINK_SLOT);
      }
      const targets = extractLinkTargets(decoded, slot);
      const issues: IssueRef[] = [];
      for (const t of targets) {
        if (typeof t["id"] !== "string" || typeof t["idReadable"] !== "string") {
          throw decodedInvalid(decoded, BROKEN_LINK_SLOT);
        }
        issues.push({ id: t["id"], idReadable: t["idReadable"] });
      }
      links.push({
        direction: direction as LinkDirection,
        type: {
          name: typeName,
          sourceToTarget: forward.text,
          targetToSource: backward.text,
        },
        issues,
      });
    }
  }

  return {
    id,
    idReadable,
    summary,
    description: desc.text,
    project,
    fields,
    links,
  };
}

function writeMetadataFields(): RequestedField[] {
  return [
    { name: "id" },
    { name: "shortName" },
    {
      name: "customFields",
      children: [
        { name: "id" },
        { name: "canBeEmpty" },
        { name: "defaultValues", children: [{ name: "name" }] },
        {
          name: "condition",
          children: [
            { name: "$type" },
            { name: "showForNullValue" },
            { name: "field", children: [{ name: "id" }] },
            { name: "values", children: [{ name: "name" }] },
          ],
        },
        fieldInfoRequested(),
      ],
    },
  ];
}

function readValueNames(raw: unknown): { names: string[]; ok: boolean } {
  if (raw === null || raw === undefined) {
    return { names: [], ok: true };
  }
  if (!Array.isArray(raw)) {
    return { names: [], ok: false };
  }
  const names: string[] = [];
  for (const item of raw) {
    if (!isPlainObject(item) || typeof item["name"] !== "string") {
      return { names: [], ok: false };
    }
    names.push(item["name"]);
  }
  return { names, ok: true };
}

function readCondition(raw: unknown): { condition: FieldCondition; ok: boolean } {
  const empty: FieldCondition = { kind: "", controls: "", values: [], showForNullValue: false };
  if (raw === null || raw === undefined) {
    return { condition: empty, ok: true };
  }
  if (!isPlainObject(raw) || typeof raw["$type"] !== "string") {
    return { condition: empty, ok: false };
  }
  const kind = raw["$type"];
  if (kind !== FIELD_BASED_CONDITION) {
    return { condition: { ...empty, kind }, ok: true };
  }
  const showForNullValue = raw["showForNullValue"];
  const vals = readValueNames(raw["values"]);
  if (typeof showForNullValue !== "boolean" || !vals.ok) {
    return { condition: empty, ok: false };
  }
  let controls = "";
  const watched = raw["field"];
  if (watched !== null && watched !== undefined) {
    if (!isPlainObject(watched) || typeof watched["id"] !== "string") {
      return { condition: empty, ok: false };
    }
    controls = watched["id"];
  }
  return {
    condition: { kind, controls, values: vals.names, showForNullValue },
    ok: true,
  };
}

function readWriteMetadata(
  decoded: DecodedResponse,
  projectObj: Record<string, unknown>,
): ProjectWriteMetadata {
  const id = projectObj["id"];
  const code = projectObj["shortName"];
  if (typeof id !== "string" || typeof code !== "string") {
    throw decodedInvalid(decoded, BROKEN_PROJECT);
  }
  const rawFields = projectObj["customFields"];
  if (!Array.isArray(rawFields)) {
    throw decodedInvalid(decoded, "the custom fields of the project are not a JSON array");
  }
  const fields: WriteProjectField[] = [];
  for (const item of rawFields) {
    const parsed = readProjectFieldItem(item);
    if (parsed.reason !== undefined) {
      throw decodedInvalid(decoded, parsed.reason);
    }
    const defaults = readValueNames(memberOf(item, "defaultValues"));
    const cond = readCondition(memberOf(item, "condition"));
    if (!defaults.ok || !cond.ok) {
      throw decodedInvalid(decoded, BROKEN_FIELD_INFO);
    }
    fields.push({
      ...parsed.field!,
      defaults: defaults.names,
      condition: cond.condition,
    });
  }
  return { id, code, fields, response: decoded };
}

function parseFieldWrites(
  writes?: readonly FieldWrite[],
): { named: Array<{ name: string; value: string }>; cleared: string[] } {
  const named: Array<{ name: string; value: string }> = [];
  const cleared: string[] = [];
  if (!writes) {
    return { named, cleared };
  }
  for (const w of writes) {
    if (w.name === "") {
      throw new YouTrackError("bad_usage", "a write of a custom field names no field");
    }
    const vals = w.values ?? [];
    if (!w.clear && vals.length === 0) {
      throw new YouTrackError(
        "bad_usage",
        `the write of the custom field ${quote(w.name)} neither gives it a value nor empties it`,
      );
    }
    for (const own of ["summary", "description"]) {
      if (equalFold(w.name, own)) {
        throw new YouTrackError(
          "bad_usage",
          `the custom field ${quote(w.name)} names the ${own} of the issue, which is a part of the issue written on its own and no custom field`,
        );
      }
    }
    for (const v of vals) {
      named.push({ name: w.name, value: v });
    }
    if (w.clear) {
      cleared.push(w.name);
    }
  }
  return { named, cleared };
}

function resolveProjectFieldWrites(
  project: ProjectWriteMetadata,
  named: readonly { name: string; value: string }[],
  cleared: readonly string[],
  issueFieldTypes?: ReadonlyMap<string, string>,
): ResolvedFieldWrite[] {
  const given: string[][] = project.fields.map(() => []);
  const emptied: boolean[] = project.fields.map(() => false);
  const infos: FieldInfo[] = project.fields.map((f) => ({
    name: f.name,
    localizedName: f.localizedName,
    kind: f.type,
  }));
  const resolver = new FieldNameResolver(infos);
  for (const item of named) {
    const idx = resolver.place(item.name, item.name);
    if (idx >= 0) {
      given[idx]!.push(item.value);
    }
  }
  for (const name of cleared) {
    const idx = resolver.place(name, name);
    if (idx >= 0) {
      emptied[idx] = true;
    }
  }
  const nameErr = resolver.buildError(
    decodedSent(project.response),
    "project",
    project.code,
    "the project",
  );
  if (nameErr) {
    throw nameErr;
  }

  const resolved: ResolvedFieldWrite[] = [];
  const invalid: Array<{ field: string; value: string; reason: string }> = [];

  for (let i = 0; i < project.fields.length; i++) {
    const values = given[i]!;
    const isCleared = emptied[i]!;
    if (values.length === 0 && !isCleared) {
      continue;
    }
    const field = project.fields[i]!;
    if (!field.type.known()) {
      throw decodedInvalid(project.response, unmodelledTypeMessage(field.type));
    }
    const className = issueFieldTypes?.get(field.id) ?? field.type.className();
    if (isCleared && values.length > 0) {
      invalid.push({ field: field.name, value: values[0]!, reason: SET_AND_CLEARED_MESSAGE });
      continue;
    }
    if (isCleared) {
      resolved.push({ field, className, values: [], sent: [], sentKeys: [], cleared: true });
      continue;
    }
    if (!field.type.multi && values.length > 1) {
      invalid.push({
        field: field.name,
        value: values[1]!,
        reason: `the custom field holds one value by its type, and the call gives it ${values.length}`,
      });
      continue;
    }
    const sent: unknown[] = [];
    const sentKeys: string[] = [];
    for (const v of values) {
      const enc = field.type.encodeRaw(v);
      if (enc.reason !== undefined) {
        invalid.push({ field: field.name, value: v, reason: enc.reason });
        continue;
      }
      sent.push(enc.encoded!.body);
      sentKeys.push(enc.encoded!.key);
    }
    resolved.push({ field, className, values, sent, sentKeys, cleared: false });
  }

  if (invalid.length > 0) {
    throw decodedFault(project.response, "bad_usage", INVALID_MESSAGE, {
      project: project.code,
      invalid,
    });
  }
  return resolved;
}

function hiddenReasonFor(
  project: ProjectWriteMetadata,
  fields: readonly ResolvedFieldWrite[],
  field: WriteProjectField,
): string | null {
  const c = field.condition;
  if (c.kind !== FIELD_BASED_CONDITION || c.controls === "") {
    return null;
  }
  const watched = project.fields.find((f) => f.id === c.controls);
  if (!watched || watched.type.multi) {
    return null;
  }
  const written = fields.find((w) => w.field.id === watched.id && w.values.length > 0);
  const held = written ? written.values[0]! : watched.defaults[0];
  const filled = held !== undefined;
  if (!filled) {
    if (c.showForNullValue) return null;
  } else if (c.values.some((v) => equalFold(v, held))) {
    return null;
  }
  const shown = c.values.map((v) => quote(v));
  if (c.showForNullValue) shown.push("nothing at all");
  const visibleStr = shown.length === 0 ? "no value at all" : shown.join(" or ");
  const heldStr = filled ? quote(held) : "nothing at all";
  return (
    `the project shows the custom field on an issue whose ${watched.name} holds ${visibleStr}, ` +
    `the issue this call files holds ${heldStr} in it, and YouTrack would file the issue without the value under a 200`
  );
}

function sameValueSet(kind: FieldType, sent: readonly string[], received: readonly string[]): boolean {
  const covers = (all: readonly string[], some: readonly string[]): boolean =>
    some.every((v) => all.some((h) => kind.same(h, v)));
  return covers(sent, received) && covers(received, sent);
}

function textsExpectedActual(texts: readonly string[], kind: FieldType): unknown {
  if (kind.multi) return [...texts];
  if (texts.length === 0) return null;
  return texts[0]!;
}

function fieldBodyOf(f: ResolvedFieldWrite): { $type: string; name: string; value: unknown } {
  let value: unknown = null;
  if (f.field.type.multi) {
    value = f.sent;
  } else if (f.sent.length > 0) {
    value = f.sent[0];
  }
  return { $type: f.className, name: f.field.name, value };
}

function verifyIssueResponse(
  decoded: DecodedResponse,
  input: ParsedIssueWriteInput,
  fields: readonly ResolvedFieldWrite[],
  tags: readonly HungTag[],
  creating: boolean,
): void {
  const issue = decoded.objects[0]!;
  const wrong: Mismatch[] = [];

  if (input.summary !== undefined) {
    textMismatch(wrong, "summary", input.summary, issue["summary"]);
  }
  if (input.description !== undefined) {
    textMismatch(wrong, "description", input.description, issue["description"]);
  } else if (input.clearsDescription) {
    emptyMismatch(wrong, "description", issue["description"]);
  }

  if (fields.length > 0) {
    const received = readIssueCustomFields(decoded, issue["customFields"]);
    const byName = new Map(received.map((f) => [f.name, f]));
    for (const written of fields) {
      const held = byName.get(written.field.name);
      if (!held) {
        if (written.cleared) {
          continue;
        }
        wrong.push({
          field: written.field.name,
          expected: textsExpectedActual(written.values, written.field.type),
          actual: null,
        });
        continue;
      }
      const { values } = extractCustomFieldValues(decoded, held);
      const texts = values.map((v) => v.text);
      if (!sameValueSet(written.field.type, written.sentKeys, texts)) {
        wrong.push({
          field: written.field.name,
          expected: textsExpectedActual(written.values, written.field.type),
          actual: textsExpectedActual(texts, written.field.type),
        });
      }
    }
  }

  if (tags.length > 0) {
    const expectedNames = tags.map((t) => t.name);
    const rawTags = issue["tags"];
    if (!Array.isArray(rawTags)) {
      wrong.push({ field: "tags", expected: expectedNames, actual: rawTags ?? null });
    } else {
      const heldIds = new Set<string>();
      const heldNames: string[] = [];
      for (const item of rawTags) {
        const id = memberOf(item, "id");
        const name = memberOf(item, "name");
        if (typeof id === "string") heldIds.add(id);
        if (typeof name === "string") heldNames.push(name);
      }
      if (tags.some((t) => !heldIds.has(t.id))) {
        wrong.push({ field: "tags", expected: expectedNames, actual: heldNames });
      }
    }
  }

  if (input.star !== undefined) {
    const heldStar = memberOf(issue["watchers"], "hasStar");
    const ok =
      typeof heldStar === "boolean" &&
      (heldStar === input.star || (creating && input.star === false));
    if (!ok) {
      wrong.push({
        field: "watchers.hasStar",
        expected: input.star,
        actual: heldStar === undefined ? null : heldStar,
      });
    }
  }

  throwIfMismatch(decoded, wrong, { issue: responseId(decoded, "idReadable") });
}

function buildVerifyFields(
  input: ParsedIssueWriteInput,
  fields: readonly ResolvedFieldWrite[],
  tags: readonly HungTag[],
): RequestedField[] {
  const own: RequestedField[] = [{ name: "idReadable" }];
  if (input.summary !== undefined) own.push({ name: "summary" });
  if (input.description !== undefined || input.clearsDescription) {
    own.push({ name: "description" });
  }
  if (fields.length > 0) own.push({ name: "customFields" });
  if (tags.length > 0) {
    own.push({ name: "tags", children: [{ name: "id" }, { name: "name" }] });
  }
  if (input.star !== undefined) {
    own.push({ name: "watchers", children: [{ name: "hasStar" }] });
  }
  return own;
}

export class IssuesService {
  private readonly ctx: ServiceContext;
  private readonly fieldsService: FieldsService;

  constructor(ctx: ServiceContext, fieldsService: FieldsService) {
    this.ctx = ctx;
    this.fieldsService = fieldsService;
  }

  async show(id: IssueId, opts: ShowIssueOptions): Promise<Record<string, unknown>> {
    const issueId = parseIssueId(id);
    const requested = parseFields(opts?.fields ?? "", { allowQuotedCustomFields: true });
    rejectIssueCommentsField(opts.fields, requested);
    rejectIssueLinkSubfields(opts.fields, requested);
    checkCommentsSelection(opts.comments);

    const { asked, customFieldsFilter } = await this.prepareIssueRequest(
      requested,
      [],
      opts.signal,
    );
    const withComments = mergeCommentsField("issue", asked, opts.comments);
    const decoded = await this.ctx.transport.readJson({
      path: `issues/${encodeURIComponent(issueId)}`,
      query: {
        fields: formatFields(withComments),
        customFields: customFieldsFilter,
      },
      expectList: false,
      signal: opts.signal,
    });
    const obj = decoded.objects[0]!;
    const out = projectObject(decoded, requested, obj, issueProjectHooks(decoded));
    const comments = extractSelectedComments("issue", decoded, obj, opts.comments);
    if (comments !== undefined) {
      out["comments"] = comments;
    }
    return out;
  }

  async list(
    query: string,
    opts: ListIssuesOptions,
  ): Promise<PageResult<Record<string, unknown>>> {
    rejectRewritten("the query", query);
    const page = parsePage(opts?.page);
    const requested = parseFields(opts?.fields ?? "", { allowQuotedCustomFields: true });
    rejectIssueCommentsField(opts.fields, requested);
    rejectIssueLinkSubfields(opts.fields, requested);

    if (opts.onWarning) {
      const warning = await this.checkFreeText(query, opts.signal);
      if (warning) {
        opts.onWarning(warning);
      }
    }

    const { asked, customFieldsFilter } = await this.prepareIssueRequest(
      requested,
      [],
      opts.signal,
    );
    const fieldsParam = formatFields(asked);

    return fetchPageList({
      plural: "issues",
      page,
      fetchWindow: (w) =>
        this.ctx.transport.readJson({
          path: "issues",
          query: {
            query,
            fields: fieldsParam,
            customFields: customFieldsFilter,
            $top: w.top,
            $skip: w.skip,
          },
          expectList: true,
          signal: opts.signal,
        }),
      countTotal: () => this.countIssuesWithRetry(query, opts.signal),
      mapItem: (decoded, raw) => projectObject(decoded, requested, raw, issueProjectHooks(decoded)),
    });
  }

  /**
   * Reads an issue as a strongly typed `Issue` with custom fields ordered by project ordinal
   * and links.
   */
  async get(id: IssueId, opts?: RequestOptions): Promise<Issue> {
    const issueId = parseIssueId(id);
    const decoded = await this.ctx.transport.readJson({
      path: `issues/${encodeURIComponent(issueId)}`,
      query: { fields: formatFields(issueRecordFields()) },
      expectList: false,
      signal: opts?.signal,
    });
    return readTypedIssue(decoded);
  }

  async create(
    project: string,
    input: IssueInput,
    opts: WriteOptions,
  ): Promise<Record<string, unknown>> {
    const code = parseProjectCode(project);
    const summaryRewrites = [...LINE_BREAK_REWRITES, ...STRING_FIELD_REWRITES];
    rejectReplaced("the summary", input?.summary ?? "", SUMMARY_EMPTY, summaryRewrites);
    const description =
      input.description !== undefined && input.description !== "" ? input.description : undefined;
    if (description !== undefined) {
      rejectReplaced("the description", description, DESCRIPTION_EMPTY, DESCRIPTION_REWRITES);
    }
    const { named, cleared } = parseFieldWrites(input.fields);
    if (cleared.length > 0) {
      throw new YouTrackError(
        "bad_usage",
        `the call empties the custom field ${quote(cleared[0]!)} of an issue it files: a field a new issue is given no value for is filed as the project fills it`,
      );
    }
    const tagRefs = input.tags ?? [];
    for (let i = 0; i < tagRefs.length; i++) {
      const t = tagRefs[i]!;
      rejectNoTagName(t.name);
      const dup = tagRefs
        .slice(0, i)
        .some((prev) => prev.name === t.name && equalFold(prev.ownedBy ?? "", t.ownedBy ?? ""));
      if (dup) {
        throw new YouTrackError("bad_usage", `the tag ${quote(t.name)} is named twice: name it once`);
      }
    }

    const requested = parseFields(opts?.fields ?? "", { allowQuotedCustomFields: true });
    rejectIssueCommentsField(opts.fields, requested);
    rejectIssueLinkSubfields(opts.fields, requested);

    const projectMeta = await this.readProjectWriteMetadata(code, opts.signal);
    const resolvedFields = resolveProjectFieldWrites(projectMeta, named, cleared);

    const hidden: Array<{ field: string; value: string; reason: string }> = [];
    for (const written of resolvedFields) {
      const reason = hiddenReasonFor(projectMeta, resolvedFields, written.field);
      if (reason !== null) {
        hidden.push({ field: written.field.name, value: written.values[0]!, reason });
      }
    }
    if (hidden.length > 0) {
      throw decodedFault(projectMeta.response, "bad_usage", HIDDEN_MESSAGE, {
        project: projectMeta.code,
        invalid: hidden,
      });
    }

    const missing: string[] = [];
    for (const field of projectMeta.fields) {
      if (field.canBeEmpty || field.defaults.length > 0) continue;
      if (resolvedFields.some((w) => w.field.id === field.id)) continue;
      if (hiddenReasonFor(projectMeta, resolvedFields, field) !== null) continue;
      missing.push(field.name);
    }
    if (missing.length > 0) {
      throw decodedFault(projectMeta.response, "missing_required", MISSING_MESSAGE, {
        project: projectMeta.code,
        missing,
      });
    }

    const hungTags = await resolveTagsToHang(this.ctx, tagRefs, opts.signal);
    await rejectStarTags(this.ctx, hungTags, opts.signal);

    const parsedInput: ParsedIssueWriteInput = {
      summary: input.summary,
      description,
      clearsDescription: false,
      named,
      cleared,
      tags: tagRefs,
      star: input.star,
    };

    const verifyFields = buildVerifyFields(parsedInput, resolvedFields, hungTags);
    const { asked } = await this.prepareIssueRequest(requested, verifyFields, opts.signal);

    const body: Record<string, unknown> = {
      project: { id: projectMeta.id },
      summary: input.summary,
    };
    if (description !== undefined) body["description"] = description;
    if (resolvedFields.length > 0) body["customFields"] = resolvedFields.map(fieldBodyOf);
    if (hungTags.length > 0) body["tags"] = hungTags.map((t) => ({ id: t.id }));
    if (input.star !== undefined) body["watchers"] = { hasStar: input.star };

    try {
      return await this.ctx.transport.writeJson({
        method: "POST",
        path: "issues",
        query: { fields: formatFields(asked) },
        body,
        expectList: false,
        signal: opts.signal,
        verify: (decoded) => verifyIssueResponse(decoded, parsedInput, resolvedFields, hungTags, true),
        output: async (decoded) => {
          const heldStar = memberOf(decoded.objects[0]!["watchers"], "hasStar");
          if (input.star === false && heldStar === true) {
            return this.unstarCreated(decoded, requested, asked, opts.signal);
          }
          return projectObject(decoded, requested, decoded.objects[0]!, issueProjectHooks(decoded));
        },
      });
    } catch (err) {
      attachHungTagsDetail(err, hungTags);
    }
  }

  async update(
    id: IssueId,
    input: IssueUpdate,
    opts: WriteOptions,
  ): Promise<Record<string, unknown>> {
    const issueId = parseIssueId(id);
    const parsedInput = this.parseUpdateInput(input);
    const requested = parseFields(opts?.fields ?? "", { allowQuotedCustomFields: true });
    rejectIssueCommentsField(opts.fields, requested);
    rejectIssueLinkSubfields(opts.fields, requested);

    return this.executeUpdate(
      issueId,
      parsedInput,
      async (verifyFields) => {
        const { asked } = await this.prepareIssueRequest(requested, verifyFields, opts.signal);
        return asked;
      },
      (decoded) => projectObject(decoded, requested, decoded.objects[0]!, issueProjectHooks(decoded)),
      opts.signal,
    );
  }

  /**
   * Updates one or more custom fields on an issue using project metadata resolution and
   * post-write verification, returning the updated typed `Issue`.
   */
  async writeFields(
    id: IssueId,
    writes: readonly FieldWrite[],
    opts?: RequestOptions,
  ): Promise<Issue> {
    const issueId = parseIssueId(id);
    if (!writes || writes.length === 0) {
      throw new YouTrackError("bad_usage", NO_FIELD_TO_WRITE);
    }
    const { named, cleared } = parseFieldWrites(writes);
    const parsedInput: ParsedIssueWriteInput = {
      clearsDescription: false,
      named,
      cleared,
      tags: [],
    };
    return this.executeUpdate(
      issueId,
      parsedInput,
      async (verifyFields) => {
        const base = issueRecordFields();
        const extra = verifyFields.filter((f) => f.name !== "customFields");
        return withFields(base, ...extra);
      },
      (decoded) => readTypedIssue(decoded),
      opts?.signal,
    );
  }

  async delete(id: IssueId, opts?: RequestOptions): Promise<{ idReadable: string }> {
    const issueId = parseIssueId(id);
    const decoded = await this.ctx.transport.readJson({
      path: `issues/${encodeURIComponent(issueId)}`,
      query: { fields: "idReadable" },
      expectList: false,
      signal: opts?.signal,
    });
    const readable = readReadableId(decoded, "issue", "a deletion");
    await this.ctx.transport.writeEmpty({
      method: "DELETE",
      path: `issues/${encodeURIComponent(readable)}`,
      signal: opts?.signal,
    });
    return { idReadable: readable };
  }

  private parseUpdateInput(input: IssueUpdate): ParsedIssueWriteInput {
    const hasChange =
      input.summary !== undefined ||
      input.description !== undefined ||
      Boolean(input.clearDescription) ||
      (input.fields?.length ?? 0) > 0 ||
      input.star !== undefined;
    if (!hasChange) {
      throw new YouTrackError("bad_usage", NOTHING_TO_WRITE);
    }
    if (input.clearDescription && input.description !== undefined) {
      throw new YouTrackError("bad_usage", DESCRIPTION_BOTH_WAYS);
    }
    if (input.summary !== undefined) {
      rejectReplaced("the summary", input.summary, SUMMARY_EMPTY, [
        ...LINE_BREAK_REWRITES,
        ...STRING_FIELD_REWRITES,
      ]);
    }
    if (input.description !== undefined) {
      rejectReplaced("the description", input.description, DESCRIPTION_EMPTY, DESCRIPTION_REWRITES);
    }
    const { named, cleared } = parseFieldWrites(input.fields);
    return {
      summary: input.summary,
      description: input.description,
      clearsDescription: Boolean(input.clearDescription),
      named,
      cleared,
      tags: [],
      star: input.star,
    };
  }

  private async executeUpdate<T>(
    issueId: string,
    parsedInput: ParsedIssueWriteInput,
    buildAsked: (verifyFields: RequestedField[]) => Promise<RequestedField[]>,
    readResult: (decoded: DecodedResponse) => T,
    signal?: AbortSignal,
  ): Promise<T> {
    const issueInfo = await this.readIssueToWrite(issueId, signal);
    const resolvedFields = resolveProjectFieldWrites(
      issueInfo.project,
      parsedInput.named,
      parsedInput.cleared,
      issueInfo.fieldTypes,
    );

    const emptiedRequired = resolvedFields
      .filter((w) => w.cleared && !w.field.canBeEmpty)
      .map((w) => w.field.name);
    if (emptiedRequired.length > 0) {
      throw decodedFault(issueInfo.project.response, "missing_required", EMPTIED_MESSAGE, {
        project: issueInfo.project.code,
        missing: emptiedRequired,
      });
    }

    const verifyFields = buildVerifyFields(parsedInput, resolvedFields, []);
    const asked = await buildAsked(verifyFields);

    const body: Record<string, unknown> = {};
    if (parsedInput.summary !== undefined) body["summary"] = parsedInput.summary;
    if (parsedInput.clearsDescription) {
      body["description"] = null;
    } else if (parsedInput.description !== undefined) {
      body["description"] = parsedInput.description;
    }
    if (resolvedFields.length > 0) body["customFields"] = resolvedFields.map(fieldBodyOf);
    if (parsedInput.star !== undefined) body["watchers"] = { hasStar: parsedInput.star };

    return this.ctx.transport.writeJson({
      method: "POST",
      path: `issues/${encodeURIComponent(issueInfo.readable)}`,
      query: { fields: formatFields(asked) },
      body,
      expectList: false,
      signal,
      verify: (decoded) => verifyIssueResponse(decoded, parsedInput, resolvedFields, [], false),
      output: readResult,
    });
  }

  private async unstarCreated(
    filed: DecodedResponse,
    requested: readonly RequestedField[],
    asked: readonly RequestedField[],
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const issueIdVal = responseId(filed, "idReadable");
    const readable = readReadableId(filed, "issue", "the write of its star");
    const unstarInput: ParsedIssueWriteInput = {
      clearsDescription: false,
      named: [],
      cleared: [],
      tags: [],
      star: false,
    };
    try {
      return await this.ctx.transport.writeJson({
        method: "POST",
        path: `issues/${encodeURIComponent(readable)}`,
        query: { fields: formatFields(asked) },
        body: { watchers: { hasStar: false } },
        expectList: false,
        signal,
        verify: (decoded) => verifyIssueResponse(decoded, unstarInput, [], [], false),
        output: (decoded) =>
          projectObject(decoded, requested, decoded.objects[0]!, issueProjectHooks(decoded)),
      });
    } catch (err) {
      if (err instanceof YouTrackError) {
        const withIssue = "issue" in err.details ? err : err.withDetails({ issue: issueIdVal });
        throw withIssue.markedAfterWrite();
      }
      throw err;
    }
  }

  private async prepareIssueRequest(
    requested: RequestedField[],
    extra: readonly RequestedField[],
    signal?: AbortSignal,
  ): Promise<{ asked: RequestedField[]; customFieldsFilter?: string[] }> {
    await this.fieldsService.resolveIssueCustomFieldNames(requested, signal);
    const asked = withFields(requested, ...extra);
    expandIssueBlocks(asked);
    return {
      asked,
      customFieldsFilter: customFieldsQueryFilter(requested),
    };
  }

  private async readProjectWriteMetadata(
    code: string,
    signal?: AbortSignal,
  ): Promise<ProjectWriteMetadata> {
    const decoded = await this.ctx.transport.readJson({
      path: `admin/projects/${encodeURIComponent(code)}`,
      query: { fields: formatFields(writeMetadataFields()) },
      expectList: false,
      signal,
    });
    return readWriteMetadata(decoded, decoded.objects[0]!);
  }

  private async readIssueToWrite(
    id: string,
    signal?: AbortSignal,
  ): Promise<{
    readable: string;
    project: ProjectWriteMetadata;
    fieldTypes: Map<string, string>;
  }> {
    const fields: RequestedField[] = [
      { name: "idReadable" },
      {
        name: "customFields",
        children: [
          { name: "$type" },
          { name: "name" },
          { name: "projectCustomField", children: [{ name: "id" }] },
        ],
      },
      { name: "project", children: writeMetadataFields() },
    ];
    const decoded = await this.ctx.transport.readJson({
      path: `issues/${encodeURIComponent(id)}`,
      query: { fields: formatFields(fields) },
      expectList: false,
      signal,
    });
    const readable = readReadableId(decoded, "issue", "an update");
    const projectObj = decoded.objects[0]!["project"];
    if (!isPlainObject(projectObj)) {
      throw decodedInvalid(decoded, "the project of the issue is not a JSON object");
    }
    const project = readWriteMetadata(decoded, projectObj);
    const rawCfs = decoded.objects[0]!["customFields"];
    if (!Array.isArray(rawCfs)) {
      throw decodedInvalid(decoded, "the custom fields of the issue are not a JSON array");
    }
    const fieldTypes = new Map<string, string>();
    for (const item of rawCfs) {
      if (!isPlainObject(item)) {
        throw decodedInvalid(decoded, "a custom field of the issue is not a JSON object");
      }
      const name = item["name"];
      const kind = item["$type"];
      if (typeof name !== "string" || typeof kind !== "string") {
        throw decodedInvalid(decoded, BROKEN_ISSUE_FIELD);
      }
      const pcfId = memberOf(item["projectCustomField"], "id");
      if (typeof pcfId !== "string") {
        throw decodedInvalid(
          decoded,
          `the project's field the custom field ${quote(name)} stands for is not of the shape the specification gives it`,
        );
      }
      fieldTypes.set(pcfId, kind);
    }
    return { readable, project, fieldTypes };
  }

  private async countIssuesWithRetry(query: string, signal?: AbortSignal): Promise<number | null> {
    const first = await this.countIssuesOnce(query, signal);
    if (first !== null) {
      return first;
    }
    return this.countIssuesOnce(query, signal);
  }

  private async countIssuesOnce(query: string, signal?: AbortSignal): Promise<number | null> {
    const decoded = await this.ctx.transport.readJson({
      method: "POST",
      path: "issuesGetter/count",
      query: { fields: "count" },
      body: { query },
      expectList: false,
      signal,
    });
    const count = parseSafeInt(decoded.objects[0]!["count"]);
    if (!count.ok || count.value < STILL_COUNTING) {
      throw decodedInvalid(
        decoded,
        "the count of the issues the search finds is neither a whole number of them nor -1 for a count that is not ready",
      );
    }
    return count.value === STILL_COUNTING ? null : count.value;
  }

  private async checkFreeText(query: string, signal?: AbortSignal): Promise<Warning | null> {
    const decoded = await this.ctx.transport.readJson({
      method: "POST",
      path: "search/assist",
      query: { fields: "query,styleRanges(start,length,style)" },
      body: { query },
      expectList: false,
      signal,
    });
    const marked = decoded.objects[0]!;
    if (marked["query"] !== query) {
      throw decodedInvalid(
        decoded,
        "the search the markup came back with is not the one that was sent",
      );
    }
    const rawRanges = marked["styleRanges"];
    if (!Array.isArray(rawRanges)) {
      throw decodedInvalid(
        decoded,
        "the styled ranges of the search arrived as something other than an array",
      );
    }
    const totalUnits = query.length; // JS strings are UTF-16 code units
    const parts: string[] = [];
    let previousEnd = -1;

    for (const item of rawRanges) {
      if (!isPlainObject(item)) {
        throw decodedInvalid(
          decoded,
          "a styled range of the search arrived as something other than an object",
        );
      }
      const start = parseSafeInt(item["start"]);
      const length = parseSafeInt(item["length"]);
      const style = item["style"];
      if (!start.ok || !length.ok) {
        throw decodedInvalid(
          decoded,
          "where a styled range of the search begins, or how far it runs on, is no whole number",
        );
      }
      if (typeof style !== "string") {
        throw decodedInvalid(
          decoded,
          "the style of a range of the search arrived as something other than text",
        );
      }
      if (start.value < 0 || length.value < 0 || start.value > totalUnits - length.value) {
        throw decodedInvalid(
          decoded,
          "a styled range of the search lies outside the text that was sent",
        );
      }
      if (style !== FREE_TEXT_STYLE || length.value === 0) {
        continue;
      }
      const part = query.slice(start.value, start.value + length.value);
      if (start.value === previousEnd && parts.length > 0) {
        parts[parts.length - 1] += part;
      } else {
        parts.push(part);
      }
      previousEnd = start.value + length.value;
    }

    if (parts.length === 0) {
      return null;
    }
    return {
      code: "unknown_name",
      message: FREE_TEXT_MESSAGE,
      details: {
        query,
        free_text: parts,
      },
    };
  }
}
