import { YouTrackError, quote, type ErrorDetails } from "../errors.js";
import { formatFields, ownFields, parseFields, withFields, type RequestedField } from "../fields-expr.js";
import {
  ALL_RECORDS_WINDOW,
  fetchPageList,
  memberOf,
  projectObject,
  textMismatch,
  throwIfMismatch,
  type Mismatch,
} from "../normalize.js";
import { TOP_ALL, parsePage, type Page, type PageResult } from "../page.js";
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
  nearestNames,
  parseOwner,
  rejectReplaced,
  soleMatch,
  type Owner,
  type OwnerInput,
  type OwnerKind,
} from "../validation.js";
import type { WriteOptions } from "./comments.js";
import type { ServiceContext } from "./context.js";
import { rejectStarTags, type HungTag } from "./star.js";

export interface ListTagsOptions extends RequestOptions {
  readonly fields: string;
  readonly page?: Page;
}

export interface TagSharing {
  readonly visibleFor?: readonly string[];
  readonly updatableBy?: readonly string[];
  readonly taggableBy?: readonly string[];
}

export interface TagOptions extends RequestOptions {
  readonly ownedBy?: string;
}

export interface TagRef {
  readonly name: string;
  readonly ownedBy?: string;
}

export interface PrintedTag {
  readonly name: string;
  readonly owner: { readonly login: string };
}

export interface TagAddedResult {
  readonly idReadable: string;
  readonly added: PrintedTag;
}

export interface TagRemovedResult {
  readonly idReadable: string;
  readonly removed: PrintedTag;
}

const EMPTY_TAG_NAME = "is empty, and YouTrack keeps no tag under an empty name";
const TAG_NAMED_TWICE = "the tags %s and %s are one tag, %s of %s: name it once";

const PRINTED_TAG_FIELDS = ownFields("name,owner(login)");
const RESOLVED_TAG_FIELDS = ownFields("id,name,owner(login)");

function isTagNameEdgeSpace(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  if (
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0b ||
    cp === 0x0c ||
    cp === 0x0d ||
    (cp >= 0x1c && cp <= 0x1f)
  ) {
    return true;
  }
  return /^[\p{Zs}\p{Zl}\p{Zp}]$/u.test(ch);
}

export function rejectNoTagName(name: string): void {
  rejectReplaced("the name of the tag", name, EMPTY_TAG_NAME);
  const chars = Array.from(name);
  const first = chars[0]!;
  if (isTagNameEdgeSpace(first)) {
    const hex = first.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
    throw new YouTrackError(
      "bad_usage",
      `the name of the tag begins with U+${hex}, which YouTrack cuts off the edges of the name of a tag: ` +
        "the tag would be kept under a name other than the one written, and no tag it keeps carries one there",
    );
  }
  const last = chars[chars.length - 1]!;
  if (isTagNameEdgeSpace(last)) {
    const hex = last.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
    throw new YouTrackError(
      "bad_usage",
      `the name of the tag ends with U+${hex}, which YouTrack cuts off the edges of the name of a tag: ` +
        "the tag would be kept under a name other than the one written, and no tag it keeps carries one there",
    );
  }
}

interface TagCandidate {
  readonly name: string;
  readonly owner: string;
}

interface ResolvedTag {
  readonly response: DecodedResponse;
  readonly object: Record<string, unknown>;
  readonly shown: TagCandidate;
  readonly name: string;
}

interface GroupCandidate {
  readonly name: string;
  readonly id: string;
}

function sortedStrings(list: readonly string[]): string[] {
  return [...list].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function tagsListed(shown: readonly TagCandidate[], indices: readonly number[]): Array<{ name: string; owner: string }> {
  return indices
    .map((i) => shown[i]!)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : 0))
    .map((t) => ({ name: t.name, owner: t.owner }));
}

function pathSafeTagId(resolved: ResolvedTag): string {
  const id = resolved.object["id"];
  if (typeof id !== "string") {
    throw decodedInvalid(
      resolved.response,
      `the id of the tag named ${quote(resolved.name)} is not text`,
    );
  }
  if (!isInternalId(id)) {
    throw decodedInvalid(
      resolved.response,
      `the tag named ${quote(resolved.name)} arrived under the id ${quote(id)}, and a tag is addressed by the internal id the server gives every entity, which is digits, a dash and digits`,
    );
  }
  return id;
}

