import { YouTrackError, quote } from "../errors.js";
import { formatFields, parseFields, withFields } from "../fields-expr.js";
import {
  ALL_RECORDS_WINDOW,
  fetchPageList,
  isPlainObject,
  parseSafeInt,
  projectObject,
  readReadableIdAt,
  resolveInstanceUrlField,
  responseId,
  textMismatch,
  throwIfMismatch,
  type Mismatch,
} from "../normalize.js";
import { parsePage, type Page, type PageResult } from "../page.js";
import { decodedFault, decodedInvalid, type RequestOptions } from "../transport.js";
import {
  parseChildId,
  parseOwner,
  rewrittenReason,
  type OwnerInput,
  type OwnerKind,
} from "../validation.js";
import type { WriteOptions } from "./comments.js";
import type { ServiceContext } from "./context.js";

export interface ListAttachmentsOptions extends RequestOptions {
  readonly fields: string;
  readonly page?: Page;
}

export interface AttachmentUpload {
  readonly name: string;
  readonly content: Uint8Array | ArrayBuffer | Blob | string;
  readonly contentType?: string;
}

export interface DownloadedAttachment {
  readonly data: Uint8Array;
  readonly contentType: string | null;
  readonly contentLength: number | null;
  readonly url: string;
  readonly name?: string;
}

export interface DeletedAttachment {
  readonly id: string;
  readonly name: string;
  readonly issue?: { readonly idReadable: string };
  readonly article?: { readonly idReadable: string };
}

const FILE_PART = "files[0]";
const MAX_TRIMMED_CODE = 0x20;

function checkFileName(name: string): void {
  if (name === "") {
    throw new YouTrackError("bad_usage", "the file to attach has no name to be filed under");
  }
  const baseReason = rewrittenReason("its name", name);
  let because = baseReason;
  if (because === "") {
    if (name.includes("\\")) {
      because = "it holds a backslash, and YouTrack keeps only what stands after the last one";
    } else if (name.includes('"')) {
      because =
        "it holds a double quote, which the form carries escaped with a backslash, and YouTrack keeps only what stands after that backslash";
    } else if (name.includes("\r") || name.includes("\n")) {
      because =
        "it holds a carriage return or a line feed, which the form carries as %0D or %0A, and YouTrack keeps those four characters";
    } else {
      const chars = Array.from(name);
      const first = chars[0]!.codePointAt(0)!;
      const last = chars[chars.length - 1]!.codePointAt(0)!;
      if (first <= MAX_TRIMMED_CODE || last <= MAX_TRIMMED_CODE) {
        because = `it begins or ends with a character no greater than U+0020, which YouTrack trims away`;
      }
    }
  }
  if (because !== "") {
    throw new YouTrackError(
      "bad_usage",
      `the file would be attached as ${quote(name)}, and ${because}. Attach a copy of it made under another name`,
    );
  }
}

async function toBlobAndSize(
  content: AttachmentUpload["content"],
  contentType?: string,
): Promise<{ blob: Blob; byteLength: number }> {
  if (content === null || content === undefined) {
    throw new YouTrackError(
      "bad_usage",
      "the file to attach has nothing to read its bytes from, and an empty file is one whose reader ends at once",
    );
  }
  if (content instanceof Blob) {
    const blob =
      contentType && content.type !== contentType
        ? new Blob([await content.arrayBuffer()], { type: contentType })
        : content;
    return { blob, byteLength: blob.size };
  }
  if (typeof content === "string") {
    const bytes = new TextEncoder().encode(content);
    return {
      blob: new Blob([bytes], { type: contentType ?? "application/octet-stream" }),
      byteLength: bytes.byteLength,
    };
  }
  if (content instanceof ArrayBuffer) {
    return {
      blob: new Blob([content], { type: contentType ?? "application/octet-stream" }),
      byteLength: content.byteLength,
    };
  }
  // Uint8Array
  const copy = new Uint8Array(content.byteLength);
  copy.set(content);
  return {
    blob: new Blob([copy], { type: contentType ?? "application/octet-stream" }),
    byteLength: copy.byteLength,
  };
}

function ownerAttachmentsPath(kind: OwnerKind, id: string): string {
  const prefix = kind === "article" ? "articles" : "issues";
  return `${prefix}/${encodeURIComponent(id)}/attachments`;
}

export class AttachmentsService {
  private readonly ctx: ServiceContext;

  constructor(ctx: ServiceContext) {
    this.ctx = ctx;
  }

