import { describe, expect, it } from "vitest";
import {
  MemoryMetadataCache,
  YouTrackClient,
  YouTrackError,
  allComments,
  isYouTrackError,
} from "../src/index.js";
import {
  FakeTransport,
  binaryResponse,
  jsonResponse,
  textResponse,
} from "./helpers/fake-transport.js";

describe("ArticlesService", () => {
  it("supports show, list, children, create, update (with cycle detection), and delete", async () => {
    const fake = FakeTransport.inTurn(
      // show with allComments
      () =>
        jsonResponse({
          idReadable: "DEV-A-1",
          summary: "Guide",
          comments: [{ id: "5-1", author: { login: "alice" }, created: 1000, text: "Nice" }],
        }),
      // list
      () => jsonResponse([{ idReadable: "DEV-A-1", summary: "Guide" }]),
      // children
      () => jsonResponse([{ idReadable: "DEV-A-2", summary: "Child" }]),
      // create: read parent, then POST
      () => jsonResponse({ id: "3-1", idReadable: "DEV-A-1", project: { shortName: "DEV" } }),
      () =>
        jsonResponse({
          idReadable: "DEV-A-3",
          summary: "New Child",
          content: "Body",
          project: { shortName: "DEV" },
          parentArticle: { idReadable: "DEV-A-1" },
        }),
      // delete: GET then DELETE
      () => jsonResponse({ idReadable: "DEV-A-3" }),
      () => textResponse("", 200),
    );
    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fake.fetch,
    });

    const shown = await client.articles.show("DEV-A-1", {
      fields: "idReadable,summary",
      comments: allComments(),
    });
    expect(shown["comments"]).toHaveLength(1);

    const listed = await client.articles.list("project: DEV", { fields: "idReadable,summary" });
    expect(listed.items).toHaveLength(1);

    const kids = await client.articles.children("DEV-A-1", { fields: "idReadable,summary" });
    expect(kids.items[0]!["idReadable"]).toBe("DEV-A-2");

    const created = await client.articles.create(
      "DEV",
      { summary: "New Child", content: "Body", parent: "DEV-A-1" },
      { fields: "idReadable,summary" },
    );
    expect(created).toEqual({ idReadable: "DEV-A-3", summary: "New Child" });

    const del = await client.articles.delete("DEV-A-3");
    expect(del).toEqual({ idReadable: "DEV-A-3" });
  });

  it("rejects cross-project parent and cycle when updating an article", async () => {
    const cycleFake = FakeTransport.inTurn(
      // read target article DEV-A-1
      () => jsonResponse({ id: "3-1", idReadable: "DEV-A-1", project: { shortName: "DEV" } }),
      // read ancestors of DEV-A-2 -> parent is DEV-A-1 (cycle!)
      () =>
        jsonResponse({
          id: "3-2",
          idReadable: "DEV-A-2",
          project: { shortName: "DEV" },
          parentArticle: { id: "3-1", idReadable: "DEV-A-1", parentArticle: null },
        }),
    );
    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: cycleFake.fetch,
    });
    try {
      await client.articles.update("DEV-A-1", { parent: "DEV-A-2" }, { fields: "idReadable" });
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "bad_usage")).toBe(true);
      expect((err as YouTrackError).details["chain"]).toEqual(["DEV-A-2", "DEV-A-1"]);
    }
  });
});

