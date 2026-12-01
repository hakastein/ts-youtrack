import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FileMetadataCache,
  MemoryMetadataCache,
  YouTrackClient,
  YouTrackError,
  fieldType,
  isYouTrackError,
} from "../src/index.js";
import { FakeTransport, jsonResponse, textResponse } from "./helpers/fake-transport.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("Transport semantics", () => {
  it("sends Bearer auth, Accept: application/json, redirect: manual, and never retries", async () => {
    const fake = FakeTransport.inTurn(() =>
      jsonResponse({ error: "internal", error_description: "boom" }, 503),
    );
    const client = new YouTrackClient({
      address: "https://yt.example.org/sub",
      token: "perm:secret-token",
      fetch: fake.fetch,
    });

    let caught: unknown;
    try {
      await client.users.me();
    } catch (err) {
      caught = err;
    }
    expect(fake.requests).toHaveLength(1);
    const req = fake.requests[0]!;
    expect(req.path).toBe("/sub/api/users/me");
    expect(req.headers.get("authorization")).toBe("Bearer perm:secret-token");
    expect(req.headers.get("accept")).toBe("application/json");
    expect(req.redirect).toBe("manual");

    expect(isYouTrackError(caught, "upstream_failed")).toBe(true);
    const ytErr = caught as YouTrackError;
    expect(ytErr.mayHaveWritten()).toBe(false);
    expect(ytErr.details["upstream_status"]).toBe(503);
    expect(ytErr.details["upstream_error"]).toBe("internal");
    expect(ytErr.details["upstream_message"]).toBe("boom");
    expect(ytErr.details["upstream_body"]).toBeUndefined();
    expect(ytErr.details["request"]).toBe(
      "GET https://yt.example.org/sub/api/users/me?fields=id,login,fullName,email,banned",
    );
  });

  it("maps HTTP statuses and includes upstream_body when status is unnamed or body has extra keys", async () => {
    const cases: Array<{ status: number; body: unknown; expectedCode: string; hasBody: boolean }> = [
      { status: 400, body: { error: "bad_request", error_description: "nope" }, expectedCode: "rejected", hasBody: false },
      { status: 401, body: { error: "unauthorized", error_description: "bad token", extra: 1 }, expectedCode: "denied", hasBody: true },
      { status: 403, body: { error: "forbidden" }, expectedCode: "denied", hasBody: false },
      { status: 404, body: { error: "not_found", error_description: "missing" }, expectedCode: "not_found", hasBody: false },
      { status: 302, body: { location: "/login" }, expectedCode: "upstream_failed", hasBody: true },
    ];

    for (const c of cases) {
      const fake = FakeTransport.inTurn(() => jsonResponse(c.body, c.status));
      const client = new YouTrackClient({
        address: "https://yt.example.org",
        token: "perm:t",
        fetch: fake.fetch,
      });
      let caught: unknown;
      try {
        await client.projects.show("DEV", { fields: "id" });
      } catch (err) {
        caught = err;
      }
      expect(isYouTrackError(caught, c.expectedCode as YouTrackError["code"])).toBe(true);
      const ytErr = caught as YouTrackError;
      expect(ytErr.details["upstream_status"]).toBe(c.status);
      if (c.hasBody) {
        expect(typeof ytErr.details["upstream_body"]).toBe("string");
      } else {
        expect(ytErr.details["upstream_body"]).toBeUndefined();
      }
    }
  });

  it("returns upstream_invalid on non-JSON 200 HTML response", async () => {
    const fake = FakeTransport.inTurn(() => textResponse("<html><body>Login</body></html>", 200));
    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fake.fetch,
    });
    let caught: unknown;
    try {
      await client.users.me();
    } catch (err) {
      caught = err;
    }
    expect(isYouTrackError(caught, "upstream_invalid")).toBe(true);
    expect((caught as YouTrackError).details["upstream_body"]).toContain("<html>");
  });

  it("distinguishes upstream_failed vs write_uncertain vs afterWrite on writes", async () => {
    // 1. ECONNREFUSED on write -> upstream_failed (unsent)
    const refusedClient = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: async () => {
        const err = new TypeError("fetch failed");
        (err as { cause?: unknown }).cause = Object.assign(new Error("connect ECONNREFUSED"), {
          code: "ECONNREFUSED",
        });
        throw err;
      },
    });
    try {
      await refusedClient.comments.delete("DEV-1", "4-1");
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "upstream_failed")).toBe(true);
      expect((err as YouTrackError).mayHaveWritten()).toBe(false);
    }

    // 2. Mid-flight socket reset on write -> write_uncertain
    const resetClient = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: async () => {
        const err = new TypeError("fetch failed");
        (err as { cause?: unknown }).cause = Object.assign(new Error("socket hang up"), {
          code: "ECONNRESET",
        });
        throw err;
      },
    });
    try {
      await resetClient.comments.delete("DEV-1", "4-1");
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "write_uncertain")).toBe(true);
      expect((err as YouTrackError).mayHaveWritten()).toBe(true);
    }

    // 3. Pre-aborted signal on write -> upstream_failed (never left)
    const ac = new AbortController();
    ac.abort(new Error("cancelled"));
    const abortedClient = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: async (_url, init) => {
        throw init?.signal?.reason ?? new DOMException("Aborted", "AbortError");
      },
    });
    try {
      await abortedClient.comments.delete("DEV-1", "4-1", { signal: ac.signal });
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "upstream_failed")).toBe(true);
      expect((err as YouTrackError).mayHaveWritten()).toBe(false);
    }

    // 4. 502 HTML from proxy on write -> write_uncertain
    const proxyClient = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: FakeTransport.inTurn(() => textResponse("<html>502 Bad Gateway</html>", 502)).fetch,
    });
    try {
      await proxyClient.comments.delete("DEV-1", "4-1");
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "write_uncertain")).toBe(true);
      expect((err as YouTrackError).mayHaveWritten()).toBe(true);
      expect((err as YouTrackError).details["upstream_body"]).toContain("502");
    }

    // 5. 500 JSON with YouTrack `error` string on write -> upstream_failed (YouTrack refused)
    const yt500Client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: FakeTransport.inTurn(() =>
        jsonResponse({ error: "workflow_error", error_description: "failed" }, 500),
      ).fetch,
    });
    try {
      await yt500Client.comments.delete("DEV-1", "4-1");
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "upstream_failed")).toBe(true);
      expect((err as YouTrackError).mayHaveWritten()).toBe(false);
    }

    // 6. Unexpected non-empty body on 200 DELETE -> upstream_invalid with afterWrite=true
    const nonEmptyDeleteClient = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: FakeTransport.inTurn(() => textResponse("unexpected", 200)).fetch,
    });
    try {
      await nonEmptyDeleteClient.comments.delete("DEV-1", "4-1");
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "upstream_invalid")).toBe(true);
      expect((err as YouTrackError).afterWrite).toBe(true);
      expect((err as YouTrackError).mayHaveWritten()).toBe(true);
    }
  });

  it("supports client.request() escape hatch over the same transport", async () => {
    const fake = FakeTransport.inTurn(
      () => jsonResponse({ ok: true, id: "99-1" }),
      () => textResponse("", 200),
    );
    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:abc",
      fetch: fake.fetch,
    });

    const res = await client.request<{ ok: boolean; id: string }>({
      method: "POST",
      path: "commands",
      query: { fields: "id", tag: ["a", "b"] },
      body: { query: "Fixed" },
    });
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ ok: true, id: "99-1" });
    expect(fake.requests[0]!.searchParams.getAll("tag")).toEqual(["a", "b"]);
    expect(fake.requests[0]!.bodyJson).toEqual({ query: "Fixed" });

    const del = await client.request({
      method: "DELETE",
      path: "/custom/1",
      expectEmpty: true,
    });
    expect(del.status).toBe(200);
    expect(del.data).toBeUndefined();
  });
});

