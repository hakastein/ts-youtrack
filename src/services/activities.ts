import { YouTrackError, quote } from "../errors.js";
import { FieldType, type ValueType } from "../field-type.js";
import {
  fieldPath,
  formatFields,
  parseFields,
  withFields,
  type RequestedField,
} from "../fields-expr.js";
import {
  USE_DEFAULT,
  checkMoreThanAsked,
  isPlainObject,
  memberOf,
  parseSafeInt,
  projectObject,
  readOptionalText,
} from "../normalize.js";
import {
  MAX_INT32,
  mayHaveSkippedPastEnd,
  pageWindow,
  parsePage,
  type Page,
  type PageResult,
} from "../page.js";
import { decodedInvalid, type DecodedResponse, type RequestOptions } from "../transport.js";
import {
  equalFold,
  nearestNames,
  parseOwner,
  type OwnerInput,
  type OwnerKind,
} from "../validation.js";
import type { ServiceContext } from "./context.js";

export const ISSUE_ACTIVITY_CATEGORIES = [
  "AttachmentsCategory",
  "CommentTextCategory",
  "CommentsCategory",
  "CustomFieldCategory",
  "DescriptionCategory",
  "IssueCreatedCategory",
  "IssueResolvedCategory",
  "LinksCategory",
  "SummaryCategory",
  "TagsCategory",
  "VcsChangeCategory",
  "WorkItemCategory",
] as const;

export const ARTICLE_ACTIVITY_CATEGORIES = [
  "ArticleCreatedCategory",
  "ArticleDeletedCategory",
  "ArticleRestoredCategory",
  "ArticleSummaryCategory",
  "ArticleDescriptionCategory",
  "ArticleProjectCategory",
  "ArticleAttachmentsCategory",
  "ArticleVisibilityCategory",
  "ArticleTagsCategory",
  "ArticleCommentsCategory",
] as const;

export type IssueActivityCategory = (typeof ISSUE_ACTIVITY_CATEGORIES)[number];
export type ArticleActivityCategory = (typeof ARTICLE_ACTIVITY_CATEGORIES)[number];
export type ActivityCategory = IssueActivityCategory | ArticleActivityCategory;

export interface ListActivitiesOptions extends RequestOptions {
  readonly fields: string;
  readonly page?: Page;
  readonly categories?: readonly ActivityCategory[];
}

const TRUNCATION_PROBE = 1;
const ACTIVITY_LIMIT = MAX_INT32 - TRUNCATION_PROBE;
const LINK_TYPES_TOP_CUTOFF = 1000;

interface CategoryRow {
  readonly id: string;
  readonly fieldKind: "repeats" | "custom" | "link";
}

interface ValueForm {
  readonly fromCustomField: boolean;
  readonly asObjects: boolean;
  readonly bareKind?: FieldType;
}

interface ResolvedActivityRow extends CategoryRow {
  readonly valueForm: ValueForm;
}

function tableForKind(kind: OwnerKind): CategoryRow[] {
  if (kind === "article") {
    return ARTICLE_ACTIVITY_CATEGORIES.map((id) => ({ id, fieldKind: "repeats" }));
  }
  return ISSUE_ACTIVITY_CATEGORIES.map((id) => ({
    id,
    fieldKind:
      id === "CustomFieldCategory"
        ? "custom"
        : id === "LinksCategory"
          ? "link"
          : "repeats",
  }));
}

function resolveCategories(
  kind: OwnerKind,
  asked?: readonly string[],
): CategoryRow[] {
  const table = tableForKind(kind);
  if (!asked || asked.length === 0) {
    return table;
  }
  const chosen = new Array<boolean>(table.length).fill(false);
  const unresolved: string[] = [];
  for (const cat of asked) {
    if (cat === null || cat === undefined) {
      throw new YouTrackError("bad_usage", "a category is none at all");
    }
    if (cat === "") {
      throw new YouTrackError("bad_usage", "the name of a category is empty");
    }
    const idx = table.findIndex((row) => equalFold(row.id, cat));
    if (idx >= 0) {
      chosen[idx] = true;
    } else if (!unresolved.some((u) => equalFold(u, cat))) {
      unresolved.push(cat);
    }
  }
  if (unresolved.length > 0) {
    const allIds = table.map((r) => r.id);
    throw new YouTrackError(
      "unknown_name",
      `the names under unknown are none of the categories the history of an ${kind} is listed in`,
      {
        details: {
          unknown: unresolved.map((name) => ({
            category: name,
            nearest: nearestNames(name, allIds),
          })),
        },
      },
    );
  }
  return table.filter((_, idx) => chosen[idx]);
}

