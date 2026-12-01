/**
 * Closed vocabulary of error codes telling the caller what to do next.
 */
export type ErrorCode =
  | "bad_usage"
  | "unknown_name"
  | "missing_required"
  | "not_found"
  | "denied"
  | "rejected"
  | "upstream_failed"
  | "upstream_invalid"
  | "write_uncertain";

export const ErrorCodes = {
  BadUsage: "bad_usage",
  UnknownName: "unknown_name",
  MissingRequired: "missing_required",
  NotFound: "not_found",
  Denied: "denied",
  Rejected: "rejected",
  UpstreamFailed: "upstream_failed",
  UpstreamInvalid: "upstream_invalid",
  WriteUncertain: "write_uncertain",
} as const satisfies Record<string, ErrorCode>;

export type ErrorDetails = Record<string, unknown>;

export interface YouTrackErrorOptions {
  details?: ErrorDetails;
  afterWrite?: boolean;
  cause?: unknown;
}

/**
 * The single error class thrown by ts-youtrack.
 *
 * `code` tells the caller what to do next, `details` carry structured facts
 * (such as `request`, `upstream_status`, `upstream_error`, `upstream_message`,
 * `upstream_body`, `unknown`, `missing`, `invalid`, `mismatch`), and
 * `afterWrite` indicates the error happened after the YouTrack instance already
 * accepted a write.
 */
export class YouTrackError extends Error {
  readonly code: ErrorCode;
  readonly details: ErrorDetails;
  readonly afterWrite: boolean;
  override readonly cause?: unknown;

  constructor(code: ErrorCode, message: string, options: YouTrackErrorOptions = {}) {
    super(`${code}: ${message}`, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "YouTrackError";
    this.code = code;
    this.details = options.details ? { ...options.details } : {};
    this.afterWrite = options.afterWrite ?? false;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }

  /**
   * Returns true if the YouTrack instance may have been modified: either the
   * outcome of a write is uncertain (`write_uncertain`), or the error occurred
   * after the instance already accepted a write (`afterWrite`).
   */
  mayHaveWritten(): boolean {
    return this.code === "write_uncertain" || this.afterWrite;
  }

  /**
   * Returns a copy of this error with additional details merged in.
   */
  withDetails(extra: ErrorDetails, afterRequest = false): YouTrackError {
    let details: ErrorDetails;
    if (afterRequest && "request" in this.details) {
      const { request, ...rest } = this.details;
      details = { request, ...extra, ...rest };
    } else {
      details = { ...this.details, ...extra };
    }
    const rawMessage = this.message.startsWith(`${this.code}: `)
      ? this.message.slice(this.code.length + 2)
      : this.message;
    return new YouTrackError(this.code, rawMessage, {
      details,
      afterWrite: this.afterWrite,
      cause: this.cause,
    });
  }

  /**
   * Returns a copy of this error marked with `afterWrite = true`.
   */
  markedAfterWrite(): YouTrackError {
    if (this.afterWrite) {
      return this;
    }
    const rawMessage = this.message.startsWith(`${this.code}: `)
      ? this.message.slice(this.code.length + 2)
      : this.message;
    return new YouTrackError(this.code, rawMessage, {
      details: this.details,
      afterWrite: true,
      cause: this.cause,
    });
  }
}

/**
 * Type guard for YouTrackError, optionally matching a specific ErrorCode.
 */
export function isYouTrackError(err: unknown, code?: ErrorCode): err is YouTrackError {
  if (!(err instanceof YouTrackError)) {
    return false;
  }
  return code === undefined || err.code === code;
}

/**
 * A non-fatal condition an operation noticed and proceeded past, such as free
 * text in an issue search query.
 */
export interface Warning {
  readonly code: ErrorCode;
  readonly message: string;
  readonly details: ErrorDetails;
}

/**
 * Formats a value inside backticks for error prose, escaping control chars and backticks.
 */
export function quote(value: string): string {
  const json = JSON.stringify(value);
  const inner = json.slice(1, -1).replace(/\\"/g, '"').replace(/`/g, "\\`");
  return "`" + inner + "`";
}
