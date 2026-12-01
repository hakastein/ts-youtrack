import { YouTrackError, quote } from "../errors.js";
import {
  findFieldPath,
  formatFields,
  parseFields,
  withFields,
  type RequestedField,
} from "../fields-expr.js";
import {
  ALL_RECORDS_WINDOW,
  emptyMismatch,
  emptyObjectMismatch,
  fetchPageList,
  isPlainObject,
  memberOf,
  projectObject,
  readReadableId,
  responseId,
  textMismatch,
  throwIfMismatch,
  type Mismatch,
} from "../normalize.js";
import { parsePage, type Page, type PageResult } from "../page.js";
import {
  decodedFault,
  decodedInvalid,
  type DecodedResponse,
  type RequestOptions,
} from "../transport.js";
import {
  LINE_BREAK_REWRITES,
  equalFold,
  parseArticleId,
  parseProjectCode,
  rejectReplaced,
  rejectRewritten,
  type ArticleId,
} from "../validation.js";
import {
  checkCommentsSelection,
  extractSelectedComments,
  mergeCommentsField,
  type CommentsSelection,
  type WriteOptions,
} from "./comments.js";
import type { ServiceContext } from "./context.js";

export interface ShowArticleOptions extends RequestOptions {
  readonly fields: string;
  readonly comments?: CommentsSelection;
}

export interface ListArticlesOptions extends RequestOptions {
  readonly fields: string;
  readonly page?: Page;
}

export interface ArticleInput {
  readonly summary: string;
  readonly content?: string;
  readonly parent?: ArticleId;
}

export interface ArticleUpdate {
  readonly summary?: string;
  readonly content?: string;
  readonly parent?: ArticleId;
  readonly clearContent?: boolean;
  readonly clearParent?: boolean;
}

const TITLE_OF_AN_ARTICLE = "the title of the article";
const CONTENT_OF_AN_ARTICLE = "the content of the article";
const EMPTY_TITLE = "is empty, and YouTrack files no article without a title";
const EMPTY_CONTENT =
  "is empty, and YouTrack keeps empty content as none: an update empties the content outright " +
  "when it is asked to, and leaves content it is not given as the article holds it";
const NOTHING_TO_WRITE =
  "the call writes nothing into the article: an update is given a title, content " +
  "or a parent to write, or content or a parent to take away, and a part it is given none of is left as the " +
  "article holds it";
const CONTENT_BOTH_WAYS = "the call both writes the content of the article and empties it";
const PARENT_BOTH_WAYS = "the call both puts the article under a parent and takes its parent away";
const CREATE_ACROSS_PROJECTS =
  "the parent the call names is an article of another project, and YouTrack would " +
  "file the new article in the project of the parent rather than in the one the call names";
const UPDATE_ACROSS_PROJECTS =
  "the parent the call names is an article of another project, and an article " +
  "hangs from a parent of its own project alone";
const ANCESTOR_CYCLE =
  "the article under article stands twice in the line of parents the server answered with, and no article hangs from itself";
const BROKEN_ANCESTRY =
  "the server answered no parent for the article under article and no root above it either, and a line read on from there would be read from the same place again";

const ANCESTORS_PER_REQUEST = 10;

interface ArticleRef {
  readonly id: string;
  readonly readable: string;
  readonly project: string;
  readonly response: DecodedResponse;
}

interface AncestorStep {
  readonly id: string;
  readonly readable: string;
}

function rejectCommentsField(expression: string, requested: readonly RequestedField[]): void {
  const path = findFieldPath("comments", requested);
  if (path !== null) {
    throw new YouTrackError(
      "bad_usage",
      `fields ${quote(expression)}: ${path} holds the comments of an article, which come a record at a time in a list of its comments, and with the article itself in a read of it that asks for them`,
    );
  }
}

function readArticleRef(decoded: DecodedResponse, what: string): ArticleRef {
  const readable = readReadableId(decoded, "article", what);
  const obj = decoded.objects[0]!;
  const id = obj["id"];
  const code = memberOf(obj["project"], "shortName");
  if (typeof id !== "string" || typeof code !== "string") {
    throw decodedInvalid(decoded, "the id or the project of the article is not text");
  }
  return { id, readable, project: code, response: decoded };
}