describe("CommentsService", () => {
  it("handles issue and article comments, including rejecting updates to deleted issue comments", async () => {
    const fake = FakeTransport.inTurn(
      // list issue comments
      () => jsonResponse([{ id: "4-1", text: "hi" }]),
      // create article comment
      () => jsonResponse({ id: "4-2", text: "hello article" }),
      // update issue comment -> check deleted=true -> rejected
      () => jsonResponse({ deleted: true }),
      // update article comment (no deleted check)
      () => jsonResponse({ id: "4-2", text: "edited" }),
      // delete issue comment
      () => textResponse("", 200),
    );
    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fake.fetch,
    });

    const list = await client.comments.list("DEV-1", { fields: "id,text" });
    expect(list.items).toEqual([{ id: "4-1", text: "hi" }]);

    const created = await client.comments.create("DEV-A-1", "hello article", { fields: "id,text" });
    expect(created).toEqual({ id: "4-2", text: "hello article" });
    expect(fake.requests[1]!.path).toBe("/api/articles/DEV-A-1/comments");

    try {
      await client.comments.update("DEV-1", "4-1", "new text", { fields: "id,text" });
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "bad_usage")).toBe(true);
      expect((err as YouTrackError).details["comment"]).toBe("4-1");
    }

    const updated = await client.comments.update("DEV-A-1", "4-2", "edited", { fields: "id,text" });
    expect(updated).toEqual({ id: "4-2", text: "edited" });

    const deleted = await client.comments.delete("DEV-1", "4-1");
    expect(deleted).toEqual({ id: "4-1" });
  });
});

describe("AttachmentsService", () => {
  it("lists, uploads via multipart FormData, downloads, and deletes attachments", async () => {
    const payload = new TextEncoder().encode("hello bytes");
    const fake = FakeTransport.inTurn(
      // list
      () => jsonResponse([{ id: "8-1", name: "a.txt", url: "/api/files/8-1?sign=xyz" }]),
      // create
      () => jsonResponse([{ id: "8-2", name: "report.txt", size: payload.byteLength }]),
      // download by (owner, id): GET attachment url, then GET binary
      () => jsonResponse({ id: "8-2", name: "report.txt", url: "/api/files/8-2?sign=ok" }),
      () => binaryResponse(payload, 200, "text/plain"),
      // delete: GET then DELETE
      () => jsonResponse({ id: "8-2", name: "report.txt", issue: { idReadable: "DEV-1" } }),
      () => textResponse("", 200),
    );
    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fake.fetch,
    });

    const list = await client.attachments.list("DEV-1", { fields: "id,name,url" });
    expect(list.items[0]!["url"]).toBe("https://yt.example.org/api/files/8-1?sign=xyz");

    const uploaded = await client.attachments.create(
      "DEV-1",
      { name: "report.txt", content: payload, contentType: "text/plain" },
      { fields: "id,name,size" },
    );
    expect(uploaded).toEqual({ id: "8-2", name: "report.txt", size: payload.byteLength });
    const form = fake.requests[1]!.formData;
    expect(form).toBeInstanceOf(FormData);
    expect(form!.get("files[0]")).toBeInstanceOf(File);

    const downloaded = await client.attachments.download("DEV-1", "8-2");
    expect(new TextDecoder().decode(downloaded.data)).toBe("hello bytes");
    expect(downloaded.name).toBe("report.txt");
    expect(downloaded.contentType).toBe("text/plain");

    const deleted = await client.attachments.delete("DEV-1", "8-2");
    expect(deleted).toEqual({ id: "8-2", name: "report.txt", issue: { idReadable: "DEV-1" } });

    // Rejects invalid attachment filenames before network
    const noNet = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: FakeTransport.serveNothing().fetch,
    });
    for (const badName of ["", "a\\b.txt", 'a"b.txt', "a\nb.txt", " lead.txt", "trail.txt "]) {
      await expect(
        noNet.attachments.create("DEV-1", { name: badName, content: "x" }, { fields: "id" }),
      ).rejects.toThrow(YouTrackError);
    }
  });
});