async function listAllTags(
  ctx: ServiceContext,
  signal?: AbortSignal,
): Promise<{ response: DecodedResponse; tags: TagCandidate[] }> {
  const decoded = await ctx.transport.readJson({
    path: "tags",
    query: { fields: formatFields(RESOLVED_TAG_FIELDS), $top: TOP_ALL },
    expectList: true,
    signal,
  });
  const tags: TagCandidate[] = [];
  for (const obj of decoded.objects) {
    const name = obj["name"];
    if (typeof name !== "string") {
      throw decodedInvalid(decoded, "the name of a tag is not text");
    }
    const login = memberOf(obj["owner"], "login");
    if (typeof login !== "string") {
      throw decodedInvalid(decoded, `the login of the owner of the tag ${quote(name)} is not text`);
    }
    tags.push({ name, owner: login });
  }
  return { response: decoded, tags };
}

function resolveTagRefs(
  response: DecodedResponse,
  shown: readonly TagCandidate[],
  sought: readonly TagRef[],
): ResolvedTag[] {
  const unknown: unknown[] = [];
  const ambiguous: unknown[] = [];
  const found: ResolvedTag[] = [];
  const allNames = sortedStrings(shown.map((t) => t.name));

  for (const ref of sought) {
    const named: number[] = [];
    for (let i = 0; i < shown.length; i++) {
      if (equalFold(ref.name, shown[i]!.name)) {
        named.push(i);
      }
    }
    let candidates = named;
    if (ref.ownedBy && ref.ownedBy !== "") {
      candidates = named.filter((i) => equalFold(ref.ownedBy!, shown[i]!.owner));
    }
    if (candidates.length === 0 && named.length > 0) {
      unknown.push({
        tag: ref.name,
        owned_by: ref.ownedBy,
        candidates: tagsListed(shown, named),
      });
      continue;
    }
    if (candidates.length === 0) {
      unknown.push({
        tag: ref.name,
        nearest: nearestNames(ref.name, allNames),
      });
      continue;
    }
    const sole = soleMatch(candidates, ref.name, (i) => shown[i]!.name);
    if (sole !== undefined) {
      found.push({
        response,
        object: response.objects[sole]!,
        shown: shown[sole]!,
        name: ref.name,
      });
    } else {
      ambiguous.push({
        tag: ref.name,
        candidates: tagsListed(shown, candidates),
      });
    }
  }

  if (unknown.length > 0 || ambiguous.length > 0) {
    const noTag =
      "the names under unknown are no tags this token is shown, or none of them belongs to the login beside the name";
    const severalTag =
      "each name under ambiguous is the name of more than one tag this token is shown";
    const message =
      ambiguous.length === 0
        ? noTag
        : unknown.length === 0
          ? severalTag
          : `${noTag}, and ${severalTag}`;
    const details: ErrorDetails = {};
    if (unknown.length > 0) {
      details["unknown"] = unknown;
    }
    if (ambiguous.length > 0) {
      details["ambiguous"] = ambiguous;
    }
    throw decodedFault(response, "unknown_name", message, details);
  }
  return found;
}

export async function resolveTagsToHang(
  ctx: ServiceContext,
  sought: readonly TagRef[],
  signal?: AbortSignal,
): Promise<HungTag[]> {
  if (sought.length === 0) {
    return [];
  }
  const { response, tags: shown } = await listAllTags(ctx, signal);
  const resolved = resolveTagRefs(response, shown, sought);
  const hung: HungTag[] = [];
  for (let i = 0; i < resolved.length; i++) {
    const r = resolved[i]!;
    const id = pathSafeTagId(r);
    const first = hung.findIndex((h) => h.id === id);
    if (first >= 0) {
      throw new YouTrackError(
        "bad_usage",
        TAG_NAMED_TWICE.replace("%s", quote(resolved[first]!.name))
          .replace("%s", quote(r.name))
          .replace("%s", quote(r.shown.name))
          .replace("%s", quote(r.shown.owner)),
      );
    }
    hung.push({ id, name: r.shown.name, owner: r.shown.owner });
  }
  return hung;
}

