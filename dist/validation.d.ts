export type OwnerKind = "issue" | "article";
export interface Owner {
    readonly kind: OwnerKind;
    readonly id: string;
}
export type IssueId = string;
export type ArticleId = string;
export type OwnerInput = Owner | string;
export interface CharReplacement {
    readonly codePoint: number;
    readonly into: string;
}
export declare const FIND_BY_LOGIN_OR_NAME = "a search of the users by what their login or full name begins with finds the one meant";
/**
 * Validates an instance address: an absolute http or https URL with a host and
 * an optional path, and nothing else (no user, password, query, or fragment).
 * The error message intentionally does not repeat the address.
 */
export declare function parseAddress(address: string): URL;
/**
 * Validates a permanent token: must be non-empty and contain no control
 * characters other than TAB (0x09). Never includes the token in the error.
 */
export declare function checkToken(token: string): void;
export declare function isProjectCode(value: string): boolean;
/**
 * Validates a YouTrack project shortName (a letter followed by letters, digits, or underscores).
 */
export declare function parseProjectCode(code: string): string;
/**
 * Returns true if value is an internal YouTrack entity ID (`digits-digits`, e.g. `7-12`).
 */
export declare function isInternalId(value: string): boolean;
/**
 * Returns true if value is a Hub UUID (`8-4-4-4-12` hex digits).
 */
export declare function isHubId(value: string): boolean;
/**
 * Parses a readable ID of an issue (`DEV-1`) or an article (`DEV-A-1`) into an `Owner`.
 * Also validates an existing `Owner` object.
 */
export declare function parseOwner(input: OwnerInput): Owner;
/**
 * Validates a readable issue ID (e.g. `DEV-1`).
 */
export declare function parseIssueId(id: string): IssueId;
/**
 * Validates a readable article ID (e.g. `DEV-A-1`).
 */
export declare function parseArticleId(id: string): ArticleId;
/**
 * Validates an internal child entity ID (comment, attachment, work item), e.g. `7-12`.
 */
export declare function parseChildId(id: string, noun?: string, ownerNoun?: string): string;
/**
 * Validates a YouTrack user login before sending it to `/api/users/{login}`.
 */
export declare function parseLogin(login: string): string;
export declare function hasLoneSurrogate(text: string): boolean;
export declare const STRING_FIELD_REWRITES: readonly CharReplacement[];
export declare const LINE_BREAK_REWRITES: readonly CharReplacement[];
export declare const DESCRIPTION_REWRITES: readonly CharReplacement[];
export declare function rewrittenReason(what: string, text: string, replacements?: readonly CharReplacement[]): string;
export declare function rejectRewritten(what: string, text: string, replacements?: readonly CharReplacement[]): void;
export declare function rejectReplaced(what: string, text: string, emptyReason: string, replacements?: readonly CharReplacement[]): void;
export declare function equalFold(a: string, b: string): boolean;
export declare function soleMatch<T>(candidates: readonly T[], asked: string, spelling: (item: T) => string): T | undefined;
export interface Suggestion {
    readonly name: string;
    readonly also?: readonly string[];
}
export declare function levenshtein(a: string, b: string): number;
export declare function nearest(asked: string, among: readonly Suggestion[], fallback: readonly string[]): string[];
export declare function nearestNames(asked: string, names: readonly string[]): string[];
//# sourceMappingURL=validation.d.ts.map