function ancestorFieldsExpr(): string {
  let inner = "";
  for (let i = 0; i < ANCESTORS_PER_REQUEST; i++) {
    inner = inner === "" ? "parentArticle(id,idReadable)" : `parentArticle(id,idReadable,${inner})`;
  }
  return `id,idReadable,project(shortName),${inner}`;
}

export class ArticlesService {
  private readonly ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.ctx = ctx;
  }

  async show(id: ArticleId, opts: ShowArticleOptions): Promise<Record<string, unknown>> {
    const articleId = parseArticleId(id);
    const requested = parseFields(opts?.fields ?? "");
    rejectCommentsField(opts.fields, requested);
    checkCommentsSelection(opts.comments);
    const asked = mergeCommentsField("article", requested, opts.comments);
    const decoded = await this.ctx.transport.readJson({
      path: `articles/${encodeURIComponent(articleId)}`,
      query: { fields: formatFields(asked) },
      expectList: false,
      signal: opts.signal,
    });
    const obj = decoded.objects[0]!;
    const out = projectObject(decoded, requested, obj);
    const comments = extractSelectedComments("article", decoded, obj, opts.comments);
    if (comments !== undefined) {
      out["comments"] = comments;
    }
    return out;
  }

  async list(
    query: string,
    opts: ListArticlesOptions,
  ): Promise<PageResult<Record<string, unknown>>> {
    rejectRewritten("the query", query);
    const page = parsePage(opts?.page);
    const requested = parseFields(opts?.fields ?? "");
    rejectCommentsField(opts.fields, requested);
    const fieldsParam = formatFields(requested);
    return fetchPageList({
      plural: "articles",
      page,
      fetchWindow: (w) =>
        this.ctx.transport.readJson({
          path: "articles",
          query: { query, fields: fieldsParam, $top: w.top, $skip: w.skip },
          expectList: true,
          signal: opts.signal,
        }),
      fetchAllIds: () =>
        this.ctx.transport.readJson({
          path: "articles",
          query: { query, fields: "id", $top: ALL_RECORDS_WINDOW.top },
          expectList: true,
          signal: opts.signal,
        }),
      mapItem: (decoded, raw) => projectObject(decoded, requested, raw),
    });
  }

  async children(
    parentId: ArticleId,
    opts: ListArticlesOptions,
  ): Promise<PageResult<Record<string, unknown>>> {
    const validParent = parseArticleId(parentId);
    const page = parsePage(opts?.page);
    const requested = parseFields(opts?.fields ?? "");
    rejectCommentsField(opts.fields, requested);
    const fieldsParam = formatFields(requested);
    const basePath = `articles/${encodeURIComponent(validParent)}/childArticles`;
    return fetchPageList({
      plural: "articles",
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

  async create(
    project: string,
    input: ArticleInput,
    opts: WriteOptions,
  ): Promise<Record<string, unknown>> {
    const code = parseProjectCode(project);
    rejectReplaced(TITLE_OF_AN_ARTICLE, input?.summary ?? "", EMPTY_TITLE, LINE_BREAK_REWRITES);
    const content = input.content ?? "";
    rejectRewritten(CONTENT_OF_AN_ARTICLE, content);
    if (input.parent !== undefined && input.parent !== "") {
      parseArticleId(input.parent);
    }
    const requested = parseFields(opts?.fields ?? "");
    rejectCommentsField(opts.fields, requested);

    let parent: ArticleRef | undefined;
    if (input.parent !== undefined && input.parent !== "") {
      parent = await this.readArticleToWrite(input.parent, "the parent a write names", opts.signal);
      if (!equalFold(parent.project, code)) {
        throw decodedFault(parent.response, "bad_usage", CREATE_ACROSS_PROJECTS, {
          project: code,
          parent: parent.readable,
          parent_project: parent.project,
        });
      }
    }

    const body: Record<string, unknown> = {
      project: { shortName: code },
      summary: input.summary,
    };
    if (content !== "") {
      body["content"] = content;
    }
    if (parent) {
      body["parentArticle"] = { id: parent.id };
    }

    const verifyFields: RequestedField[] = [
      { name: "idReadable" },
      { name: "summary" },
      { name: "content" },
      { name: "project", children: [{ name: "shortName" }] },
    ];
    if (parent) {
      verifyFields.push({ name: "parentArticle", children: [{ name: "idReadable" }] });
    }
    const asked = withFields(requested, ...verifyFields);

    return this.ctx.transport.writeJson({
      method: "POST",
      path: "articles",
      query: { fields: formatFields(asked) },
      body,
      expectList: false,
      signal: opts.signal,
      verify: (decoded) => {
        const article = decoded.objects[0]!;
        const wrong: Mismatch[] = [];
        textMismatch(wrong, "summary", input.summary, article["summary"]);
        if (content !== "") {
          textMismatch(wrong, "content", content, article["content"]);
        }
        const projShort = memberOf(article["project"], "shortName");
        if (typeof projShort !== "string" || !equalFold(projShort, code)) {
          wrong.push({ field: "project", expected: code, actual: projShort ?? null });
        }
        if (parent) {
          const parentReadable = memberOf(article["parentArticle"], "idReadable");
          if (parentReadable !== parent.readable) {
            wrong.push({
              field: "parentArticle",
              expected: parent.readable,
              actual: parentReadable ?? null,
            });
          }
        }
        throwIfMismatch(decoded, wrong, { article: responseId(decoded, "idReadable") });
      },
      output: (decoded) => projectObject(decoded, requested, decoded.objects[0]!),
    });
  }

  async update(
    id: ArticleId,
    input: ArticleUpdate,
    opts: WriteOptions,
  ): Promise<Record<string, unknown>> {
    const articleId = parseArticleId(id);
    const hasChange =
      input.summary !== undefined ||
      input.content !== undefined ||
      input.parent !== undefined ||
      Boolean(input.clearContent) ||
      Boolean(input.clearParent);
    if (!hasChange) {
      throw new YouTrackError("bad_usage", NOTHING_TO_WRITE);
    }
    if (input.clearContent && input.content !== undefined) {
      throw new YouTrackError("bad_usage", CONTENT_BOTH_WAYS);
    }
    if (input.clearParent && input.parent !== undefined) {
      throw new YouTrackError("bad_usage", PARENT_BOTH_WAYS);
    }
    if (input.parent !== undefined) {
      parseArticleId(input.parent);
    }
    if (input.summary !== undefined) {
      rejectReplaced(TITLE_OF_AN_ARTICLE, input.summary, EMPTY_TITLE, LINE_BREAK_REWRITES);
    }
    if (input.content !== undefined) {
      rejectReplaced(CONTENT_OF_AN_ARTICLE, input.content, EMPTY_CONTENT);
    }
    const requested = parseFields(opts?.fields ?? "");
    rejectCommentsField(opts.fields, requested);

    const article = await this.readArticleToWrite(articleId, "an update", opts.signal);
    let newParent: ArticleRef | undefined;
    if (input.parent !== undefined) {
      const { parent, line } = await this.readAncestors(input.parent, opts.signal);
      if (!equalFold(parent.project, article.project)) {
        throw decodedFault(parent.response, "bad_usage", UPDATE_ACROSS_PROJECTS, {
          project: article.project,
          parent: parent.readable,
          parent_project: parent.project,
        });
      }
      const cycleIdx = line.findIndex((step) => step.id === article.id);
      if (cycleIdx >= 0) {
        throw decodedFault(
          parent.response,
          "bad_usage",
          "the parent the call names is the article itself or one written under it, and chain runs from the parent up to the article: an article hangs from no line of its own",
          {
            article: article.readable,
            parent: parent.readable,
            chain: line.slice(0, cycleIdx + 1).map((s) => s.readable),
          },
        );
      }
      newParent = parent;
    }

    const body: Record<string, unknown> = {};
    const verifyFields: RequestedField[] = [{ name: "idReadable" }];
    if (input.summary !== undefined) {
      body["summary"] = input.summary;
      verifyFields.push({ name: "summary" });
    }
    if (input.clearContent) {
      body["content"] = null;
      verifyFields.push({ name: "content" });
    } else if (input.content !== undefined) {
      body["content"] = input.content;
      verifyFields.push({ name: "content" });
    }
    if (input.clearParent) {
      body["parentArticle"] = null;
      verifyFields.push({ name: "parentArticle", children: [{ name: "idReadable" }] });
    } else if (newParent) {
      body["parentArticle"] = { id: newParent.id };
      verifyFields.push({ name: "parentArticle", children: [{ name: "idReadable" }] });
    }

    const asked = withFields(requested, ...verifyFields);
    return this.ctx.transport.writeJson({
      method: "POST",
      path: `articles/${encodeURIComponent(article.readable)}`,
      query: { fields: formatFields(asked) },
      body,
      expectList: false,
      signal: opts.signal,
      verify: (decoded) => {
        const updated = decoded.objects[0]!;
        const wrong: Mismatch[] = [];
        if (input.summary !== undefined) {
          textMismatch(wrong, "summary", input.summary, updated["summary"]);
        }
        if (input.content !== undefined) {
          textMismatch(wrong, "content", input.content, updated["content"]);
        } else if (input.clearContent) {
          emptyMismatch(wrong, "content", updated["content"]);
        }
        if (newParent) {
          const parentReadable = memberOf(updated["parentArticle"], "idReadable");
          if (parentReadable !== newParent.readable) {
            wrong.push({
              field: "parentArticle",
              expected: newParent.readable,
              actual: parentReadable ?? null,
            });
          }
        } else if (input.clearParent) {
          emptyObjectMismatch(wrong, "parentArticle", updated["parentArticle"], "idReadable");
        }
        throwIfMismatch(decoded, wrong, { article: responseId(decoded, "idReadable") });
      },
      output: (decoded) => projectObject(decoded, requested, decoded.objects[0]!),
    });
  }

  async delete(id: ArticleId, opts?: RequestOptions): Promise<{ idReadable: string }> {
    const articleId = parseArticleId(id);
    const decoded = await this.ctx.transport.readJson({
      path: `articles/${encodeURIComponent(articleId)}`,
      query: { fields: "idReadable" },
      expectList: false,
      signal: opts?.signal,
    });
    const readable = readReadableId(decoded, "article", "a deletion");
    await this.ctx.transport.writeEmpty({
      method: "DELETE",
      path: `articles/${encodeURIComponent(readable)}`,
      signal: opts?.signal,
    });
    return { idReadable: readable };
  }

  private async readArticleToWrite(
    id: string,
    what: string,
    signal?: AbortSignal,
  ): Promise<ArticleRef> {
    const decoded = await this.ctx.transport.readJson({
      path: `articles/${encodeURIComponent(id)}`,
      query: { fields: "id,idReadable,project(shortName)" },
      expectList: false,
      signal,
    });
    return readArticleRef(decoded, what);
  }

  private async readAncestors(
    id: string,
    signal?: AbortSignal,
  ): Promise<{ parent: ArticleRef; line: AncestorStep[] }> {
    const fieldsExpr = ancestorFieldsExpr();
    let parent: ArticleRef | undefined;
    const line: AncestorStep[] = [];
    let at = id;

    for (;;) {
      const decoded = await this.ctx.transport.readJson({
        path: `articles/${encodeURIComponent(at)}`,
        query: { fields: fieldsExpr },
        expectList: false,
        signal,
      });
      if (!parent) {
        parent = readArticleRef(decoded, "the parent a write names");
        line.push({ id: parent.id, readable: parent.readable });
      }
      const readBefore = line.length;
      let cursor: Record<string, unknown> = decoded.objects[0]!;
      let reachedRoot = false;
      for (;;) {
        if (!("parentArticle" in cursor)) {
          if (line.length === readBefore) {
            throw decodedFault(decoded, "upstream_invalid", BROKEN_ANCESTRY, {
              article: line[readBefore - 1]!.readable,
            });
          }
          break;
        }
        const nextVal = cursor["parentArticle"];
        if (nextVal === null) {
          reachedRoot = true;
          break;
        }
        if (!isPlainObject(nextVal)) {
          throw decodedInvalid(decoded, "the parent of an article is neither an object nor null");
        }
        const pId = nextVal["id"];
        const pReadable = nextVal["idReadable"];
        if (typeof pId !== "string" || typeof pReadable !== "string") {
          throw decodedInvalid(decoded, "the id or the readable id of an ancestor is not text");
        }
        if (line.some((s) => s.id === pId)) {
          throw decodedFault(decoded, "upstream_invalid", ANCESTOR_CYCLE, {
            article: pReadable,
          });
        }
        line.push({ id: pId, readable: pReadable });
        cursor = nextVal;
      }
      if (reachedRoot) {
        return { parent, line };
      }
      at = line[line.length - 1]!.id;
    }
  }
}
