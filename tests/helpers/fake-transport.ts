import type { FetchFn } from "../../src/index.js";

export interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly path: string;
  readonly searchParams: URLSearchParams;
  readonly headers: Headers;
  readonly bodyText: string;
  readonly bodyJson?: unknown;
  readonly formData?: FormData;
  readonly redirect?: RequestRedirect;
  readonly signal?: AbortSignal | null;
}

export type FakeHandler = (
  req: RecordedRequest,
  index: number,
) => Response | Promise<Response>;

export function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

export function textResponse(
  body: string,
  status = 200,
  headers?: Record<string, string>,
): Response {
  return new Response(body, { status, headers });
}

export function binaryResponse(
  bytes: Uint8Array,
  status = 200,
  contentType = "application/octet-stream",
): Response {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Response(copy, {
    status,
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(copy.byteLength),
    },
  });
}

export class FakeTransport {
  readonly requests: RecordedRequest[] = [];
  private readonly handler: FakeHandler;

  constructor(handler: FakeHandler) {
    this.handler = handler;
  }

  static inTurn(...handlers: FakeHandler[]): FakeTransport {
    return new FakeTransport((req, idx) => {
      const h = handlers[idx];
      if (!h) {
        throw new Error(
          `FakeTransport received unexpected request #${idx + 1}: ${req.method} ${req.url}`,
        );
      }
      return h(req, idx);
    });
  }

  static serveNothing(): FakeTransport {
    return new FakeTransport((req) => {
      throw new Error(`Expected no network request, but got ${req.method} ${req.url}`);
    });
  }

  get fetch(): FetchFn {
    return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const parsed = new URL(urlStr);
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);

      let bodyText = "";
      let bodyJson: unknown;
      let formData: FormData | undefined;

      if (init?.body instanceof FormData) {
        formData = init.body;
      } else if (typeof init?.body === "string") {
        bodyText = init.body;
        try {
          bodyJson = JSON.parse(bodyText);
        } catch {
          // Non-JSON text body
        }
      } else if (init?.body instanceof Uint8Array) {
        bodyText = new TextDecoder().decode(init.body);
      }

      const recorded: RecordedRequest = {
        method,
        url: urlStr,
        path: parsed.pathname,
        searchParams: parsed.searchParams,
        headers,
        bodyText,
        bodyJson,
        formData,
        redirect: init?.redirect,
        signal: init?.signal,
      };
      const idx = this.requests.length;
      this.requests.push(recorded);
      return this.handler(recorded, idx);
    };
  }
}