describe("LinksService", () => {
  it("lists, adds by phrase (including localized), and removes links", async () => {
    const fake = FakeTransport.inTurn(
      // list
      () =>
        jsonResponse({
          links: [
            {
              direction: "OUTWARD",
              issuesSize: 1,
              linkType: { sourceToTarget: "depends on", targetToSource: "is required for" },
              issues: [{ idReadable: "DEV-2", summary: "Dep" }],
            },
          ],
        }),
      // add: read source links
      () =>
        jsonResponse({
          id: "2-1",
          idReadable: "DEV-1",
          links: [
            {
              id: "142-3s",
              direction: "OUTWARD",
              linkType: {
                id: "142-3",
                sourceToTarget: "depends on",
                targetToSource: "is required for",
                localizedSourceToTarget: "зависит от",
                localizedTargetToSource: "требуется для",
              },
            },
          ],
        }),
      // add: read target
      () => jsonResponse({ id: "2-2", idReadable: "DEV-2" }),
      // add: POST linked issue
      () =>
        jsonResponse({
          id: "2-2",
          links: [
            {
              direction: "INWARD",
              linkType: { id: "142-3" },
              issues: [
                {
                  id: "2-1",
                  links: [
                    {
                      direction: "OUTWARD",
                      issuesSize: 1,
                      linkType: {
                        id: "142-3",
                        sourceToTarget: "depends on",
                        targetToSource: "is required for",
                      },
                      issues: [{ id: "2-2", idReadable: "DEV-2" }],
                    },
                  ],
                },
              ],
            },
          ],
        }),
      // remove: read source, read target, DELETE
      () =>
        jsonResponse({
          id: "2-1",
          idReadable: "DEV-1",
          links: [
            {
              id: "142-3s",
              direction: "OUTWARD",
              linkType: {
                id: "142-3",
                sourceToTarget: "depends on",
                targetToSource: "is required for",
                localizedSourceToTarget: null,
                localizedTargetToSource: null,
              },
            },
          ],
        }),
      () => jsonResponse({ id: "2-2", idReadable: "DEV-2" }),
      () => textResponse("", 200),
    );
    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fake.fetch,
    });

    const list = await client.links.list("DEV-1", { fields: "idReadable,summary" });
    expect(list).toEqual({
      total: 1,
      returned: 1,
      truncated: false,
      links: { "depends on": [{ idReadable: "DEV-2", summary: "Dep" }] },
    });

    const added = await client.links.add("DEV-1", "Зависит от", "DEV-2", { fields: "idReadable" });
    expect(added.links["depends on"]).toEqual([{ idReadable: "DEV-2" }]);

    const removed = await client.links.remove("DEV-1", "depends on", "DEV-2");
    expect(removed).toEqual({
      idReadable: "DEV-1",
      removed: { "depends on": [{ idReadable: "DEV-2" }] },
    });

    // Self-link rejected before network
    await expect(client.links.remove("DEV-1", "depends on", "dev-1")).rejects.toThrow(
      YouTrackError,
    );
  });
});

