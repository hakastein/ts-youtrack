import { describe, expect, it } from "vitest";
import {
  MemoryMetadataCache,
  YouTrackClient,
  YouTrackError,
  fieldTexts,
  findIssueField,
  isYouTrackError,
  lastComments,
  type Warning,
} from "../src/index.js";
import { FakeTransport, jsonResponse, textResponse } from "./helpers/fake-transport.js";

function projectWriteMetadataJson(overrides?: Record<string, unknown>) {
  return {
    id: "0-1",
    shortName: "DEV",
    customFields: [
      {
        id: "10-1",
        canBeEmpty: false,
        defaultValues: [],
        condition: null,
        field: {
          name: "State",
          localizedName: "Состояние",
          fieldType: { valueType: "state", isMultiValue: false },
        },
      },
      {
        id: "10-2",
        canBeEmpty: true,
        defaultValues: [],
        condition: null,
        field: {
          name: "Modules",
          localizedName: "Модуль системы",
          fieldType: { valueType: "enum", isMultiValue: true },
        },
      },
      {
        id: "10-3",
        canBeEmpty: true,
        defaultValues: [],
        condition: {
          $type: "FieldBasedCondition",
          showForNullValue: false,
          field: { id: "10-1" },
          values: [{ name: "Done" }],
        },
        field: {
          name: "Resolution",
          localizedName: null,
          fieldType: { valueType: "enum", isMultiValue: false },
        },
      },
    ],
    ...overrides,
  };
}

