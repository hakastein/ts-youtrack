import { YouTrackError, quote } from "../errors.js";
import {
  formatFields,
  parseFields,
  withFields,
  type RequestedField,
} from "../fields-expr.js";
import {
  isPlainObject,
  parseSafeInt,
  projectObject,
  readOptionalText,
  readReadableId,
} from "../normalize.js";
import {
  decodedFault,
  decodedInvalid,
  notFoundAs,
  type DecodedResponse,
  type RequestOptions,
} from "../transport.js";
import {
  equalFold,
  isInternalId,
  nearest,
  parseIssueId,
  rejectReplaced,
  soleMatch,
  type IssueId,
  type Suggestion,
} from "../validation.js";
import type { WriteOptions } from "./comments.js";
import type { ServiceContext } from "./context.js";

export type LinkDirection = "OUTWARD" | "INWARD" | "BOTH";

export interface ListLinksOptions extends RequestOptions {
  readonly fields: string;
}

export interface LinksListResult {
  readonly total: number;
  readonly returned: number;
  readonly truncated: boolean;
  readonly links: Record<string, Record<string, unknown>[]>;
}

export interface LinkRemovedResult {
  readonly idReadable: string;
  readonly removed: Record<string, Array<{ readonly idReadable: string }>>;
}

const EMPTY_PHRASE =
  'is empty, and a link is named by the phrase it goes by from the issue, such as "depends on"';
const ONE_ISSUE =
  "the issue and the target issue are one issue, and YouTrack answers a link of an issue to itself with a 200 and writes nothing";
const NO_LINK_TO_REMOVE =
  "the issue holds no link under that phrase to the target issue, and a link is taken away from the end the phrase names";
const UNREADABLE_LINK =
  "the server addresses the link by an id whose end cannot be read: a link an issue stands at either end of is addressed by digits, a dash and digits, one it stands at the source of by the same and an s, and one it stands at the target of by the same and a t";

const LINK_CATALOGUE_FIELDS =
  "id,idReadable,links(id,direction,linkType(id,sourceToTarget,targetToSource,localizedSourceToTarget,localizedTargetToSource))";

interface IssueLinkSlot {
  readonly id: string;
  readonly direction: string;
  readonly typeId: string;
  readonly phrase: string;
  readonly names: string[];
}

interface LinkIssueRef {
  readonly response: DecodedResponse;
  readonly id: string;
  readonly readable: string;
  readonly links: IssueLinkSlot[];
}

function phraseKeys(direction: string): string[] {
  if (direction === "INWARD") {
    return ["targetToSource", "localizedTargetToSource"];
  }
  if (direction === "BOTH") {
    return [
      "sourceToTarget",
      "localizedSourceToTarget",
      "targetToSource",
      "localizedTargetToSource",
    ];
  }
  return ["sourceToTarget", "localizedSourceToTarget"];
}

export function extractLinkEnd(
  decoded: DecodedResponse,
  link: Record<string, unknown>,
): { direction: string; linkType: Record<string, unknown> } {
  const direction = link["direction"];
  if (typeof direction !== "string") {
    throw decodedInvalid(decoded, "the direction of a link of the issue is not text");
  }
  const linkType = link["linkType"];
  if (!isPlainObject(linkType)) {
    throw decodedInvalid(decoded, "the type of a link of the issue is not a JSON object");
  }
  return { direction, linkType };
}

export function extractLinkTargets(
  decoded: DecodedResponse,
  link: Record<string, unknown>,
): Record<string, unknown>[] {
  const received = link["issues"];
  if (!Array.isArray(received)) {
    throw decodedInvalid(
      decoded,
      "the issues of a link of the issue arrived as something other than an array",
    );
  }
  const targets: Record<string, unknown>[] = [];
  for (const item of received) {
    if (!isPlainObject(item)) {
      throw decodedInvalid(
        decoded,
        "an issue at the other end of a link of the issue is not a JSON object",
      );
    }
    targets.push(item);
  }
  return targets;
}

export function extractIssueLinkObjects(
  decoded: DecodedResponse,
  value: unknown,
): Record<string, unknown>[] {
  const list = Array.isArray(value) ? value : [value];
  const links: Record<string, unknown>[] = [];
  for (const item of list) {
    if (!isPlainObject(item)) {
      throw decodedInvalid(decoded, "a link of the issue is not a JSON object");
    }
    links.push(item);
  }
  return links;
}

function extractLinkNames(
  decoded: DecodedResponse,
  direction: string,
  linkType: Record<string, unknown>,
): { phrase: string; names: string[] } {
  const keys = phraseKeys(direction);
  let phrase = "";
  const names: string[] = [];
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const text = readOptionalText(linkType[key]);
    if (!text.ok) {
      throw decodedInvalid(
        decoded,
        `the ${key} of a link type of the issue is neither text nor null`,
      );
    }
    if (i === 0) {
      phrase = text.text;
    }
    if (text.text !== "") {
      names.push(text.text);
    }
  }
  return { phrase, names };
}

