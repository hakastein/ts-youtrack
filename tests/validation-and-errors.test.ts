import { describe, expect, it } from "vitest";
import {
  ErrorCodes,
  YouTrackClient,
  YouTrackError,
  checkToken,
  isHubId,
  isInternalId,
  isYouTrackError,
  parseAddress,
  parseArticleId,
  parseChildId,
  parseIssueId,
  parseLogin,
  parseOwner,
  parseProjectCode,
} from "../src/index.js";

describe("YouTrackError", () => {
  it("supports all 9 error codes and mayHaveWritten()", () => {
    const codes = Object.values(ErrorCodes);
    expect(codes).toEqual([
      "bad_usage",
      "unknown_name",
      "missing_required",
      "not_found",
      "denied",
      "rejected",
      "upstream_failed",
      "upstream_invalid",
      "write_uncertain",
    ]);

    const cause = new Error("socket closed");
    const uncertain = new YouTrackError("write_uncertain", "no answer", {
      details: { request: "POST https://yt.example/api/issues" },
      cause,
    });
    expect(uncertain).toBeInstanceOf(Error);
    expect(uncertain).toBeInstanceOf(YouTrackError);
    expect(uncertain.code).toBe("write_uncertain");
    expect(uncertain.message).toBe("write_uncertain: no answer");
    expect(uncertain.afterWrite).toBe(false);
    expect(uncertain.cause).toBe(cause);
    expect(uncertain.mayHaveWritten()).toBe(true);
    expect(isYouTrackError(uncertain)).toBe(true);
    expect(isYouTrackError(uncertain, "write_uncertain")).toBe(true);
    expect(isYouTrackError(uncertain, "not_found")).toBe(false);

    const afterWriteErr = new YouTrackError("upstream_invalid", "mismatch", {
      afterWrite: true,
      details: { mismatch: [] },
    });
    expect(afterWriteErr.mayHaveWritten()).toBe(true);

    const safeErr = new YouTrackError("rejected", "bad input");
    expect(safeErr.mayHaveWritten()).toBe(false);
    expect(isYouTrackError(new Error("other"))).toBe(false);
  });
});

describe("parseAddress & checkToken", () => {
  it("accepts valid http/https addresses with optional path", () => {
    expect(parseAddress("https://yt.example.org").origin).toBe("https://yt.example.org");
    expect(parseAddress("http://localhost:8080/youtrack").pathname).toBe("/youtrack");
  });

  it.each([
    "",
    "ftp://yt.example.org",
    "yt.example.org",
    "https://",
    "https://user:pass@yt.example.org",
    "https://user@yt.example.org",
    "https://@yt.example.org",
    "https://yt.example.org?foo=1",
    "https://yt.example.org/?",
    "https://yt.example.org/#",
    "https://yt.example.org/#frag",
  ])("rejects invalid address %j without repeating it", (addr) => {
    let caught: unknown;
    try {
      parseAddress(addr);
    } catch (err) {
      caught = err;
    }
    expect(isYouTrackError(caught, "bad_usage")).toBe(true);
    if (addr.includes("pass")) {
      expect((caught as YouTrackError).message).not.toContain("pass");
    }
  });

  it("validates tokens and never leaks token content in error messages", () => {
    expect(() => checkToken("perm:abc-123")).not.toThrow();
    expect(() => checkToken("perm:abc\t123")).not.toThrow();

    expect(() => checkToken("")).toThrow(YouTrackError);
    for (const bad of ["perm:secret\n", "perm:secret\r", "perm:secret\x00", "perm:secret\x7f"]) {
      let caught: unknown;
      try {
        checkToken(bad);
      } catch (err) {
        caught = err;
      }
      expect(isYouTrackError(caught, "bad_usage")).toBe(true);
      expect((caught as YouTrackError).message).not.toContain("secret");
    }

    expect(() => new YouTrackClient({ address: "https://yt.example.org", token: "" })).toThrow(
      YouTrackError,
    );
  });
});

describe("ID & login validation", () => {
  it("validates project codes", () => {
    expect(parseProjectCode("DEV")).toBe("DEV");
    expect(parseProjectCode("Proj_2")).toBe("Proj_2");
    expect(parseProjectCode("Проект_1")).toBe("Проект_1");

    for (const bad of ["", "1DEV", "DEV-1", "DEV 1", "_DEV"]) {
      expect(() => parseProjectCode(bad)).toThrow(YouTrackError);
    }
  });

  it("validates issue, article, owner, and child IDs", () => {
    expect(parseIssueId("DEV-1")).toBe("DEV-1");
    expect(parseArticleId("DEV-A-42")).toBe("DEV-A-42");

    expect(parseOwner("DEV-1")).toEqual({ kind: "issue", id: "DEV-1" });
    expect(parseOwner("DEV-A-42")).toEqual({ kind: "article", id: "DEV-A-42" });
    expect(parseOwner({ kind: "issue", id: "DEV-1" })).toEqual({ kind: "issue", id: "DEV-1" });
    expect(parseOwner({ kind: "article", id: "DEV-A-42" })).toEqual({
      kind: "article",
      id: "DEV-A-42",
    });

    // Cross-kind rejection
    expect(() => parseIssueId("DEV-A-1")).toThrow(YouTrackError);
    expect(() => parseArticleId("DEV-1")).toThrow(YouTrackError);
    expect(() => parseOwner({ kind: "issue", id: "DEV-A-1" })).toThrow(YouTrackError);
    expect(() => parseOwner({ kind: "article", id: "DEV-1" })).toThrow(YouTrackError);

    // Internal ID rejected as readable ID
    expect(() => parseIssueId("2-10")).toThrow(YouTrackError);

    // Lowercase article marker hint
    let lowerErr: unknown;
    try {
      parseArticleId("DEV-a-1");
    } catch (err) {
      lowerErr = err;
    }
    expect(isYouTrackError(lowerErr, "bad_usage")).toBe(true);
    expect((lowerErr as YouTrackError).message).toContain("upper case");

    expect(parseChildId("7-12", "comment")).toBe("7-12");
    expect(() => parseChildId("DEV-1", "comment")).toThrow(YouTrackError);
  });

  it("checks internal IDs, Hub UUIDs, and logins", () => {
    expect(isInternalId("7-12")).toBe(true);
    expect(isInternalId("DEV-1")).toBe(false);
    expect(isHubId("550e8400-e29b-41d4-a716-446655440000")).toBe(true);
    expect(isHubId("not-a-uuid")).toBe(false);

    expect(parseLogin("alice")).toBe("alice");
    expect(parseLogin("org/alice")).toBe("org/alice");

    for (const bad of [
      "",
      ".",
      "..",
      "Alice Smith",
      "1-2",
      "550e8400-e29b-41d4-a716-446655440000",
      "me",
    ]) {
      expect(() => parseLogin(bad)).toThrow(YouTrackError);
    }
  });
});
