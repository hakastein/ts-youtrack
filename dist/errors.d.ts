/**
 * Closed vocabulary of error codes telling the caller what to do next.
 */
export type ErrorCode = "bad_usage" | "unknown_name" | "missing_required" | "not_found" | "denied" | "rejected" | "upstream_failed" | "upstream_invalid" | "write_uncertain";
export declare const ErrorCodes: {
    readonly BadUsage: "bad_usage";
    readonly UnknownName: "unknown_name";
    readonly MissingRequired: "missing_required";
    readonly NotFound: "not_found";
    readonly Denied: "denied";
    readonly Rejected: "rejected";
    readonly UpstreamFailed: "upstream_failed";
    readonly UpstreamInvalid: "upstream_invalid";
    readonly WriteUncertain: "write_uncertain";
};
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
export declare class YouTrackError extends Error {
    readonly code: ErrorCode;
    readonly details: ErrorDetails;
    readonly afterWrite: boolean;
    readonly cause?: unknown;
    constructor(code: ErrorCode, message: string, options?: YouTrackErrorOptions);
    /**
     * Returns true if the YouTrack instance may have been modified: either the
     * outcome of a write is uncertain (`write_uncertain`), or the error occurred
     * after the instance already accepted a write (`afterWrite`).
     */
    mayHaveWritten(): boolean;
    /**
     * Returns a copy of this error with additional details merged in.
     */
    withDetails(extra: ErrorDetails, afterRequest?: boolean): YouTrackError;
    /**
     * Returns a copy of this error marked with `afterWrite = true`.
     */
    markedAfterWrite(): YouTrackError;
}
/**
 * Type guard for YouTrackError, optionally matching a specific ErrorCode.
 */
export declare function isYouTrackError(err: unknown, code?: ErrorCode): err is YouTrackError;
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
export declare function quote(value: string): string;
//# sourceMappingURL=errors.d.ts.map