function rejectActivityBlockParts(expression: string, requested: readonly RequestedField[]): void {
  const blocks: Array<{ name: string; printedAs: string }> = [
    { name: "category", printedAs: "the identifier YouTrack keeps the category under" },
    { name: "field", printedAs: "the name of what the change was of" },
  ];
  for (const field of requested) {
    const block = blocks.find((b) => b.name === field.name);
    if (block && field.children !== undefined) {
      throw new YouTrackError(
        "bad_usage",
        `fields ${quote(expression)}: ${fieldPath([], field.name)} is printed as ${block.printedAs}, so no name stands under it`,
      );
    }
  }
}

class LinkPhraseMap {
  private readonly map = new Map<string, string[]>();

  add(label: string, phrase: string): void {
    const key = label.toLowerCase();
    const list = this.map.get(key) ?? [];
    if (!list.includes(phrase)) {
      list.push(phrase);
      this.map.set(key, list);
    }
  }

  resolve(label: string): { phrase?: string; reason?: string } {
    const found = this.map.get(label.toLowerCase()) ?? [];
    if (found.length === 1) {
      return { phrase: found[0]! };
    }
    if (found.length === 0) {
      return {
        reason: `an activity arrived for a link the instance writes ${quote(label)}, and no link type of it goes by that phrase`,
      };
    }
    return {
      reason: `an activity arrived for a link the instance writes ${quote(label)}, and ${found.length} link types of it go by that phrase`,
    };
  }
}

function readCustomFilter(value: unknown): { obj?: Record<string, unknown>; reason?: string } {
  if (!isPlainObject(value)) {
    return {
      reason:
        "an activity of CustomFieldCategory arrived standing for no field of the issue, and a change of that category is a change of one",
    };
  }
  const typeName = value["$type"];
  if (typeName !== "CustomFilterField") {
    return {
      reason: `an activity of CustomFieldCategory arrived for a field of ${quote(typeof typeName === "string" ? typeName : "")}, and a change of that category stands for a CustomFilterField`,
    };
  }
  return { obj: value };
}

function resolveCustomFieldValueForm(value: unknown): { form?: ValueForm; reason?: string } {
  const filter = readCustomFilter(value);
  if (filter.reason !== undefined) {
    return { reason: filter.reason };
  }
  const valueType = memberOf(memberOf(filter.obj!["customField"], "fieldType"), "valueType");
  if (typeof valueType !== "string") {
    return {
      reason:
        "the custom field an activity of CustomFieldCategory stands for arrived with no type of value, which is what says how the change reads",
    };
  }
  const kind = new FieldType(valueType as ValueType, false);
  if (!kind.known()) {
    return {
      reason: `an activity of CustomFieldCategory arrived for a field holding values of the type ${quote(valueType)}, which is none of the custom-field types whose values the client reads`,
    };
  }
  if (kind.named()) {
    return { form: { fromCustomField: true, asObjects: true } };
  }
  return { form: { fromCustomField: true, asObjects: false, bareKind: kind } };
}

