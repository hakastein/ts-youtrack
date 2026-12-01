import { YouTrackError, type ErrorCode, type ErrorDetails } from "./errors.js";
export type FetchFn = typeof fetch;
export interface RequestOptions {
    readonly signal?: AbortSignal;
}
export interface RawRequestOptions {
    readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    /**
     * Path relative to `<address>/api/` (e.g. `issues/DEV-1` or `/issues/DEV-1`).
     */
    readonly path: string;
    /**
     * Query parameters. Array values emit repeated keys (e.g. `customFields=A&customFields=B`).
     */
    readonly query?: Record<string, string | number | boolean | readonly string[] | undefined>;
    /**
     * JSON body (object/array/etc.), FormData, string, or Uint8Array.
     * Plain objects and arrays are serialized with JSON.stringify and `Content-Type: application/json`.
     */
    readonly body?: unknown;
    readonly headers?: Record<string, string>;
    /**
     * Override whether this call is treated as a write for `write_uncertain` / `afterWrite` classification.
     * Defaults to `method !== "GET"`.
     */
    readonly isWrite?: boolean;
    /**
     * If true, expects an empty response body (throws `upstream_invalid` after write if non-empty).
     */
    readonly expectEmpty?: boolean;
    readonly signal?: AbortSignal;
}
export interface DecodedResponse {
    readonly method: string;
    readonly url: string;
    readonly status: number;
    readonly bodyText: string;
    readonly data: unknown;
    readonly objects: Record<string, unknown>[];
    readonly address: URL;
}
export interface RawResponse<T = unknown> {
    readonly status: number;
    readonly headers: Headers;
    readonly url: string;
    readonly bodyText: string;
    readonly data: T;
}
export declare function readableQuery(query: string): string;
export declare function formatRequestDetail(method: string, fullUrl: string): string;
export declare function is2xx(status: number): boolean;
export declare function is5xx(status: number): boolean;
export declare function buildResponseDetails(method: string, url: string, status: number): ErrorDetails;
export declare function shapeFailure(method: string, url: string, status: number, bodyText: string, message: string): YouTrackError;
export declare function notFoundAs(err: unknown, message: string): never;
export interface TransportConfig {
    readonly address: URL;
    readonly token: string;
    readonly fetchFn: FetchFn;
    readonly timeoutMs?: number;
}
/**
 * Low-level HTTP transport over native `fetch`.
 *
 * - Always sets `redirect: "manual"`.
 * - Never performs hidden retries.
 * - Attaches `Authorization: Bearer <token>` and `Accept: application/json`.
 * - Distinguishes `upstream_failed` from `write_uncertain` and `afterWrite`.
 */
export declare class Transport {
    readonly address: URL;
    private readonly apiBaseUrl;
    private readonly token;
    private readonly fetchFn;
    private readonly timeoutMs;
    constructor(config: TransportConfig);
    buildApiUrl(path: string, query?: Record<string, string | number | boolean | readonly string[] | undefined>): string;
    resolveInstanceUrl(relativePath: string): string;
    private combineSignals;
    private prepareBody;
    private execute;
    /**
     * Performs a read request expecting either a JSON object or an array of JSON objects.
     */
    readJson(options: {
        method?: "GET" | "POST";
        path: string;
        query?: Record<string, string | number | boolean | readonly string[] | undefined>;
        body?: unknown;
        expectList: boolean;
        signal?: AbortSignal;
    }): Promise<DecodedResponse>;
    /**
     * Performs a write request expecting a JSON response object or array,
     * runs optional verification & output mapping, and marks post-2xx failures with `afterWrite: true`.
     */
    writeJson<T>(options: {
        method?: "POST" | "PUT" | "PATCH";
        path: string;
        query?: Record<string, string | number | boolean | readonly string[] | undefined>;
        body?: unknown;
        expectList: boolean;
        signal?: AbortSignal;
        verify?: (decoded: DecodedResponse) => void;
        output: (decoded: DecodedResponse) => T | Promise<T>;
    }): Promise<T>;
    /**
     * Performs a write (typically DELETE) expecting HTTP 200 and an empty body.
     */
    writeEmpty(options: {
        method: "DELETE" | "POST" | "PUT";
        path: string;
        query?: Record<string, string | number | boolean | readonly string[] | undefined>;
        body?: unknown;
        signal?: AbortSignal;
    }): Promise<void>;
    /**
     * Downloads raw binary bytes from an absolute URL (such as a signed attachment URL)
     * or an instance-relative path.
     */
    downloadBinary(targetUrl: string, options?: {
        signal?: AbortSignal;
        sendAuth?: boolean;
    }): Promise<{
        data: Uint8Array;
        contentType: string | null;
        contentLength: number | null;
        url: string;
    }>;
    /**
     * Escape hatch for arbitrary YouTrack REST API calls over the same transport,
     * auth header, timeout, and error classification.
     */
    rawRequest<T = unknown>(options: RawRequestOptions): Promise<RawResponse<T>>;
    private decodeJsonResponse;
}
export declare function decodedSent(decoded: DecodedResponse): string;
export declare function decodedInvalid(decoded: DecodedResponse, message: string): YouTrackError;
export declare function decodedFault(decoded: DecodedResponse, code: ErrorCode, message: string, extra?: ErrorDetails): YouTrackError;
//# sourceMappingURL=transport.d.ts.map