  /**
   * Lists attachments on an issue or article (including comment attachments).
   */
  async list(
    owner: OwnerInput,
    opts: ListAttachmentsOptions,
  ): Promise<PageResult<Record<string, unknown>>> {
    const at = parseOwner(owner);
    const page = parsePage(opts?.page);
    const requested = parseFields(opts?.fields ?? "");
    const basePath = ownerAttachmentsPath(at.kind, at.id);
    const fieldsParam = formatFields(requested);
    return fetchPageList({
      plural: "attachments",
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
   * Uploads an attachment via multipart `FormData` (`files[0]`) and verifies returned count,
   * file name, and byte size.
   */
  async create(
    owner: OwnerInput,
    file: AttachmentUpload,
    opts: WriteOptions,
  ): Promise<Record<string, unknown>> {
    const at = parseOwner(owner);
    if (!file || typeof file !== "object") {
      throw new YouTrackError("bad_usage", "the file to attach has no name to be filed under");
    }
    checkFileName(file.name);
    const { blob, byteLength } = await toBlobAndSize(file.content, file.contentType);
    const requested = parseFields(opts?.fields ?? "");
    const checked = withFields(requested, { name: "id" }, { name: "name" }, { name: "size" });

    const form = new FormData();
    form.append(FILE_PART, blob, file.name);

    return this.ctx.transport.writeJson({
      method: "POST",
      path: ownerAttachmentsPath(at.kind, at.id),
      query: { fields: formatFields(checked) },
      body: form,
      expectList: true,
      signal: opts.signal,
      verify: (decoded) => {
        if (decoded.objects.length !== 1) {
          throw decodedFault(
            decoded,
            "upstream_invalid",
            "one file was sent and the answer carries something other than the one attachment it was filed as",
            { actual_count: decoded.objects.length, upstream_body: decoded.bodyText },
          );
        }
        const filed = decoded.objects[0]!;
        const wrong: Mismatch[] = [];
        textMismatch(wrong, "name", file.name, filed["name"]);
        const size = parseSafeInt(filed["size"]);
        if (!size.ok || size.value !== byteLength) {
          wrong.push({
            field: "size",
            expected: byteLength,
            actual: filed["size"] === undefined ? null : filed["size"],
          });
        }
        throwIfMismatch(decoded, wrong, { attachment: responseId(decoded, "id") });
      },
      output: (decoded) => projectObject(decoded, requested, decoded.objects[0]!),
    });
  }

  /**
   * Reads the attachment metadata, then deletes it at the readable owner ID returned by the server.
   */
  async delete(
    owner: OwnerInput,
    attachmentId: string,
    opts?: RequestOptions,
  ): Promise<DeletedAttachment> {
    const at = parseOwner(owner);
    const fileId = parseChildId(attachmentId, "attachment");
    const ownerKey = at.kind;
    const fields = `id,name,${ownerKey}(idReadable)`;
    const decoded = await this.ctx.transport.readJson({
      path: `${ownerAttachmentsPath(at.kind, at.id)}/${encodeURIComponent(fileId)}`,
      query: { fields },
      expectList: false,
      signal: opts?.signal,
    });
    const obj = decoded.objects[0]!;
    if (obj["id"] !== fileId) {
      throw decodedInvalid(
        decoded,
        `the attachment asked for under id ${quote(fileId)} arrived under another id`,
      );
    }
    const name = obj["name"];
    if (typeof name !== "string") {
      throw decodedInvalid(decoded, "the name of the attachment arrived as something other than a string");
    }
    const holder = obj[ownerKey];
    if (!isPlainObject(holder)) {
      throw decodedInvalid(
        decoded,
        `the ${at.kind} the attachment hangs from arrived as something other than an object`,
      );
    }
    const readable = readReadableIdAt(decoded, holder, at.kind, "a deletion");
    await this.ctx.transport.writeEmpty({
      method: "DELETE",
      path: `${ownerAttachmentsPath(at.kind, readable)}/${encodeURIComponent(fileId)}`,
      signal: opts?.signal,
    });
    return at.kind === "issue"
      ? { id: fileId, name, issue: { idReadable: readable } }
      : { id: fileId, name, article: { idReadable: readable } };
  }

  /**
   * Downloads raw attachment bytes.
   *
   * Accepts either `(owner, attachmentId, opts?)` — which reads the attachment's signed `url`
   * and fetches its bytes — or `({ url }, opts?)` to fetch an already-known signed/relative URL.
   */
  async download(
    target: { readonly url: string },
    opts?: RequestOptions,
  ): Promise<DownloadedAttachment>;
  async download(
    owner: OwnerInput,
    attachmentId: string,
    opts?: RequestOptions,
  ): Promise<DownloadedAttachment>;
  async download(
    ownerOrTarget: OwnerInput | { readonly url: string },
    idOrOpts?: string | RequestOptions,
    maybeOpts?: RequestOptions,
  ): Promise<DownloadedAttachment> {
    if (
      typeof ownerOrTarget === "object" &&
      ownerOrTarget !== null &&
      "url" in ownerOrTarget
    ) {
      const opts = typeof idOrOpts === "object" ? idOrOpts : undefined;
      const rawUrl = ownerOrTarget.url;
      if (typeof rawUrl !== "string" || rawUrl === "") {
        throw new YouTrackError("bad_usage", "the attachment url is empty");
      }
      const isRelative = rawUrl.startsWith("/");
      return this.ctx.transport.downloadBinary(rawUrl, {
        signal: opts?.signal,
        sendAuth: isRelative,
      });
    }

    const at = parseOwner(ownerOrTarget);
    const attachmentId = typeof idOrOpts === "string" ? idOrOpts : "";
    const fileId = parseChildId(attachmentId, "attachment");
    const opts = maybeOpts;

    const decoded = await this.ctx.transport.readJson({
      path: `${ownerAttachmentsPath(at.kind, at.id)}/${encodeURIComponent(fileId)}`,
      query: { fields: "id,name,url" },
      expectList: false,
      signal: opts?.signal,
    });
    const obj = decoded.objects[0]!;
    const resolvedUrl = resolveInstanceUrlField(decoded, "url", obj["url"]);
    if (resolvedUrl === null) {
      throw decodedInvalid(decoded, "the attachment holds no url to download it from");
    }
    const name = typeof obj["name"] === "string" ? obj["name"] : undefined;
    const downloaded = await this.ctx.transport.downloadBinary(resolvedUrl, {
      signal: opts?.signal,
      sendAuth: true,
    });
    return name !== undefined ? { ...downloaded, name } : downloaded;
  }
}