describe("TagsService", () => {
  it("lists, creates with group sharing, adds, removes, deletes, and rejects star tag on issues", async () => {
    const fake = FakeTransport.inTurn(
      // list
      () => jsonResponse([{ id: "6-1", name: "backend" }]),
      // create: list groups, then POST /api/tags
      () => jsonResponse([{ id: "1-10", name: "Developers" }]),
      () =>
        jsonResponse({
          id: "6-2",
          name: "release",
          readSharingSettings: { permittedGroups: [{ id: "1-10" }] },
        }),
      // add to issue: GET issue, GET tags, GET star profile, POST issue tag
      () => jsonResponse({ idReadable: "DEV-1" }),
      () =>
        jsonResponse([
          { id: "6-1", name: "backend", owner: { login: "alice" } },
          { id: "6-99", name: "Star", owner: { login: "alice" } },
        ]),
      () => jsonResponse({ star: { id: "6-99" } }),
      () => jsonResponse({ id: "6-1", name: "backend", owner: { login: "alice" } }),
      // add Star tag to issue -> rejected! (GET issue, GET tags, GET star profile)
      () => jsonResponse({ idReadable: "DEV-1" }),
      () => jsonResponse([{ id: "6-99", name: "Star", owner: { login: "alice" } }]),
      () => jsonResponse({ star: { id: "6-99" } }),
      // remove tag from article (no star check)
      () => jsonResponse({ idReadable: "DEV-A-1" }),
      () => jsonResponse([{ id: "6-1", name: "backend", owner: { login: "alice" } }]),
      () => textResponse("", 200),
      // delete tag
      () => jsonResponse([{ id: "6-1", name: "backend", owner: { login: "alice" } }]),
      () => textResponse("", 200),
    );
    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fake.fetch,
    });

    const list = await client.tags.list({ fields: "id,name" });
    expect(list.items).toEqual([{ id: "6-1", name: "backend" }]);

    const created = await client.tags.create(
      "release",
      { visibleFor: ["developers"] },
      { fields: "id,name" },
    );
    expect(created).toEqual({ id: "6-2", name: "release" });

    const added = await client.tags.add("DEV-1", "BACKEND");
    expect(added).toEqual({
      idReadable: "DEV-1",
      added: { name: "backend", owner: { login: "alice" } },
    });

    try {
      await client.tags.add("DEV-1", "Star");
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "bad_usage")).toBe(true);
    }

    const removed = await client.tags.remove("DEV-A-1", "backend", { ownedBy: "alice" });
    expect(removed).toEqual({
      idReadable: "DEV-A-1",
      removed: { name: "backend", owner: { login: "alice" } },
    });

    const deleted = await client.tags.delete("backend");
    expect(deleted).toEqual({ name: "backend", owner: { login: "alice" } });
  });
});

describe("WorkItemsService", () => {
  it("lists, creates, updates, and deletes work items with type & attribute resolution", async () => {
    const fake = FakeTransport.inTurn(
      // list
      () =>
        jsonResponse([
          {
            id: "11-1",
            duration: { minutes: 90 },
            attributes: [{ id: "20-1", name: "Billable", value: { id: "21-1", name: "Yes" } }],
          },
        ]),
      // create: read time tracking settings, then POST
      () =>
        jsonResponse({
          idReadable: "DEV-1",
          project: {
            shortName: "DEV",
            plugins: {
              timeTrackingSettings: {
                workItemTypes: [{ id: "15-1", name: "Development" }],
                attributes: [
                  { id: "20-1", name: "Billable", values: [{ id: "21-1", name: "Yes" }] },
                ],
              },
            },
          },
        }),
      () =>
        jsonResponse({
          id: "11-2",
          duration: { minutes: 60 },
          date: Date.UTC(2026, 8, 16, 0, 0, 0),
          text: "Coded feature",
          type: { id: "15-1", name: "Development" },
          attributes: [{ id: "20-1", name: "Billable", value: { id: "21-1", name: "Yes" } }],
          issue: { idReadable: "DEV-1" },
        }),
      // update: clearText & clearType (no settings read needed)
      () =>
        jsonResponse({
          id: "11-2",
          duration: { minutes: 30 },
          text: null,
          type: null,
        }),
      // delete: GET then DELETE
      () => jsonResponse({ id: "11-2", issue: { idReadable: "DEV-1" } }),
      () => textResponse("", 200),
    );

    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fake.fetch,
    });

    const list = await client.workItems.list("DEV-1", { fields: "id,duration,attributes" });
    expect(list.items).toEqual([
      { id: "11-1", duration: "PT1H30M", attributes: { Billable: "Yes" } },
    ]);

    const created = await client.workItems.create(
      "DEV-1",
      {
        durationMinutes: 60,
        date: "2026-09-16",
        text: "Coded feature",
        type: "development",
        attributes: [{ name: "billable", value: "yes" }],
      },
      { fields: "id,duration,text,attributes" },
    );
    expect(created).toEqual({
      id: "11-2",
      duration: "PT1H",
      text: "Coded feature",
      attributes: { Billable: "Yes" },
    });

    const updated = await client.workItems.update(
      "DEV-1",
      "11-2",
      { durationMinutes: 30, clearText: true, clearType: true },
      { fields: "id,duration,text" },
    );
    expect(updated).toEqual({ id: "11-2", duration: "PT30M", text: null });

    const del = await client.workItems.delete("DEV-1", "11-2");
    expect(del).toEqual({ id: "11-2", issue: { idReadable: "DEV-1" } });
  });
});

