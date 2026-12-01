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

const DEFAULT_TIMEOUT_MS = 60_000;
const NOT_ONE_VALUE = "the answer is not one JSON value";

const UNSENT_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ERR_INVALID_URL",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

export function readableQuery(query: string): string {
  return query
    .replace(/%24/gi, "$")
    .replace(/%28/gi, "(")
    .replace(/%29/gi, ")")
    .replace(/%2C/gi, ",");
}

export function formatRequestDetail(method: string, fullUrl: string): string {
  const qIdx = fullUrl.indexOf("?");
  if (qIdx < 0) {
    return `${method} ${fullUrl}`;
  }
  const base = fullUrl.slice(0, qIdx);
  const qs = fullUrl.slice(qIdx + 1);
  return `${method} ${base}?${readableQuery(qs)}`;
}

export function is2xx(status: number): boolean {
  return status >= 200 && status < 300;
}

export function is5xx(status: number): boolean {
  return status >= 500 && status < 600;
}

function statusRejectsWrite(status: number): boolean {
  return !is2xx(status) && !is5xx(status);
}

function statusCode(status: number): { code: ErrorCode; named: boolean } {
  if (status === 400) {
    return { code: "rejected", named: true };
  }
  if (status === 401 || status === 403) {
    return { code: "denied", named: true };
  }
  if (status === 404) {
    return { code: "not_found", named: true };
  }
  if (is5xx(status)) {
    return { code: "upstream_failed", named: true };
  }
  return { code: "upstream_failed", named: false };
}

function parseJsonSafe(bodyText: string): { value: unknown; isJson: boolean } {
  if (bodyText.trim() === "") {
    return { value: undefined, isJson: false };
  }
  try {
    return { value: JSON.parse(bodyText), isJson: true };
  } catch {
    return { value: undefined, isJson: false };
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isYouTrackErrorJson(tree: unknown): boolean {
  return isPlainObject(tree) && typeof tree["error"] === "string";
}

function extractErrorCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) {
    return undefined;
  }
  const rec = err as { code?: unknown; cause?: unknown };
  if (typeof rec.code === "string") {
    return rec.code;
  }
  if (rec.cause !== undefined && rec.cause !== err) {
    return extractErrorCode(rec.cause);
  }
  return undefined;
}

function isDefinitelyUnsent(err: unknown, abortedBeforeFetch: boolean): boolean {
  if (abortedBeforeFetch) {
    return true;
  }
  const code = extractErrorCode(err);
  return code !== undefined && UNSENT_ERROR_CODES.has(code);
}