describe("IssuesService", () => {
  it("shows an issue with quoted custom fields, resolved attachment URL, links, and last comments", async () => {
    const cache = new MemoryMetadataCache();
    const fake = FakeTransport.inTurn(
      // 1. Instance custom field catalogue lookup
      () =>
        jsonResponse([
          { name: "State", localizedName: "Состояние" },
          { name: "Modules", localizedName: "Модуль системы" },
        ]),
      // 2. GET /api/issues/DEV-1
      () =>
        jsonResponse({
          idReadable: "DEV-1",
          summary: "Fix bug",
          customFields: [
            {
              name: "Modules",
              value: [{ name: "Core" }, { name: "API" }],
              projectCustomField: {
                id: "10-2",
                ordinal: 2,
                field: { fieldType: { valueType: "enum", isMultiValue: true } },
              },
            },
            {
              name: "State",
              value: { name: "Open" },
              projectCustomField: {
                id: "10-1",
                ordinal: 1,
                field: { fieldType: { valueType: "state", isMultiValue: false } },
              },
            },
          ],
          attachments: [{ name: "log.txt", url: "/api/files/1-1?sign=abc" }],
          links: [
            {
              direction: "OUTWARD",
              linkType: { sourceToTarget: "depends on", targetToSource: "is required for" },
              issues: [{ idReadable: "DEV-2" }],
            },
            {
              direction: "INWARD",
              linkType: { sourceToTarget: "depends on", targetToSource: "is required for" },
              issues: [],
            },
          ],
          comments: [
            { id: "4-3", author: { login: "bob" }, created: 3000, text: "third", deleted: false },
            { id: "4-2", author: { login: "eve" }, created: 2000, text: null, deleted: true },
            { id: "4-1", author: { login: "alice" }, created: 1000, text: "first", deleted: false },
            { id: "4-4", author: { login: "carol" }, created: 4000, text: "fourth", deleted: false },
          ],
        }),
    );

    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fake.fetch,
      cache,
    });

    const doc = await client.issues.show("DEV-1", {
      fields: 'idReadable,summary,customFields("Модуль системы",State),attachments(name,url),links',
      comments: lastComments(2),
    });

    expect(fake.requests[1]!.searchParams.getAll("customFields")).toEqual(["Modules", "State"]);
    expect(doc).toEqual({
      idReadable: "DEV-1",
      summary: "Fix bug",
      customFields: {
        Modules: ["Core", "API"],
        State: "Open",
      },
      attachments: [{ name: "log.txt", url: "https://yt.example.org/api/files/1-1?sign=abc" }],
      links: {
        "depends on": [{ idReadable: "DEV-2" }],
      },
      comments: [
        { id: "4-3", author: { login: "bob" }, created: "1970-01-01T00:00:03Z", text: "third" },
        { id: "4-4", author: { login: "carol" }, created: "1970-01-01T00:00:04Z", text: "fourth" },
      ],
    });
  });

  it("lists issues with free_text warning and count retry on -1", async () => {
    const fake = FakeTransport.inTurn(
      // 1. POST /api/search/assist (UTF-16 offsets with emoji)
      () =>
        jsonResponse({
          query: "project: DEV 🔥 unknownword",
          styleRanges: [
            { start: 0, length: 12, style: "field" },
            { start: 13, length: 2, style: "text" },
            { start: 15, length: 1, style: "text" },
            { start: 16, length: 11, style: "text" },
          ],
        }),
      // 2. GET /api/issues (full page of 1 -> triggers count)
      () => jsonResponse([{ idReadable: "DEV-1", summary: "One" }]),
      // 3. POST /api/issuesGetter/count -> -1 (not ready)
      () => jsonResponse({ count: -1 }),
      // 4. Retry POST /api/issuesGetter/count -> 5
      () => jsonResponse({ count: 5 }),
    );

    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fake.fetch,
    });

    const warnings: Warning[] = [];
    const page = await client.issues.list("project: DEV 🔥 unknownword", {
      fields: "idReadable,summary",
      page: { limit: 1 },
      onWarning: (w) => warnings.push(w),
    });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.code).toBe("unknown_name");
    expect(warnings[0]!.details["free_text"]).toEqual(["🔥 unknownword"]);
    expect(page).toEqual({
      items: [{ idReadable: "DEV-1", summary: "One" }],
      total: 5,
      returned: 1,
      truncated: true,
    });
  });

  it("reads a typed Issue via issues.get() in project field order", async () => {
    const fake = FakeTransport.inTurn(() =>
      jsonResponse({
        id: "2-100",
        idReadable: "DEV-100",
        summary: "Typed issue",
        description: null,
        project: { id: "0-1", shortName: "DEV", name: "Development" },
        customFields: [
          {
            name: "Second",
            value: { minutes: 90 },
            projectCustomField: {
              id: "10-10",
              ordinal: 0,
              field: { localizedName: null, fieldType: { valueType: "period", isMultiValue: false } },
            },
          },
          {
            name: "First",
            value: { id: "5-1", name: "In Progress", localizedName: "В работе" },
            projectCustomField: {
              id: "10-2",
              ordinal: 0,
              field: { localizedName: "Состояние", fieldType: { valueType: "state", isMultiValue: false } },
            },
          },
        ],
        links: [
          {
            direction: "INWARD",
            linkType: { name: "Subtask", sourceToTarget: "parent for", targetToSource: "subtask of" },
            issues: [{ id: "2-1", idReadable: "DEV-1" }],
          },
        ],
      }),
    );

    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fake.fetch,
    });

    const issue = await client.issues.get("DEV-100");
    expect(issue.idReadable).toBe("DEV-100");
    expect(issue.description).toBe("");
    // Sorted by ordinal (both 0), then numeric binding ID: 10-2 before 10-10!
    expect(issue.fields.map((f) => f.name)).toEqual(["First", "Second"]);
    const state = findIssueField(issue, "состояние");
    expect(state?.values).toEqual([{ id: "5-1", text: "In Progress", localizedName: "В работе" }]);
    expect(fieldTexts(state!)).toEqual(["In Progress"]);
    expect(issue.links[0]!.issues[0]!.idReadable).toBe("DEV-1");
  });

  it("creates an issue with field validation, tags, star protection, and auto-unstar", async () => {
    // 1. Missing required field -> missing_required before POST
    const missingFake = FakeTransport.inTurn(() => jsonResponse(projectWriteMetadataJson()));
    const missingClient = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: missingFake.fetch,
    });
    try {
      await missingClient.issues.create("DEV", { summary: "No state" }, { fields: "idReadable" });
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "missing_required")).toBe(true);
      expect((err as YouTrackError).details["missing"]).toEqual(["State"]);
    }

    // 2. Hidden conditional field -> bad_usage before POST
    const hiddenFake = FakeTransport.inTurn(() => jsonResponse(projectWriteMetadataJson()));
    const hiddenClient = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: hiddenFake.fetch,
    });
    try {
      await hiddenClient.issues.create(
        "DEV",
        {
          summary: "With hidden field",
          fields: [
            { name: "State", values: ["Open"] },
            { name: "Resolution", values: ["Fixed"] },
          ],
        },
        { fields: "idReadable" },
      );
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "bad_usage")).toBe(true);
      expect((err as YouTrackError).details["invalid"]).toBeDefined();
    }

    // 3. Full create with translated field name, tag, and star=false when profile auto-stars
    const fake = FakeTransport.inTurn(
      // GET project write metadata
      () => jsonResponse(projectWriteMetadataJson()),
      // GET /api/tags
      () =>
        jsonResponse([
          { id: "6-1", name: "urgent", owner: { login: "alice" } },
          { id: "6-99", name: "Star", owner: { login: "alice" } },
        ]),
      // GET /api/users/me/profiles/general (star check)
      () => jsonResponse({ star: { id: "6-99" } }),
      // POST /api/issues -> returns hasStar: true because of autoWatchOnCreate
      () =>
        jsonResponse({
          idReadable: "DEV-55",
          summary: "New task",
          customFields: [
            {
              name: "State",
              value: { name: "Open" },
              projectCustomField: {
                id: "10-1",
                ordinal: 0,
                field: { fieldType: { valueType: "state", isMultiValue: false } },
              },
            },
          ],
          tags: [{ id: "6-1", name: "urgent" }],
          watchers: { hasStar: true },
        }),
      // Second write POST /api/issues/DEV-55 to unstar
      () =>
        jsonResponse({
          idReadable: "DEV-55",
          summary: "New task",
          watchers: { hasStar: false },
        }),
    );

    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fake.fetch,
    });

    const created = await client.issues.create(
      "DEV",
      {
        summary: "New task",
        fields: [{ name: "Состояние", values: ["open"] }],
        tags: [{ name: "URGENT" }],
        star: false,
      },
      { fields: "idReadable,summary" },
    );

    expect(created).toEqual({ idReadable: "DEV-55", summary: "New task" });
    expect(fake.requests[3]!.bodyJson).toMatchObject({
      project: { id: "0-1" },
      summary: "New task",
      customFields: [{ $type: "StateIssueCustomField", name: "State", value: { name: "open" } }],
      tags: [{ id: "6-1" }],
      watchers: { hasStar: false },
    });
    expect(fake.requests[4]!.path).toBe("/api/issues/DEV-55");
    expect(fake.requests[4]!.bodyJson).toEqual({ watchers: { hasStar: false } });
  });

  it("attaches sent tags on create denial and marks unstar failure with afterWrite and issue id", async () => {
    // 1. 403 on create with tags -> includes details.tags
    const deniedFake = FakeTransport.inTurn(
      () => jsonResponse(projectWriteMetadataJson()),
      () => jsonResponse([{ id: "6-1", name: "urgent", owner: { login: "alice" } }]),
      () => jsonResponse({ star: null }),
      () => jsonResponse({ error: "forbidden", error_description: "cannot tag" }, 403),
    );
    const deniedClient = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: deniedFake.fetch,
    });
    try {
      await deniedClient.issues.create(
        "DEV",
        { summary: "Task", fields: [{ name: "State", values: ["Open"] }], tags: [{ name: "urgent" }] },
        { fields: "idReadable" },
      );
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "denied")).toBe(true);
      expect((err as YouTrackError).afterWrite).toBe(false);
      expect((err as YouTrackError).details["tags"]).toEqual([
        { name: "urgent", owner: "alice", id: "6-1" },
      ]);
    }

    // 2. Unstar second write fails -> afterWrite=true + details.issue="DEV-77"
    const unstarFailFake = FakeTransport.inTurn(
      () => jsonResponse(projectWriteMetadataJson()),
      () =>
        jsonResponse({
          idReadable: "DEV-77",
          summary: "Created",
          customFields: [
            {
              name: "State",
              value: { name: "Open" },
              projectCustomField: {
                id: "10-1",
                ordinal: 0,
                field: { fieldType: { valueType: "state", isMultiValue: false } },
              },
            },
          ],
          watchers: { hasStar: true },
        }),
      () => jsonResponse({ error: "server_error" }, 500),
    );
    const unstarClient = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: unstarFailFake.fetch,
    });
    try {
      await unstarClient.issues.create(
        "DEV",
        { summary: "Created", fields: [{ name: "State", values: ["Open"] }], star: false },
        { fields: "idReadable" },
      );
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "upstream_failed")).toBe(true);
      const ytErr = err as YouTrackError;
      expect(ytErr.afterWrite).toBe(true);
      expect(ytErr.mayHaveWritten()).toBe(true);
      expect(ytErr.details["issue"]).toBe("DEV-77");
    }
  });

  it("writes fields via issues.writeFields using issue's $type class and verifies post-write", async () => {
    const fake = FakeTransport.inTurn(
      // GET issue to write (State is StateMachineIssueCustomField on this issue!)
      () =>
        jsonResponse({
          idReadable: "DEV-10",
          customFields: [
            {
              $type: "StateMachineIssueCustomField",
              name: "State",
              projectCustomField: { id: "10-1" },
            },
            {
              $type: "MultiEnumIssueCustomField",
              name: "Modules",
              projectCustomField: { id: "10-2" },
            },
          ],
          project: projectWriteMetadataJson(),
        }),
      // POST /api/issues/DEV-10
      () =>
        jsonResponse({
          id: "2-10",
          idReadable: "DEV-10",
          summary: "Demo",
          description: "",
          project: { id: "0-1", shortName: "DEV", name: "Dev" },
          customFields: [
            {
              name: "State",
              value: { id: "5-2", name: "In Progress", localizedName: "В работе" },
              projectCustomField: {
                id: "10-1",
                ordinal: 0,
                field: { localizedName: "Состояние", fieldType: { valueType: "state", isMultiValue: false } },
              },
            },
            {
              name: "Modules",
              value: [
                { id: "8-2", name: "API", localizedName: null },
                { id: "8-1", name: "Core", localizedName: null },
              ],
              projectCustomField: {
                id: "10-2",
                ordinal: 1,
                field: { localizedName: "Модуль системы", fieldType: { valueType: "enum", isMultiValue: true } },
              },
            },
          ],
          links: [],
        }),
    );

    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fake.fetch,
    });

    const updated = await client.issues.writeFields("DEV-10", [
      { name: "состояние", values: ["in progress"] },
      { name: "Модуль системы", values: ["Core", "API"] },
    ]);

    expect(fake.requests[1]!.bodyJson).toEqual({
      customFields: [
        { $type: "StateMachineIssueCustomField", name: "State", value: { name: "in progress" } },
        {
          $type: "MultiEnumIssueCustomField",
          name: "Modules",
          value: [{ name: "Core" }, { name: "API" }],
        },
      ],
    });
    expect(findIssueField(updated, "State")?.values[0]?.text).toBe("In Progress");
  });

  it("rejects clearing a non-emptyable field and marks post-write mismatch with afterWrite=true", async () => {
    // Clearing required field -> missing_required before write
    const fakeRequired = FakeTransport.inTurn(() =>
      jsonResponse({
        idReadable: "DEV-10",
        customFields: [],
        project: projectWriteMetadataJson(),
      }),
    );
    const clientReq = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fakeRequired.fetch,
    });
    try {
      await clientReq.issues.writeFields("DEV-10", [{ name: "State", clear: true }]);
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "missing_required")).toBe(true);
      expect((err as YouTrackError).afterWrite).toBe(false);
    }

    // Post-write mismatch -> upstream_invalid with afterWrite=true
    const fakeMismatch = FakeTransport.inTurn(
      () =>
        jsonResponse({
          idReadable: "DEV-10",
          customFields: [],
          project: projectWriteMetadataJson(),
        }),
      () =>
        jsonResponse({
          idReadable: "DEV-10",
          summary: "Server silently kept old summary",
        }),
    );
    const clientMismatch = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fakeMismatch.fetch,
    });
    try {
      await clientMismatch.issues.update(
        "DEV-10",
        { summary: "Wanted summary" },
        { fields: "idReadable,summary" },
      );
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "upstream_invalid")).toBe(true);
      const ytErr = err as YouTrackError;
      expect(ytErr.afterWrite).toBe(true);
      expect(ytErr.mayHaveWritten()).toBe(true);
      expect(ytErr.details["mismatch"]).toEqual([
        {
          field: "summary",
          expected: "Wanted summary",
          actual: "Server silently kept old summary",
        },
      ]);
    }
  });

  it("deletes an issue at the readable ID confirmed by GET", async () => {
    const fake = FakeTransport.inTurn(
      () => jsonResponse({ idReadable: "DEV-42" }),
      () => textResponse("", 200),
    );
    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fake.fetch,
    });
    const deleted = await client.issues.delete("OLD-1");
    expect(deleted).toEqual({ idReadable: "DEV-42" });
    expect(fake.requests[1]!.method).toBe("DELETE");
    expect(fake.requests[1]!.path).toBe("/api/issues/DEV-42");
  });
});