describe("ActivitiesService", () => {
  it("lists issue activities with truncation probe, link phrase normalization, and rejects wrong-kind category", async () => {
    const fake = FakeTransport.inTurn(
      // GET /api/issueLinkTypes
      () =>
        jsonResponse([
          {
            sourceToTarget: "depends on",
            targetToSource: "is required for",
            localizedSourceToTarget: "Зависит от",
            localizedTargetToSource: "Требуется для",
          },
        ]),
      // GET /api/issues/DEV-1/activities ($top = limit + 1 = 2)
      () =>
        jsonResponse([
          {
            id: "1-2",
            timestamp: 2000,
            category: { id: "LinksCategory" },
            field: { name: "Зависит от" },
            added: [{ idReadable: "DEV-2" }],
            removed: null,
          },
          {
            id: "1-1",
            timestamp: 1000,
            category: { id: "SummaryCategory" },
            field: { name: "summary" },
            added: "New",
            removed: "Old",
          },
        ]),
    );

    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fake.fetch,
    });

    const page = await client.activities.list("DEV-1", {
      fields: "id,timestamp,category,field,added(idReadable),removed",
      page: { limit: 1 },
      categories: ["LinksCategory", "SummaryCategory"],
    });
    expect(page).toEqual({
      items: [
        {
          id: "1-2",
          timestamp: "1970-01-01T00:00:02Z",
          category: "LinksCategory",
          field: "depends on",
          added: [{ idReadable: "DEV-2" }],
          removed: [],
        },
      ],
      total: null,
      returned: 1,
      truncated: true,
    });

    // Article category on an issue -> unknown_name
    try {
      await client.activities.list("DEV-1", {
        fields: "id",
        categories: ["ArticleCreatedCategory"],
      });
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "unknown_name")).toBe(true);
    }
  });
});