function errorMessageOf(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

export function buildResponseDetails(method: string, url: string, status: number): ErrorDetails {
  return {
    request: formatRequestDetail(method, url),
    upstream_status: status,
  };
}

export function shapeFailure(
  method: string,
  url: string,
  status: number,
  bodyText: string,
  message: string,
): YouTrackError {
  return new YouTrackError("upstream_invalid", message, {
    details: {
      ...buildResponseDetails(method, url, status),
      upstream_body: bodyText,
    },
  });
}

function statusFailure(
  method: string,
  url: string,
  status: number,
  tree: unknown,
  bodyText: string,
): YouTrackError {
  const { code, named } = statusCode(status);
  const details = buildResponseDetails(method, url, status);
  const said = isPlainObject(tree) ? tree : null;
  let carried = 0;
  if (said) {
    if (typeof said["error"] === "string") {
      details["upstream_error"] = said["error"];
      carried++;
    }
    if (typeof said["error_description"] === "string") {
      details["upstream_message"] = said["error_description"];
      carried++;
    }
  }
  if (!named || said === null || Object.keys(said).length > carried) {
    details["upstream_body"] = bodyText;
  }
  return new YouTrackError(code, `the server answered with status ${status}`, { details });
}

function answerFailure(
  method: string,
  url: string,
  status: number,
  bodyText: string,
  tree: unknown,
  isJson: boolean,
): YouTrackError | null {
  if (!isJson && !is5xx(status)) {
    return shapeFailure(method, url, status, bodyText, NOT_ONE_VALUE);
  }
  if (status !== 200) {
    return statusFailure(method, url, status, tree, bodyText);
  }
  return null;
}

function writeStatusFailure(
  method: string,
  url: string,
  status: number,
  bodyText: string,
): YouTrackError | null {
  if (status === 200) {
    return null;
  }
  const { value: tree, isJson } = parseJsonSafe(bodyText);
  const answeredByProxy = is5xx(status) && !isYouTrackErrorJson(tree);
  if (answeredByProxy) {
    return new YouTrackError(
      "write_uncertain",
      `something other than YouTrack answered the write with status ${status}`,
      {
        details: {
          ...buildResponseDetails(method, url, status),
          upstream_body: bodyText,
        },
      },
    );
  }
  const fault = answerFailure(method, url, status, bodyText, tree, isJson)!;
  return is2xx(status) ? fault.markedAfterWrite() : fault;
}

function decodeObjects(tree: unknown, expectList: boolean): Record<string, unknown>[] | null {
  if (expectList) {
    if (!Array.isArray(tree)) {
      return null;
    }
    const out: Record<string, unknown>[] = [];
    for (const item of tree) {
      if (!isPlainObject(item)) {
        return null;
      }
      out.push(item);
    }
    return out;
  }
  if (!isPlainObject(tree)) {
    return null;
  }
  return [tree];
}

export function notFoundAs(err: unknown, message: string): never {
  if (err instanceof YouTrackError && err.code === "not_found") {
    throw new YouTrackError("not_found", message, {
      details: err.details,
      afterWrite: err.afterWrite,
      cause: err.cause,
    });
  }
  throw err;
}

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
export class Transport {
  readonly address: URL;
  private readonly apiBaseUrl: string;
  private readonly token: string;
  private readonly fetchFn: FetchFn;
  private readonly timeoutMs: number;

  constructor(config: TransportConfig) {
    this.address = config.address;
    const base = config.address.toString().replace(/\/+$/, "");
    this.apiBaseUrl = `${base}/api/`;
    this.token = config.token;
    this.fetchFn = config.fetchFn;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  buildApiUrl(
    path: string,
    query?: Record<string, string | number | boolean | readonly string[] | undefined>,
  ): string {
    const cleanPath = path.replace(/^\/+/, "");
    const url = new URL(cleanPath, this.apiBaseUrl);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined) {
          continue;
        }
        if (Array.isArray(value)) {
          for (const item of value) {
            url.searchParams.append(key, item);
          }
        } else {
          url.searchParams.set(key, String(value));
        }
      }
    }
    return url.toString();
  }

  resolveInstanceUrl(relativePath: string): string {
    return new URL(relativePath, this.address).toString();
  }

  private combineSignals(callerSignal?: AbortSignal): AbortSignal {
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    if (!callerSignal) {
      return timeoutSignal;
    }
    return AbortSignal.any([callerSignal, timeoutSignal]);
  }

  private prepareBody(
    body: unknown,
    headers: Headers,
  ): BodyInit | undefined {
    if (body === undefined) {
      return undefined;
    }
    if (body instanceof FormData) {
      // Let fetch set multipart boundary header automatically.
      return body;
    }
    if (body instanceof Uint8Array || body instanceof ArrayBuffer || body instanceof Blob) {
      return body as BodyInit;
    }
    if (typeof body === "string") {
      if (!headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
      }
      return body;
    }
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    return JSON.stringify(body);
  }

  private async execute(
    method: string,
    url: string,
    options: {
      body?: unknown;
      headers?: Record<string, string>;
      isWrite: boolean;
      signal?: AbortSignal;
      authorize?: boolean;
      acceptJson?: boolean;
    },
  ): Promise<{ response: Response; bodyText: string }> {
    const headers = new Headers(options.headers);
    if (options.authorize !== false) {
      headers.set("Authorization", `Bearer ${this.token}`);
    }
    if (options.acceptJson !== false && !headers.has("Accept")) {
      headers.set("Accept", "application/json");
    }

    const bodyInit = this.prepareBody(options.body, headers);
    const abortedBeforeFetch = Boolean(options.signal?.aborted);
    const signal = this.combineSignals(options.signal);

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method,
        headers,
        body: bodyInit,
        redirect: "manual",
        signal,
      });
    } catch (err) {
      const code: ErrorCode =
        options.isWrite && !isDefinitelyUnsent(err, abortedBeforeFetch)
          ? "write_uncertain"
          : "upstream_failed";
      throw new YouTrackError(code, errorMessageOf(err), {
        details: { request: formatRequestDetail(method, url) },
        cause: err,
      });
    }

    let bodyText: string;
    try {
      bodyText = await response.text();
    } catch (err) {
      const details = buildResponseDetails(method, url, response.status);
      if (options.isWrite && !statusRejectsWrite(response.status)) {
        details["upstream_body"] = "";
        throw new YouTrackError("write_uncertain", errorMessageOf(err), {
          details,
          cause: err,
        });
      }
      throw new YouTrackError("upstream_failed", errorMessageOf(err), {
        details,
        cause: err,
      });
    }

    return { response, bodyText };
  }

  /**
   * Performs a read request expecting either a JSON object or an array of JSON objects.
   */
  async readJson(options: {
    method?: "GET" | "POST";
    path: string;
    query?: Record<string, string | number | boolean | readonly string[] | undefined>;
    body?: unknown;
    expectList: boolean;
    signal?: AbortSignal;
  }): Promise<DecodedResponse> {
    const method = options.method ?? "GET";
    const url = this.buildApiUrl(options.path, options.query);
    const { response, bodyText } = await this.execute(method, url, {
      body: options.body,
      isWrite: false,
      signal: options.signal,
    });
    return this.decodeJsonResponse(method, url, response.status, bodyText, options.expectList);
  }

  /**
   * Performs a write request expecting a JSON response object or array,
   * runs optional verification & output mapping, and marks post-2xx failures with `afterWrite: true`.
   */
  async writeJson<T>(options: {
    method?: "POST" | "PUT" | "PATCH";
    path: string;
    query?: Record<string, string | number | boolean | readonly string[] | undefined>;
    body?: unknown;
    expectList: boolean;
    signal?: AbortSignal;
    verify?: (decoded: DecodedResponse) => void;
    output: (decoded: DecodedResponse) => T | Promise<T>;
  }): Promise<T> {
    const method = options.method ?? "POST";
    const url = this.buildApiUrl(options.path, options.query);
    const { response, bodyText } = await this.execute(method, url, {
      body: options.body,
      isWrite: true,
      signal: options.signal,
    });
    const statusErr = writeStatusFailure(method, url, response.status, bodyText);
    if (statusErr) {
      throw statusErr;
    }
    const markIf2xx = (err: unknown): never => {
      if (err instanceof YouTrackError && is2xx(response.status)) {
        throw err.markedAfterWrite();
      }
      throw err;
    };
    let decoded: DecodedResponse;
    try {
      decoded = this.decodeJsonResponse(method, url, response.status, bodyText, options.expectList);
    } catch (err) {
      return markIf2xx(err);
    }
    try {
      if (options.verify) {
        options.verify(decoded);
      }
      return await options.output(decoded);
    } catch (err) {
      return markIf2xx(err);
    }
  }

  /**
   * Performs a write (typically DELETE) expecting HTTP 200 and an empty body.
   */
  async writeEmpty(options: {
    method: "DELETE" | "POST" | "PUT";
    path: string;
    query?: Record<string, string | number | boolean | readonly string[] | undefined>;
    body?: unknown;
    signal?: AbortSignal;
  }): Promise<void> {
    const url = this.buildApiUrl(options.path, options.query);
    const { response, bodyText } = await this.execute(options.method, url, {
      body: options.body,
      isWrite: true,
      signal: options.signal,
    });
    const statusErr = writeStatusFailure(options.method, url, response.status, bodyText);
    if (statusErr) {
      throw statusErr;
    }
    if (bodyText.length > 0) {
      const err = shapeFailure(
        options.method,
        url,
        response.status,
        bodyText,
        "the answer carries a body, and this call is answered with none",
      );
      throw is2xx(response.status) ? err.markedAfterWrite() : err;
    }
  }

  /**
   * Downloads raw binary bytes from an absolute URL (such as a signed attachment URL)
   * or an instance-relative path.
   */
  async downloadBinary(
    targetUrl: string,
    options?: { signal?: AbortSignal; sendAuth?: boolean },
  ): Promise<{ data: Uint8Array; contentType: string | null; contentLength: number | null; url: string }> {
    const fullUrl = targetUrl.startsWith("/") ? this.resolveInstanceUrl(targetUrl) : targetUrl;
    const headers = new Headers();
    if (options?.sendAuth) {
      headers.set("Authorization", `Bearer ${this.token}`);
    }
    const signal = this.combineSignals(options?.signal);
    let response: Response;
    try {
      response = await this.fetchFn(fullUrl, {
        method: "GET",
        headers,
        redirect: "manual",
        signal,
      });
    } catch (err) {
      throw new YouTrackError("upstream_failed", errorMessageOf(err), {
        details: { request: formatRequestDetail("GET", fullUrl) },
        cause: err,
      });
    }

    if (response.status !== 200) {
      let bodyText = "";
      try {
        bodyText = await response.text();
      } catch (err) {
        throw new YouTrackError("upstream_failed", errorMessageOf(err), {
          details: buildResponseDetails("GET", fullUrl, response.status),
          cause: err,
        });
      }
      const { value: tree } = parseJsonSafe(bodyText);
      throw statusFailure("GET", fullUrl, response.status, tree, bodyText);
    }

    let buf: ArrayBuffer;
    try {
      buf = await response.arrayBuffer();
    } catch (err) {
      throw new YouTrackError("upstream_failed", errorMessageOf(err), {
        details: buildResponseDetails("GET", fullUrl, response.status),
        cause: err,
      });
    }

    const clHeader = response.headers.get("content-length");
    const contentLength = clHeader !== null && /^\d+$/.test(clHeader) ? Number(clHeader) : null;
    return {
      data: new Uint8Array(buf),
      contentType: response.headers.get("content-type"),
      contentLength,
      url: fullUrl,
    };
  }

  /**
   * Escape hatch for arbitrary YouTrack REST API calls over the same transport,
   * auth header, timeout, and error classification.
   */
  async rawRequest<T = unknown>(options: RawRequestOptions): Promise<RawResponse<T>> {
    const isWrite = options.isWrite ?? options.method !== "GET";
    const url = this.buildApiUrl(options.path, options.query);
    const { response, bodyText } = await this.execute(options.method, url, {
      body: options.body,
      headers: options.headers,
      isWrite,
      signal: options.signal,
    });

    if (isWrite) {
      const statusErr = writeStatusFailure(options.method, url, response.status, bodyText);
      if (statusErr) {
        throw statusErr;
      }
    }

    if (options.expectEmpty) {
      if (response.status !== 200) {
        const { value: tree, isJson } = parseJsonSafe(bodyText);
        throw answerFailure(options.method, url, response.status, bodyText, tree, isJson)!;
      }
      if (bodyText.length > 0) {
        const err = shapeFailure(
          options.method,
          url,
          response.status,
          bodyText,
          "the answer carries a body, and this call is answered with none",
        );
        throw isWrite && is2xx(response.status) ? err.markedAfterWrite() : err;
      }
      return {
        status: response.status,
        headers: response.headers,
        url,
        bodyText,
        data: undefined as T,
      };
    }

    if (bodyText === "" && response.status === 200 && options.method === "DELETE") {
      return {
        status: response.status,
        headers: response.headers,
        url,
        bodyText,
        data: undefined as T,
      };
    }

    const { value: tree, isJson } = parseJsonSafe(bodyText);
    const fault = answerFailure(options.method, url, response.status, bodyText, tree, isJson);
    if (fault) {
      throw isWrite && is2xx(response.status) ? fault.markedAfterWrite() : fault;
    }

    return {
      status: response.status,
      headers: response.headers,
      url,
      bodyText,
      data: tree as T,
    };
  }

  private decodeJsonResponse(
    method: string,
    url: string,
    status: number,
    bodyText: string,
    expectList: boolean,
  ): DecodedResponse {
    const { value: tree, isJson } = parseJsonSafe(bodyText);
    const fault = answerFailure(method, url, status, bodyText, tree, isJson);
    if (fault) {
      throw fault;
    }
    const objects = decodeObjects(tree, expectList);
    if (objects === null) {
      const message = expectList
        ? "the answer is not a JSON array of objects"
        : "the answer is not a JSON object";
      throw shapeFailure(method, url, status, bodyText, message);
    }
    return {
      method,
      url,
      status,
      bodyText,
      data: tree,
      objects,
      address: this.address,
    };
  }
}

export function decodedSent(decoded: DecodedResponse): string {
  return formatRequestDetail(decoded.method, decoded.url);
}

export function decodedInvalid(decoded: DecodedResponse, message: string): YouTrackError {
  return shapeFailure(decoded.method, decoded.url, decoded.status, decoded.bodyText, message);
}

export function decodedFault(
  decoded: DecodedResponse,
  code: ErrorCode,
  message: string,
  extra: ErrorDetails = {},
): YouTrackError {
  return new YouTrackError(code, message, {
    details: {
      request: decodedSent(decoded),
      ...extra,
    },
  });
}
