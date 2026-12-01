import { YouTrackError } from "../errors.js";
import {
  formatFields,
  ownFields,
  parseFields,
  withFields,
  type RequestedField,
} from "../fields-expr.js";
import {
  ALL_RECORDS_WINDOW,
  fetchPageList,
  isPlainObject,
  parseSafeInt,
  projectObject,
  responseId,
  textMismatch,
  throwIfMismatch,
  type Mismatch,
} from "../normalize.js";
import { parsePage, type Page, type PageResult } from "../page.js";
import { decodedFault, decodedInvalid, type DecodedResponse, type RequestOptions } from "../transport.js";
import {
  parseChildId,
  parseOwner,
  rejectReplaced,
  type OwnerInput,
  type OwnerKind,
} from "../validation.js";
import type { ServiceContext } from "./context.js";

export interface WriteOptions extends RequestOptions {
  readonly fields: string;
}

export interface ListCommentsOptions extends RequestOptions {
  readonly fields: string;
  readonly page?: Page;
}

/**
 * Selects how many of the latest non-deleted comments to include when reading an issue or article.
 */
export type CommentsSelection =
  | { readonly all: true }
  | { readonly last: number; readonly all?: false };

export function lastComments(n: number): CommentsSelection {
  return { last: n };
}

export function allComments(): CommentsSelection {
  return { all: true };
}

const PRINTED_COMMENT_FIELDS = "id,author(login),created,text";
const ISSUE_COMMENT_FIELDS = `${PRINTED_COMMENT_FIELDS},deleted`;

const TEXT_OF_A_COMMENT =
  "is empty, and a comment is nothing but its text: YouTrack refuses an empty one on an issue " +
  "and keeps it on an article, so neither is written";
const DELETED_COMMENT_MESSAGE =
  "the comment was taken back by whoever wrote it, and YouTrack takes a write into such " +
  "a comment without a word: the text would be changed where nothing shows it and the answer would carry " +
  "none. A comment taken back can be deleted for good and changed by nothing at all";

export function checkCommentsSelection(comments?: CommentsSelection): void {
  if (!comments || comments.all) {
    return;
  }
  if (!Number.isInteger(comments.last) || comments.last < 0) {
    throw new YouTrackError(
      "bad_usage",
      `the read asks for the latest ${comments.last} comments, and a count of them is 0 for none or more`,
    );
  }
}

export function isCommentsAsked(comments?: CommentsSelection): boolean {
  if (!comments) {
    return false;
  }
  return Boolean(comments.all) || (!comments.all && comments.last > 0);
}

export function mergeCommentsField(
  kind: OwnerKind,
  asked: readonly RequestedField[],
  comments?: CommentsSelection,
): RequestedField[] {
  if (!isCommentsAsked(comments)) {
    return [...asked];
  }
  const expr = kind === "issue" ? ISSUE_COMMENT_FIELDS : PRINTED_COMMENT_FIELDS;
  return withFields(asked, { name: "comments", children: ownFields(expr) });
}

export function extractSelectedComments(
  kind: OwnerKind,
  decoded: DecodedResponse,
  holder: Record<string, unknown>,
  comments?: CommentsSelection,
): Record<string, unknown>[] | undefined {
  if (!isCommentsAsked(comments)) {
    return undefined;
  }
  const received = holder["comments"];
  if (!Array.isArray(received)) {
    throw decodedInvalid(
      decoded,
      `the comments of the ${kind} arrived as something other than an array`,
    );
  }
  const kept: Array<{ created: number; comment: Record<string, unknown> }> = [];
  for (const item of received) {
    if (!isPlainObject(item)) {
      throw decodedInvalid(
        decoded,
        `a comment of the ${kind} arrived as something other than an object`,
      );
    }
    if (kind === "issue") {
      const deleted = item["deleted"];
      if (typeof deleted !== "boolean") {
        throw decodedInvalid(
          decoded,
          "whether a comment is deleted arrived as neither true nor false",
        );
      }
      if (deleted) {
        continue;
      }
    }
    const created = parseSafeInt(item["created"]);
    if (!created.ok) {
      throw decodedInvalid(
        decoded,
        "created is a time, and what arrived for it is no whole number of milliseconds since the epoch",
      );
    }
    kept.push({ created: created.value, comment: item });
  }
  kept.sort((a, b) => a.created - b.created);
  const sliced =
    comments && !comments.all ? kept.slice(Math.max(kept.length - comments.last, 0)) : kept;
  const printedFields = ownFields(PRINTED_COMMENT_FIELDS);
  return sliced.map((entry) => projectObject(decoded, printedFields, entry.comment));
}