describe("MetadataCache (Memory & File)", () => {
  it("stores and expires starId in MemoryMetadataCache", () => {
    let now = 1_000_000;
    const cache = new MemoryMetadataCache({ now: () => now });
    cache.setProjectFields("proj", [
      { id: "1-1", name: "State", localizedName: "Состояние", type: fieldType("state"), canBeEmpty: false },
    ]);
    expect(cache.getProjectFields("proj")).toHaveLength(1);
    cache.setFieldCatalogue("cat", [{ name: "State", localizedName: "Состояние" }]);
    expect(cache.getFieldCatalogue("cat")).toEqual([{ name: "State", localizedName: "Состояние" }]);

    cache.setStarId("star", "5-1");
    expect(cache.getStarId("star")).toBe("5-1");
    now += 24 * 60 * 60 * 1000 + 1;
    expect(cache.getStarId("star")).toBeNull();
  });

  it("writes FileMetadataCache with 0700 dir, 0600 files, and never stores the token", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ts-youtrack-cache-"));
    tempDirs.push(dir);
    const token = "perm:super-secret-token-value";
    let now = Date.now();
    const cache = new FileMetadataCache({
      dir,
      address: "https://yt.example.org",
      token,
      now: () => now,
    });

    await cache.setProjectFields("/api/admin/projects/DEV", [
      { id: "1-1", name: "State", localizedName: "Состояние", type: fieldType("state"), canBeEmpty: false },
    ]);
    await cache.setFieldCatalogue("/api/admin/customFieldSettings/customFields", [
      { name: "State", localizedName: "Состояние" },
    ]);
    await cache.setStarId("/api/users/me/profiles/general", "8-1");

    const loadedFields = await cache.getProjectFields("/api/admin/projects/DEV");
    expect(loadedFields).toHaveLength(1);
    expect(loadedFields![0]!.type.valueType).toBe("state");
    expect(loadedFields![0]!.canBeEmpty).toBe(false);
    expect(await cache.getFieldCatalogue("/api/admin/customFieldSettings/customFields")).toEqual([
      { name: "State", localizedName: "Состояние" },
    ]);
    expect(await cache.getStarId("/api/users/me/profiles/general")).toBe("8-1");

    // Verify permissions and no token leakage anywhere on disk
    const dirStat = await stat(cache.directory);
    expect(dirStat.mode & 0o777).toBe(0o700);
    const files = await readdir(cache.directory);
    expect(files.length).toBe(3);
    for (const file of files) {
      expect(file).not.toContain(token);
      const fullPath = join(cache.directory, file);
      const fileStat = await stat(fullPath);
      expect(fileStat.mode & 0o777).toBe(0o600);
      const content = await readFile(fullPath, "utf8");
      expect(content).not.toContain(token);
    }

    // Expire starId after 24h
    now += 24 * 60 * 60 * 1000 + 1000;
    expect(await cache.getStarId("/api/users/me/profiles/general")).toBeNull();
  });
});