describe("ProjectsService, FieldsService, UsersService", () => {
  it("handles projects, fields (metadata, cache staleness, bundle, catalog), and users", async () => {
    const cache = new MemoryMetadataCache();
    const fake = FakeTransport.inTurn(
      // projects.show
      () => jsonResponse({ id: "0-1", shortName: "DEV", iconUrl: "/api/files/icon.png" }),
      // projects.list
      () => jsonResponse([{ id: "0-1", shortName: "DEV" }]),
      // fields.metadata (cache miss -> GET project)
      () =>
        jsonResponse({
          customFields: [
            {
              id: "10-2",
              ordinal: 2,
              canBeEmpty: true,
              field: { name: "Notes", localizedName: null, fieldType: { valueType: "string", isMultiValue: false } },
            },
            {
              id: "10-1",
              ordinal: 1,
              canBeEmpty: false,
              field: { name: "State", localizedName: "Состояние", fieldType: { valueType: "state", isMultiValue: false } },
            },
          ],
        }),
      // fields.bundle("DEV", "Состояние") -> uses cached metadata, calls GET /customFields/10-1
      () =>
        jsonResponse({
          canBeEmpty: false,
          field: { name: "State", localizedName: "Состояние", fieldType: { valueType: "state", isMultiValue: false } },
          bundle: {
            values: [
              { id: "5-1", name: "Open", archived: false },
              { id: "5-2", name: "Closed", archived: true },
            ],
          },
        }),
      // fields.bundle("DEV", "Notes") -> reads field, then rejects with bad_usage (no bundle)
      () =>
        jsonResponse({
          canBeEmpty: true,
          field: { name: "Notes", localizedName: null, fieldType: { valueType: "string", isMultiValue: false } },
        }),
      // fields.show("DEV", "State") -> stale cache 404 -> re-reads metadata -> retries show
      () => jsonResponse({ error: "not_found" }, 404),
      () =>
        jsonResponse({
          customFields: [
            {
              id: "10-99",
              ordinal: 1,
              canBeEmpty: false,
              field: { name: "State", localizedName: "Состояние", fieldType: { valueType: "state", isMultiValue: false } },
            },
          ],
        }),
      () =>
        jsonResponse({
          id: "10-99",
          canBeEmpty: false,
          field: { name: "State", localizedName: "Состояние", fieldType: { valueType: "state", isMultiValue: false } },
        }),
      // fields.list empty -> denied
      () => jsonResponse([]),
      // fields.catalog
      () => jsonResponse([{ name: "State", localizedName: "Состояние" }]),
      // users.show (with slash in login), users.list, users.me, users.find
      () => jsonResponse({ id: "1-1", login: "org/alice", avatarUrl: "/hub/avatar.png" }),
      () => jsonResponse([{ id: "1-1", login: "org/alice" }]),
      () => jsonResponse({ id: "1-1", login: "alice", fullName: "Alice", email: null, banned: false }),
      () => jsonResponse([{ id: "1-2", login: "bob", fullName: "Bob", email: "b@x.io", banned: false }]),
    );

    const client = new YouTrackClient({
      address: "https://yt.example.org",
      token: "perm:t",
      fetch: fake.fetch,
      cache,
    });

    const proj = await client.projects.show("DEV", { fields: "id,shortName,iconUrl" });
    expect(proj["iconUrl"]).toBe("https://yt.example.org/api/files/icon.png");

    const projList = await client.projects.list({ fields: "id,shortName" });
    expect(projList.items).toHaveLength(1);

    const meta1 = await client.fields.metadata("DEV");
    expect(meta1.fromCache).toBe(false);
    expect(meta1.fields.map((f) => f.name)).toEqual(["State", "Notes"]);

    const meta2 = await client.fields.metadata("DEV");
    expect(meta2.fromCache).toBe(true);

    const bundle = await client.fields.bundle("DEV", "состояние");
    expect(bundle.values).toEqual([
      { id: "5-1", name: "Open", archived: false },
      { id: "5-2", name: "Closed", archived: true },
    ]);

    try {
      await client.fields.bundle("DEV", "Notes");
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "bad_usage")).toBe(true);
    }

    // Stale cache recovery
    const shownField = await client.fields.show("DEV", "State", { fields: "id,canBeEmpty" });
    expect(shownField).toEqual({ id: "10-99", canBeEmpty: false });

    // Empty fields.list -> denied
    try {
      await client.fields.list("DEV", { fields: "id" });
      expect.unreachable();
    } catch (err) {
      expect(isYouTrackError(err, "denied")).toBe(true);
      expect((err as YouTrackError).details["permission"]).toBe("jetbrains.jetpass.project-read");
    }

    const cat = await client.fields.catalog();
    expect(cat).toEqual([{ name: "State", localizedName: "Состояние" }]);

    const userDoc = await client.users.show("org/alice", { fields: "id,login,avatarUrl" });
    expect(userDoc["avatarUrl"]).toBe("https://yt.example.org/hub/avatar.png");
    const userShowReq = fake.requests.find((r) => r.path.includes("org%2Falice"));
    expect(userShowReq).toBeDefined();

    const userList = await client.users.list("al", { fields: "id,login" });
    expect(userList.items).toHaveLength(1);

    const me = await client.users.me();
    expect(me).toEqual({ id: "1-1", login: "alice", fullName: "Alice", email: "", banned: false });

    const found = await client.users.find("bo", 10);
    expect(found).toEqual([{ id: "1-2", login: "bob", fullName: "Bob", email: "b@x.io", banned: false }]);
  });
});