export function attachHungTagsDetail(err: unknown, tags: readonly HungTag[]): never {
  if (
    err instanceof YouTrackError &&
    !err.afterWrite &&
    tags.length > 0 &&
    (err.code === "denied" || err.code === "rejected")
  ) {
    throw err.withDetails({
      tags: tags.map((t) => ({ name: t.name, owner: t.owner, id: t.id })),
    });
  }
  throw err;
}

function ownerTagPath(kind: OwnerKind, readableId: string): string {
  return `${kind === "article" ? "articles" : "issues"}/${encodeURIComponent(readableId)}/tags`;
}

function ownerGetPath(kind: OwnerKind, id: string): string {
  return `${kind === "article" ? "articles" : "issues"}/${encodeURIComponent(id)}`;
}

function sameIdsInAnyOrder(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const sa = sortedStrings(a);
  const sb = sortedStrings(b);
  return sa.every((v, i) => v === sb[i]);
}

function checkSharingMismatch(
  wrong: Mismatch[],
  setKey: string,
  expectedIds: readonly string[] | undefined,
  rawObj: unknown,
): void {
  if (!expectedIds) {
    return;
  }
  const permitted = memberOf(rawObj, "permittedGroups");
  if (Array.isArray(permitted)) {
    const received: string[] = [];
    let valid = true;
    for (const item of permitted) {
      const id = memberOf(item, "id");
      if (typeof id !== "string") {
        valid = false;
        break;
      }
      received.push(id);
    }
    if (valid && sameIdsInAnyOrder(expectedIds, received)) {
      return;
    }
    if (valid) {
      wrong.push({ field: `${setKey}.permittedGroups`, expected: [...expectedIds], actual: received });
      return;
    }
  }
  wrong.push({
    field: `${setKey}.permittedGroups`,
    expected: [...expectedIds],
    actual: permitted === undefined ? null : permitted,
  });
}