export class ActivitiesService {
  private readonly ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.ctx = ctx;
  }

  /**
   * Lists activity history of an issue or article, newest first.
   * `total` is `null` unless the page reaches the end of the history.
   */
  async list(
    owner: OwnerInput,
    opts: ListActivitiesOptions,
  ): Promise<PageResult<Record<string, unknown>>> {
    const at = parseOwner(owner);
    const page = parsePage(opts?.page, ACTIVITY_LIMIT);
    const categories = resolveCategories(at.kind, opts?.categories);
    const requested = parseFields(opts?.fields ?? "");
    rejectActivityBlockParts(opts.fields, requested);

    const hasValues = requested.some((f) => f.name === "added" || f.name === "removed");
    const hasField = requested.some((f) => f.name === "field");

    const own: RequestedField[] = [
      { name: "timestamp" },
      { name: "category", children: [{ name: "id" }] },
    ];
    if (hasValues || hasField) {
      const cfChildren: RequestedField[] = [];
      if (hasField) cfChildren.push({ name: "name" });
      if (hasValues) {
        cfChildren.push({ name: "fieldType", children: [{ name: "valueType" }] });
      }
      const fieldChildren: RequestedField[] = [{ name: "customField", children: cfChildren }];
      if (hasField) {
        fieldChildren.unshift({ name: "name" });
      }
      own.push({ name: "field", children: fieldChildren });
    }

    let phrases: LinkPhraseMap | undefined;
    if (hasField && categories.some((c) => c.fieldKind === "link")) {
      phrases = await this.fetchLinkPhrases(opts.signal);
    }

    const sentFields = withFields(requested, ...own);
    const probing = pageWindow(page, TRUNCATION_PROBE);
    const prefix = at.kind === "article" ? "articles" : "issues";
    const decoded = await this.ctx.transport.readJson({
      path: `${prefix}/${encodeURIComponent(at.id)}/activities`,
      query: {
        categories: categories.map((c) => c.id).join(","),
        reverse: true,
        fields: formatFields(sentFields),
        $top: probing.top,
        $skip: probing.skip,
      },
      expectList: true,
      signal: opts.signal,
    });

    checkMoreThanAsked(decoded, "activities", page.limit, probing.top);

    // Validate ordering & classify rows
    const rows: ResolvedActivityRow[] = [];
    let previous = Number.MAX_SAFE_INTEGER;
    for (const activity of decoded.objects) {
      const ts = parseSafeInt(activity["timestamp"]);
      if (!ts.ok) {
        throw decodedInvalid(
          decoded,
          "timestamp is a time, and what arrived for it is no whole number of milliseconds since the epoch",
        );
      }
      if (ts.value > previous) {
        throw decodedInvalid(
          decoded,
          "an activity arrived newer than the one before it, and the newest were asked for first",
        );
      }
      previous = ts.value;

      const catObj = activity["category"];
      if (!isPlainObject(catObj)) {
        throw decodedInvalid(
          decoded,
          "the category of an activity arrived as something other than a JSON object",
        );
      }
      const catId = catObj["id"];
      if (typeof catId !== "string") {
        throw decodedInvalid(
          decoded,
          "the id of the category of an activity arrived as something other than text",
        );
      }
      const catRow = categories.find((r) => r.id === catId);
      if (!catRow) {
        throw decodedInvalid(
          decoded,
          `an activity arrived of the category ${quote(catId)}, which was not among the categories the request asked for`,
        );
      }
      let valueForm: ValueForm = { fromCustomField: false, asObjects: false };
      if (hasValues && catRow.fieldKind === "custom") {
        const res = resolveCustomFieldValueForm(activity["field"]);
        if (res.reason !== undefined) {
          throw decodedInvalid(decoded, res.reason);
        }
        valueForm = res.form!;
      }
      rows.push({ ...catRow, valueForm });
    }

    const truncated = decoded.objects.length > page.limit;
    const keptObjects = truncated ? decoded.objects.slice(0, page.limit) : decoded.objects;
    const keptRows = truncated ? rows.slice(0, page.limit) : rows;
    const total: number | null =
      truncated || mayHaveSkippedPastEnd(page, keptObjects.length)
        ? null
        : page.skip + keptObjects.length;

    const items = keptObjects.map((activity, idx) => {
      const row = keptRows[idx]!;
      return projectObject(decoded, requested, activity, {
        onField: (field, value, parents) => {
          if (parents.length !== 0) {
            return USE_DEFAULT;
          }
          if (field.name === "category") {
            return row.id;
          }
          if (field.name === "field") {
            return this.projectChangedField(decoded, row, value, phrases);
          }
          if (field.name === "added" || field.name === "removed") {
            return this.projectActivityValues(decoded, row, field, value);
          }
          return USE_DEFAULT;
        },
      });
    });

    return {
      items,
      total,
      returned: items.length,
      truncated,
    };
  }

  private projectChangedField(
    decoded: DecodedResponse,
    row: ResolvedActivityRow,
    value: unknown,
    phrases?: LinkPhraseMap,
  ): string | null {
    if (row.fieldKind === "repeats") {
      return null;
    }
    if (row.fieldKind === "custom") {
      const filter = readCustomFilter(value);
      if (filter.reason !== undefined) {
        throw decodedInvalid(decoded, filter.reason);
      }
      const name = memberOf(filter.obj!["customField"], "name");
      if (typeof name !== "string") {
        throw decodedInvalid(
          decoded,
          `the custom field an activity of ${row.id} stands for arrived with no name of the project's own`,
        );
      }
      return name;
    }
    if (!isPlainObject(value)) {
      throw decodedInvalid(
        decoded,
        `an activity of ${row.id} arrived standing for no field of the issue, and a change of that category is a change of one`,
      );
    }
    const label = value["name"];
    if (typeof label !== "string") {
      throw decodedInvalid(
        decoded,
        `an activity of ${row.id} arrived with no phrase of the link it stands for`,
      );
    }
    const resolved = phrases?.resolve(label);
    if (!resolved || resolved.reason !== undefined) {
      throw decodedInvalid(
        decoded,
        resolved?.reason ?? `no link type goes by ${quote(label)}`,
      );
    }
    return resolved.phrase!;
  }

  private projectActivityValues(
    decoded: DecodedResponse,
    row: ResolvedActivityRow,
    field: RequestedField,
    raw: unknown,
  ): unknown[] {
    let items: unknown[];
    if (raw === null || raw === undefined) {
      items = [];
    } else if (Array.isArray(raw)) {
      items = raw;
    } else {
      items = [raw];
    }
    return items.map((item) => {
      const form = row.valueForm;
      if (!form.fromCustomField) {
        return isPlainObject(item) && field.children !== undefined
          ? projectObject(decoded, field.children, item)
          : item;
      }
      const isObj = isPlainObject(item);
      if (form.asObjects && !isObj) {
        throw decodedInvalid(
          decoded,
          `a value under the ${field.name} of an activity of ${row.id} arrived as something other than a JSON object, and the field it stands for holds values that carry names of their own`,
        );
      }
      if (!form.asObjects && isObj) {
        throw decodedInvalid(
          decoded,
          `a value under the ${field.name} of an activity of ${row.id} arrived as a JSON object, and a change of the field it stands for carries its values bare, as numbers or texts`,
        );
      }
      if (isObj) {
        return field.children !== undefined ? projectObject(decoded, field.children, item) : item;
      }
      const kind = form.bareKind!;
      const member = kind.valueKey();
      const wrapped = member === "" ? item : { [member]: item };
      const parsed = kind.readRaw(wrapped);
      if (parsed.reason !== undefined) {
        throw decodedInvalid(
          decoded,
          `a value under the ${field.name} of an activity of ${row.id}: ${parsed.reason}`,
        );
      }
      if (!parsed.present || !parsed.value) {
        throw decodedInvalid(
          decoded,
          `a value under the ${field.name} of an activity of ${row.id} is null`,
        );
      }
      if (
        typeof item === "number" &&
        (kind.valueType === "integer" || kind.valueType === "float")
      ) {
        return item;
      }
      return parsed.value.text;
    });
  }

  private async fetchLinkPhrases(signal?: AbortSignal): Promise<LinkPhraseMap> {
    const decoded = await this.ctx.transport.readJson({
      path: "issueLinkTypes",
      query: {
        fields: "sourceToTarget,targetToSource,localizedSourceToTarget,localizedTargetToSource",
        $top: LINK_TYPES_TOP_CUTOFF,
      },
      expectList: true,
      signal,
    });
    if (decoded.objects.length >= LINK_TYPES_TOP_CUTOFF) {
      throw decodedInvalid(
        decoded,
        `the instance answered with as many link types as were asked for, ${LINK_TYPES_TOP_CUTOFF}, so the phrases of any past them are missing`,
      );
    }
    const phrases = new LinkPhraseMap();
    for (const kind of decoded.objects) {
      for (const [plainKey, locKey] of [
        ["sourceToTarget", "localizedSourceToTarget"],
        ["targetToSource", "localizedTargetToSource"],
      ] as const) {
        const plain = readOptionalText(kind[plainKey]);
        if (!plain.ok) {
          throw decodedInvalid(
            decoded,
            `the ${plainKey} of a link type of the instance arrived as something other than text`,
          );
        }
        if (plain.text === "") continue;
        const loc = readOptionalText(kind[locKey]);
        if (!loc.ok) {
          throw decodedInvalid(
            decoded,
            `the ${locKey} of a link type of the instance arrived as something other than text`,
          );
        }
        const label = loc.text === "" ? plain.text : loc.text;
        phrases.add(label, plain.text);
      }
    }
    return phrases;
  }
}