export function phraseFields(): RequestedField[] {
  return [
    { name: "direction" },
    {
      name: "linkType",
      children: [{ name: "sourceToTarget" }, { name: "targetToSource" }],
    },
  ];
}

export function linkRequestFields(targetFields: readonly RequestedField[]): RequestedField[] {
  return withFields(
    [{ name: "issues", children: [...targetFields] }],
    ...phraseFields(),
  );
}

export function projectLinksBlock(
  decoded: DecodedResponse,
  targetFields: readonly RequestedField[],
  rawValue: unknown,
): { links: Record<string, Record<string, unknown>[]>; received: number; printed: number } {
  if (rawValue === null || rawValue === undefined) {
    return { links: {}, received: 0, printed: 0 };
  }
  const slotObjs = extractIssueLinkObjects(decoded, rawValue);
  const out: Record<string, Record<string, unknown>[]> = {};
  let received = 0;
  let printed = 0;

  for (const slot of slotObjs) {
    const targets = extractLinkTargets(decoded, slot);
    if (targets.length === 0) {
      continue;
    }
    const { direction, linkType } = extractLinkEnd(decoded, slot);
    const { phrase } = extractLinkNames(decoded, direction, linkType);
    if (phrase === "") {
      throw decodedInvalid(
        decoded,
        "a link of the issue holds issues and the phrase it goes by is empty",
      );
    }
    if (phrase in out) {
      throw decodedInvalid(decoded, `two links of the issue go by the phrase ${quote(phrase)}`);
    }
    received += targets.length;
    const records = targets.map((t) => projectObject(decoded, targetFields, t));
    printed += records.length;
    out[phrase] = records;
  }
  return { links: out, received, printed };
}

function buildLinksDocument(
  decoded: DecodedResponse,
  targetFields: readonly RequestedField[],
  issueObj: Record<string, unknown>,
): LinksListResult {
  const slotObjs = extractIssueLinkObjects(decoded, issueObj["links"]);
  let held = 0;
  for (const slot of slotObjs) {
    const size = parseSafeInt(slot["issuesSize"]);
    if (!size.ok || size.value < 0) {
      throw decodedInvalid(
        decoded,
        "how many issues a link of the issue holds is no whole number of them",
      );
    }
    held += size.value;
  }
  const { links, received, printed } = projectLinksBlock(decoded, targetFields, slotObjs);
  if (held < received) {
    throw decodedInvalid(
      decoded,
      `the issues linked to arrived ${received} at a time and the links of the issue hold ${held} of them in all`,
    );
  }
  return {
    total: held,
    returned: printed,
    truncated: held > printed,
    links,
  };
}

function hasValidLinkId(id: string, direction: string): boolean {
  const dash = id.indexOf("-");
  if (dash < 0) {
    return false;
  }
  const left = id.slice(0, dash);
  const right = id.slice(dash + 1);
  if (!/^\d+$/.test(left)) {
    return false;
  }
  if (direction === "BOTH") {
    return /^\d+$/.test(right);
  }
  if (direction === "OUTWARD") {
    return /^\d+s$/.test(right);
  }
  if (direction === "INWARD") {
    return /^\d+t$/.test(right);
  }
  return false;
}

function oppositeDirection(direction: string): string {
  if (direction === "INWARD") return "OUTWARD";
  if (direction === "OUTWARD") return "INWARD";
  return direction;
}

interface ResponseLinkSlot {
  readonly direction: string;
  readonly typeId: string;
  readonly issues: Record<string, unknown>[];
}

function readResponseLinks(decoded: DecodedResponse, value: unknown): ResponseLinkSlot[] {
  const slotObjs = extractIssueLinkObjects(decoded, value);
  return slotObjs.map((slot) => {
    const { direction, linkType } = extractLinkEnd(decoded, slot);
    const typeId = linkType["id"];
    if (typeof typeId !== "string") {
      throw decodedInvalid(decoded, "the id of a link type of the issue is not text");
    }
    const issues = extractLinkTargets(decoded, slot);
    return { direction, typeId, issues };
  });
}

function findLinkedIssue(
  links: readonly ResponseLinkSlot[],
  typeId: string,
  direction: string,
  targetId: string,
): Record<string, unknown> | undefined {
  for (const link of links) {
    if (link.typeId !== typeId || link.direction !== direction) {
      continue;
    }
    for (const issue of link.issues) {
      if (issue["id"] === targetId) {
        return issue;
      }
    }
  }
  return undefined;
}

