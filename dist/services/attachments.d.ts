import { type Page, type PageResult } from "../page.js";
import { type RequestOptions } from "../transport.js";
import { type OwnerInput } from "../validation.js";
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
    readonly issue?: {
        readonly idReadable: string;
    };
    readonly article?: {
        readonly idReadable: string;
    };
}
export declare class AttachmentsService {
    private readonly ctx;
    constructor(ctx: ServiceContext);
    /**
     * Lists attachments on an issue or article (including comment attachments).
     */
    list(owner: OwnerInput, opts: ListAttachmentsOptions): Promise<PageResult<Record<string, unknown>>>;
    /**
     * Uploads an attachment via multipart `FormData` (`files[0]`) and verifies returned count,
     * file name, and byte size.
     */
    create(owner: OwnerInput, file: AttachmentUpload, opts: WriteOptions): Promise<Record<string, unknown>>;
    /**
     * Reads the attachment metadata, then deletes it at the readable owner ID returned by the server.
     */
    delete(owner: OwnerInput, attachmentId: string, opts?: RequestOptions): Promise<DeletedAttachment>;
    /**
     * Downloads raw attachment bytes.
     *
     * Accepts either `(owner, attachmentId, opts?)` — which reads the attachment's signed `url`
     * and fetches its bytes — or `({ url }, opts?)` to fetch an already-known signed/relative URL.
     */
    download(target: {
        readonly url: string;
    }, opts?: RequestOptions): Promise<DownloadedAttachment>;
    download(owner: OwnerInput, attachmentId: string, opts?: RequestOptions): Promise<DownloadedAttachment>;
}
//# sourceMappingURL=attachments.d.ts.map