export class TagsService {
  private readonly ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.ctx = ctx;
  }

  async list(opts: ListTagsOptions): Promise<PageResult<Record<string, unknown>>> {
    const page = parsePage(opts?.page);
    const requested = parseFields(opts?.fields ?? "");
    const fieldsParam = formatFields(requested);
    return fetchPageList({
      plural: "tags",
      page,
      fetchWindow: (w) =>
        this.ctx.transport.readJson({
          path: "tags",
          query: { fields: fieldsParam, $top: w.top, $skip: w.skip },
          expectList: true,
          signal: opts.signal,
        }),
      fetchAllIds: () =>
        this.ctx.transport.readJson({
          path: "tags",
          query: { fields: "id", $top: ALL_RECORDS_WINDOW.top },
          expectList: true,
          signal: opts.signal,
        }),
      mapItem: (decoded, raw) => projectObject(decoded, requested, raw),
    });
  }

  async create(
    name: string,
    sharing: TagSharing = {},
    opts: WriteOptions,
  ): Promise<Record<string, unknown>> {
    rejectNoTagName(name);
    for (const set of [
      { right: "see the tag", groups: sharing.visibleFor },
      { right: "update the tag", groups: sharing.updatableBy },
      { right: "tag with it", groups: sharing.taggableBy },
    ]) {
      if (set.groups?.includes("")) {
        throw new YouTrackError(
          "bad_usage",
          `a group to ${set.right} goes by an empty name, and YouTrack keeps no group under an empty name: the tag is shared with a group by its name`,
        );
      }
    }
    const requested = parseFields(opts?.fields ?? "");

    const hasSharing =
      (sharing.visibleFor?.length ?? 0) > 0 ||
      (sharing.updatableBy?.length ?? 0) > 0 ||
      (sharing.taggableBy?.length ?? 0) > 0;

    let readSharing: string[] | undefined;
    let updateSharing: string[] | undefined;
    let tagSharing: string[] | undefined;

    if (hasSharing) {
      const groupsDecoded = await this.ctx.transport.readJson({
        path: "groups",
        query: { fields: "id,name", $top: TOP_ALL },
        expectList: true,
        signal: opts.signal,
      });
      const catalogue: GroupCandidate[] = [];
      for (const obj of groupsDecoded.objects) {
        const gName = obj["name"];
        if (typeof gName !== "string") {
          throw decodedInvalid(groupsDecoded, "the name of a group is not text");
        }
        const gId = obj["id"];
        if (typeof gId !== "string") {
          throw decodedInvalid(groupsDecoded, `the id of the group named ${quote(gName)} is not text`);
        }
        catalogue.push({ name: gName, id: gId });
      }
      const allGroupNames = sortedStrings(catalogue.map((g) => g.name));
      const unknown: unknown[] = [];
      const ambiguous: unknown[] = [];
      let broken: YouTrackError | null = null;

      const resolveSet = (names?: readonly string[]): string[] | undefined => {
        if (!names || names.length === 0) {
          return undefined;
        }
        const ids: string[] = [];
        for (const groupName of names) {
          const matches = catalogue.filter((g) => equalFold(groupName, g.name));
          if (matches.length === 0) {
            unknown.push({ group: groupName, nearest: nearestNames(groupName, allGroupNames) });
            continue;
          }
          const sole = soleMatch(matches, groupName, (g) => g.name);
          if (!sole) {
            ambiguous.push({
              group: groupName,
              candidates: sortedStrings(matches.map((g) => g.name)),
            });
            continue;
          }
          if (!isInternalId(sole.id)) {
            if (!broken) {
              broken = decodedInvalid(
                groupsDecoded,
                `the group named ${quote(sole.name)} arrived under the id ${quote(sole.id)}, and a tag is shared with the internal id the server gives every entity, which is digits, a dash and digits`,
              );
            }
            continue;
          }
          if (!ids.includes(sole.id)) {
            ids.push(sole.id);
          }
        }
        return ids;
      };

      readSharing = resolveSet(sharing.visibleFor);
      updateSharing = resolveSet(sharing.updatableBy);
      tagSharing = resolveSet(sharing.taggableBy);

      if (broken) {
        throw broken;
      }
      if (unknown.length > 0 || ambiguous.length > 0) {
        const msg =
          ambiguous.length === 0
            ? "the names under unknown are no groups this token is shown"
            : unknown.length === 0
              ? "each name under ambiguous is the name of more than one group this token is shown"
              : "the names under unknown are no groups this token is shown, and each name under ambiguous is the name of more than one";
        const details: ErrorDetails = {};
        if (unknown.length > 0) details["unknown"] = unknown;
        if (ambiguous.length > 0) details["ambiguous"] = ambiguous;
        throw decodedFault(groupsDecoded, "unknown_name", msg, details);
      }
    }

    const body: Record<string, unknown> = { name };
    const verifyFields: RequestedField[] = [{ name: "name" }];
    const addSharingField = (key: string, ids?: string[]): void => {
      if (!ids) return;
      body[key] = { permittedGroups: ids.map((id) => ({ id })) };
      verifyFields.push({
        name: key,
        children: [{ name: "permittedGroups", children: [{ name: "id" }] }],
      });
    };
    addSharingField("readSharingSettings", readSharing);
    addSharingField("updateSharingSettings", updateSharing);
    addSharingField("tagSharingSettings", tagSharing);

    const asked = withFields(requested, ...verifyFields);
    return this.ctx.transport.writeJson({
      method: "POST",
      path: "tags",
      query: { fields: formatFields(asked) },
      body,
      expectList: false,
      signal: opts.signal,
      verify: (decoded) => {
        const tag = decoded.objects[0]!;
        const wrong: Mismatch[] = [];
        textMismatch(wrong, "name", name, tag["name"]);
        checkSharingMismatch(wrong, "readSharingSettings", readSharing, tag["readSharingSettings"]);
        checkSharingMismatch(
          wrong,
          "updateSharingSettings",
          updateSharing,
          tag["updateSharingSettings"],
        );
        checkSharingMismatch(wrong, "tagSharingSettings", tagSharing, tag["tagSharingSettings"]);
        throwIfMismatch(decoded, wrong, { tag: name });
      },
      output: (decoded) => projectObject(decoded, requested, decoded.objects[0]!),
    });
  }

  async delete(name: string, opts?: TagOptions): Promise<PrintedTag> {
    rejectNoTagName(name);
    const { response, tags } = await listAllTags(this.ctx, opts?.signal);
    const found = resolveTagRefs(response, tags, [{ name, ownedBy: opts?.ownedBy }])[0]!;
    const tagId = pathSafeTagId(found);
    try {
      await this.ctx.transport.writeEmpty({
        method: "DELETE",
        path: `tags/${encodeURIComponent(tagId)}`,
        signal: opts?.signal,
      });
    } catch (err) {
      if (err instanceof YouTrackError) {
        throw err.withDetails({ tag: found.name }, true);
      }
      throw err;
    }
    return projectObject(found.response, PRINTED_TAG_FIELDS, found.object) as unknown as PrintedTag;
  }

  async add(owner: OwnerInput, name: string, opts?: TagOptions): Promise<TagAddedResult> {
    const at = parseOwner(owner);
    rejectNoTagName(name);
    const op = await this.resolveTagging(at, { name, ownedBy: opts?.ownedBy }, opts?.signal);
    try {
      return await this.ctx.transport.writeJson({
        method: "POST",
        path: ownerTagPath(at.kind, op.readable),
        query: { fields: formatFields(RESOLVED_TAG_FIELDS) },
        body: { id: op.tagId },
        expectList: false,
        signal: opts?.signal,
        verify: (decoded) => {
          const received = decoded.objects[0]!["id"];
          if (typeof received !== "string" || received !== op.tagId) {
            throw decodedFault(
              decoded,
              "upstream_invalid",
              `the tag the ${at.kind} carries came back under an id other than the one the name resolved to`,
            );
          }
        },
        output: (decoded) => {
          const added = projectObject(decoded, PRINTED_TAG_FIELDS, decoded.objects[0]!) as unknown as PrintedTag;
          return { idReadable: op.readable, added };
        },
      });
    } catch (err) {
      if (err instanceof YouTrackError) {
        throw err.withDetails({ [at.kind]: op.readable, tag: op.found.name }, true);
      }
      throw err;
    }
  }

  async remove(owner: OwnerInput, name: string, opts?: TagOptions): Promise<TagRemovedResult> {
    const at = parseOwner(owner);
    rejectNoTagName(name);
    const op = await this.resolveTagging(at, { name, ownedBy: opts?.ownedBy }, opts?.signal);
    try {
      await this.ctx.transport.writeEmpty({
        method: "DELETE",
        path: `${ownerTagPath(at.kind, op.readable)}/${encodeURIComponent(op.tagId)}`,
        signal: opts?.signal,
      });
    } catch (err) {
      try {
        notFoundAs(
          err,
          `the tag is not on the ${at.kind}, and the tag itself stands: nothing was taken off, and the tags the ${at.kind} carries are under its field tags`,
        );
      } catch (mapped) {
        if (mapped instanceof YouTrackError) {
          throw mapped.withDetails({ [at.kind]: op.readable, tag: op.found.name }, true);
        }
        throw mapped;
      }
    }
    const removed = projectObject(op.found.response, PRINTED_TAG_FIELDS, op.found.object) as unknown as PrintedTag;
    return { idReadable: op.readable, removed };
  }

  private async resolveTagging(
    at: Owner,
    sought: TagRef,
    signal?: AbortSignal,
  ): Promise<{ readable: string; found: ResolvedTag; tagId: string }> {
    const ownerDecoded = await this.ctx.transport.readJson({
      path: ownerGetPath(at.kind, at.id),
      query: { fields: "idReadable" },
      expectList: false,
      signal,
    });
    const rawReadable = ownerDecoded.objects[0]!["idReadable"];
    if (typeof rawReadable !== "string") {
      throw decodedInvalid(
        ownerDecoded,
        `the readable id of the ${at.kind} arrived as something other than a string`,
      );
    }
    const parsedReadable = parseOwner(rawReadable);
    if (parsedReadable.kind !== at.kind) {
      throw decodedInvalid(
        ownerDecoded,
        `the ${at.kind} arrived with ${quote(rawReadable)} for a readable id, and a tagging is addressed by the readable id the server gave`,
      );
    }

    const { response, tags } = await listAllTags(this.ctx, signal);
    const found = resolveTagRefs(response, tags, [sought])[0]!;
    const tagId = pathSafeTagId(found);

    if (at.kind === "issue") {
      await rejectStarTags(
        this.ctx,
        [{ id: tagId, name: found.shown.name, owner: found.shown.owner }],
        signal,
      );
    }

    return { readable: parsedReadable.id, found, tagId };
  }
}