function ownerBasePath(kind: OwnerKind, id: string): string {
  const prefix = kind === "article" ? "articles" : "issues";
  return `${prefix}/${encodeURIComponent(id)}/comments`;
}

export class CommentsService {
  private readonly ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.ctx = ctx;
  }

  /**
   * Lists comments on an issue or article, oldest first.
   */
  async list(
    owner: OwnerInput,
    opts: ListCommentsOptions,
  ): Promise<PageResult<Record<string, unknown>>> {
    const at = parseOwner(owner);
    const page = parsePage(opts?.page);
    const requested = parseFields(opts?.fields ?? "");
    const basePath = ownerBasePath(at.kind, at.id);
    const fieldsParam = formatFields(requested);
    return fetchPageList({
      plural: "comments",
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
      mapItem: (decoded, raw) => projectObject(decoded, requested, raw),
    });
  }

  /**
   * Creates a comment on an issue or article and verifies the returned text.
   */
  async create(
    owner: OwnerInput,
    text: string,
    opts: WriteOptions,
  ): Promise<Record<string, unknown>> {
    const at = parseOwner(owner);
    rejectReplaced("the text of the comment", text, TEXT_OF_A_COMMENT);
    const requested = parseFields(opts?.fields ?? "");
    const asked = withFields(requested, { name: "id" }, { name: "text" });
    return this.ctx.transport.writeJson({
      method: "POST",
      path: ownerBasePath(at.kind, at.id),
      query: { fields: formatFields(asked) },
      body: { text },
      expectList: false,
      signal: opts.signal,
      verify: (decoded) => {
        const wrong: Mismatch[] = [];
        textMismatch(wrong, "text", text, decoded.objects[0]!["text"]);
        throwIfMismatch(decoded, wrong, { comment: responseId(decoded, "id") });
      },
      output: (decoded) => projectObject(decoded, requested, decoded.objects[0]!),
    });
  }

  /**
   * Updates a comment on an issue or article.
   * For issue comments, checks first that the comment has not been soft-deleted.
   */
  async update(
    owner: OwnerInput,
    commentId: string,
    text: string,
    opts: WriteOptions,
  ): Promise<Record<string, unknown>> {
    const at = parseOwner(owner);
    const which = parseChildId(commentId, "comment");
    rejectReplaced("the text of the comment", text, TEXT_OF_A_COMMENT);
    const requested = parseFields(opts?.fields ?? "");
    const commentPath = `${ownerBasePath(at.kind, at.id)}/${encodeURIComponent(which)}`;

    if (at.kind === "issue") {
      const check = await this.ctx.transport.readJson({
        path: commentPath,
        query: { fields: "deleted" },
        expectList: false,
        signal: opts.signal,
      });
      const gone = check.objects[0]!["deleted"];
      if (typeof gone !== "boolean") {
        throw decodedInvalid(
          check,
          "whether a comment is deleted arrived as neither true nor false",
        );
      }
      if (gone) {
        throw decodedFault(check, "bad_usage", DELETED_COMMENT_MESSAGE, { comment: which });
      }
    }

    const asked = withFields(requested, { name: "text" });
    return this.ctx.transport.writeJson({
      method: "POST",
      path: commentPath,
      query: { fields: formatFields(asked) },
      body: { text },
      expectList: false,
      signal: opts.signal,
      verify: (decoded) => {
        const wrong: Mismatch[] = [];
        textMismatch(wrong, "text", text, decoded.objects[0]!["text"]);
        throwIfMismatch(decoded, wrong, { comment: which });
      },
      output: (decoded) => projectObject(decoded, requested, decoded.objects[0]!),
    });
  }

  /**
   * Deletes a comment on an issue or article.
   */
  async delete(
    owner: OwnerInput,
    commentId: string,
    opts?: RequestOptions,
  ): Promise<{ id: string }> {
    const at = parseOwner(owner);
    const which = parseChildId(commentId, "comment");
    await this.ctx.transport.writeEmpty({
      method: "DELETE",
      path: `${ownerBasePath(at.kind, at.id)}/${encodeURIComponent(which)}`,
      signal: opts?.signal,
    });
    return { id: which };
  }
}