function canonicalPhrases(links: readonly IssueLinkSlot[]): string[] {
  return links
    .map((l) => l.phrase)
    .filter((p) => p !== "")
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function resolveLinkByPhrase(source: LinkIssueRef, phrase: string): IssueLinkSlot {
  const matched = source.links.filter(
    (l) => l.phrase !== "" && l.names.some((n) => equalFold(n, phrase)),
  );
  const seen = new Set<string>();
  for (const l of matched) {
    if (seen.has(l.phrase)) {
      throw decodedFault(
        source.response,
        "upstream_invalid",
        `two links of the issue go by the phrase ${quote(l.phrase)}, and neither of them can be named by it`,
        { issue: source.readable, phrase: l.phrase },
      );
    }
    seen.add(l.phrase);
  }
  const sole = soleMatch(matched, phrase, (l) => l.phrase);
  if (!sole) {
    let nearby: string[];
    if (matched.length > 0) {
      nearby = canonicalPhrases(matched);
    } else {
      const among: Suggestion[] = source.links
        .filter((l) => l.phrase !== "")
        .map((l) => ({ name: l.phrase, also: l.names.slice(1) }));
      nearby = nearest(phrase, among, canonicalPhrases(source.links));
    }
    throw decodedFault(
      source.response,
      "unknown_name",
      "the phrase under unknown is no phrase a link of the issue goes by",
      {
        issue: source.readable,
        unknown: [{ phrase, nearest: nearby }],
      },
    );
  }
  if (!hasValidLinkId(sole.id, sole.direction)) {
    throw decodedFault(source.response, "upstream_invalid", UNREADABLE_LINK, {
      issue: source.readable,
      phrase: sole.phrase,
    });
  }
  return sole;
}

export class LinksService {
  private readonly ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.ctx = ctx;
  }

  /**
   * Lists linked issues grouped by link phrase.
   */
  async list(id: IssueId, opts: ListLinksOptions): Promise<LinksListResult> {
    const issueId = parseIssueId(id);
    const targetFields = parseFields(opts?.fields ?? "");
    const asked: RequestedField[] = [
      {
        name: "links",
        children: withFields(
          [
            ...phraseFields(),
            { name: "issuesSize" },
            { name: "issues", children: targetFields },
          ],
        ),
      },
    ];
    const decoded = await this.ctx.transport.readJson({
      path: `issues/${encodeURIComponent(issueId)}`,
      query: { fields: formatFields(asked) },
      expectList: false,
      signal: opts.signal,
    });
    return buildLinksDocument(decoded, targetFields, decoded.objects[0]!);
  }

  /**
   * Adds a link from `id` to `target` using a link phrase (case-insensitive, supports localized phrases).
   */
  async add(
    id: IssueId,
    phrase: string,
    target: IssueId,
    opts: WriteOptions,
  ): Promise<LinksListResult> {
    const { sourceId, targetId } = this.parseWriteArgs(id, phrase, target);
    const targetFields = parseFields(opts?.fields ?? "");
    const prepared = await this.prepareWrite(sourceId, phrase, targetId, opts.signal);

    const sourceLinkFields = withFields(
      [
        ...phraseFields(),
        { name: "issuesSize" },
        { name: "direction" },
        { name: "linkType", children: [{ name: "id" }] },
        { name: "issues", children: withFields([{ name: "id" }], ...targetFields) },
      ],
    );
    const writeFields: RequestedField[] = [
      { name: "id" },
      {
        name: "links",
        children: [
          { name: "direction" },
          { name: "linkType", children: [{ name: "id" }] },
          {
            name: "issues",
            children: [
              { name: "id" },
              { name: "links", children: sourceLinkFields },
            ],
          },
        ],
      },
    ];

    const findSourceInAnswer = (decoded: DecodedResponse): Record<string, unknown> => {
      if (decoded.objects[0]!["id"] !== prepared.target.id) {
        throw decodedFault(
          decoded,
          "upstream_invalid",
          "the write was answered with an issue other than the target issue it named",
        );
      }
      const targetLinks = readResponseLinks(decoded, decoded.objects[0]!["links"]);
      const sourceObj = findLinkedIssue(
        targetLinks,
        prepared.link.typeId,
        oppositeDirection(prepared.link.direction),
        prepared.source.id,
      );
      if (!sourceObj) {
        throw decodedFault(
          decoded,
          "upstream_invalid",
          "the target issue does not hold the issue at the end the other side of the link is read from",
        );
      }
      return sourceObj;
    };

    try {
      return await this.ctx.transport.writeJson({
        method: "POST",
        path: `issues/${encodeURIComponent(prepared.source.readable)}/links/${encodeURIComponent(prepared.link.id)}/issues`,
        query: { fields: formatFields(writeFields) },
        body: { id: prepared.target.id },
        expectList: false,
        signal: opts.signal,
        verify: (decoded) => {
          const sourceObj = findSourceInAnswer(decoded);
          const sourceLinks = readResponseLinks(decoded, sourceObj["links"]);
          const foundTarget = findLinkedIssue(
            sourceLinks,
            prepared.link.typeId,
            prepared.link.direction,
            prepared.target.id,
          );
          if (!foundTarget) {
            throw decodedFault(
              decoded,
              "upstream_invalid",
              "the issue does not hold the target issue at the end of the link the phrase names",
            );
          }
        },
        output: (decoded) => {
          const sourceObj = findSourceInAnswer(decoded);
          return buildLinksDocument(decoded, targetFields, sourceObj);
        },
      });
    } catch (err) {
      if (err instanceof YouTrackError) {
        throw err.withDetails(
          {
            issue: prepared.source.readable,
            phrase: prepared.link.phrase,
            target: prepared.target.readable,
          },
          true,
        );
      }
      throw err;
    }
  }

  /**
   * Removes a link from `id` to `target` named by `phrase`.
   */
  async remove(
    id: IssueId,
    phrase: string,
    target: IssueId,
    opts?: RequestOptions,
  ): Promise<LinkRemovedResult> {
    const { sourceId, targetId } = this.parseWriteArgs(id, phrase, target);
    const prepared = await this.prepareWrite(sourceId, phrase, targetId, opts?.signal);
    try {
      await this.ctx.transport.writeEmpty({
        method: "DELETE",
        path: `issues/${encodeURIComponent(prepared.source.readable)}/links/${encodeURIComponent(prepared.link.id)}/issues/${encodeURIComponent(prepared.target.id)}`,
        signal: opts?.signal,
      });
    } catch (err) {
      try {
        notFoundAs(err, NO_LINK_TO_REMOVE);
      } catch (mapped) {
        if (mapped instanceof YouTrackError) {
          throw mapped.withDetails(
            {
              issue: prepared.source.readable,
              phrase: prepared.link.phrase,
              target: prepared.target.readable,
            },
            true,
          );
        }
        throw mapped;
      }
    }
    return {
      idReadable: prepared.source.readable,
      removed: {
        [prepared.link.phrase]: [{ idReadable: prepared.target.readable }],
      },
    };
  }

  private parseWriteArgs(
    id: string,
    phrase: string,
    target: string,
  ): { sourceId: string; targetId: string } {
    const sourceId = parseIssueId(id);
    const targetId = parseIssueId(target);
    rejectReplaced("the phrase", phrase, EMPTY_PHRASE);
    if (equalFold(sourceId, targetId)) {
      throw new YouTrackError("bad_usage", ONE_ISSUE);
    }
    return { sourceId, targetId };
  }

  private async prepareWrite(
    sourceId: string,
    phrase: string,
    targetId: string,
    signal?: AbortSignal,
  ): Promise<{ source: LinkIssueRef; target: LinkIssueRef; link: IssueLinkSlot }> {
    const source = await this.readLinkedIssue(sourceId, LINK_CATALOGUE_FIELDS, true, signal);
    const link = resolveLinkByPhrase(source, phrase);
    const target = await this.readLinkedIssue(targetId, "id,idReadable", false, signal);
    if (target.id === source.id) {
      throw decodedFault(target.response, "bad_usage", ONE_ISSUE, {
        issue: source.readable,
        target: target.readable,
      });
    }
    return { source, target, link };
  }

  private async readLinkedIssue(
    id: string,
    fields: string,
    parseLinks: boolean,
    signal?: AbortSignal,
  ): Promise<LinkIssueRef> {
    const decoded = await this.ctx.transport.readJson({
      path: `issues/${encodeURIComponent(id)}`,
      query: { fields },
      expectList: false,
      signal,
    });
    const readable = readReadableId(decoded, "issue", "a link");
    const internal = decoded.objects[0]!["id"];
    if (typeof internal !== "string" || !isInternalId(internal)) {
      throw decodedInvalid(
        decoded,
        "the issue arrived with something other than an internal id of the instance for an id, and that is what YouTrack takes an issue at the other end of a link by",
      );
    }
    const links: IssueLinkSlot[] = [];
    if (parseLinks) {
      const slotObjs = extractIssueLinkObjects(decoded, decoded.objects[0]!["links"]);
      for (const slot of slotObjs) {
        const slotId = slot["id"];
        if (typeof slotId !== "string") {
          throw decodedInvalid(decoded, "the id of a link of the issue is not text");
        }
        const { direction, linkType } = extractLinkEnd(decoded, slot);
        const typeId = linkType["id"];
        if (typeof typeId !== "string") {
          throw decodedInvalid(decoded, "the id of a link type of the issue is not text");
        }
        const { phrase, names } = extractLinkNames(decoded, direction, linkType);
        links.push({ id: slotId, direction, typeId, phrase, names });
      }
    }
    return { response: decoded, id: internal, readable, links };
  }
}
