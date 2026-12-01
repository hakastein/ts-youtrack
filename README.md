# ts-youtrack

Idiomatic TypeScript SDK for the YouTrack REST API, ported from [`go-youtrack`](https://github.com/hakastein/go-youtrack).

- **ESM, strict TypeScript, Node >= 20**
- **Zero runtime dependencies** (uses native `fetch`, `FormData`, `AbortSignal`)
- **Single structured error model** (`YouTrackError` with 9 closed error codes, verbatim `upstream_*` details, and `mayHaveWritten()`)
- **Send-once transport** (`redirect: "manual"`, no hidden retries, distinguishes `upstream_failed` from `write_uncertain`)
- **Full `FieldType` table** (all 14 `ValueType`s and all 20 `(valueType, multi)` pairs with encoding, decoding, and post-write verification)
- **All 11 YouTrack entity services** plus a raw `client.request(...)` escape hatch

## Installation

```bash
npm install github:hakastein/ts-youtrack#v0.1.0
```

## Quick Start

```ts
import {
  YouTrackClient,
  findIssueField,
  fieldTexts,
  isYouTrackError,
  lastComments,
} from "ts-youtrack";

const client = new YouTrackClient({
  address: "https://youtrack.example.org",
  token: process.env.YOUTRACK_TOKEN!,
  // Optional on-disk metadata cache (0700 dir, 0600 files, no token stored):
  // cacheDir: "/tmp/yt-cache",
});

// 1. Strongly typed issue read
const issue = await client.issues.get("DEV-13271");
const state = findIssueField(issue, "State"); // matches name or localizedName, case-insensitive
if (state) {
  console.log(state.name, fieldTexts(state));
}

// 2. Custom field write with metadata resolution & post-write verification
const updated = await client.issues.writeFields("DEV-13271", [
  { name: "State", values: ["In Progress"] },
  { name: "Assignee", clear: true },
]);

// 3. Document read under explicit YouTrack fields= expression
const doc = await client.issues.show("DEV-13271", {
  fields: 'idReadable,summary,customFields("Модуль системы",State),attachments(name,url),links',
  comments: lastComments(3),
});

// 4. Issue search with free-text warnings and pagination
const page = await client.issues.list("project: DEV #Unresolved", {
  fields: "idReadable,summary,customFields(State)",
  page: { skip: 0, limit: 20 },
  onWarning: (w) => console.warn(w.message, w.details),
});
console.log(page.items, page.total, page.truncated);
```

## Services

| Service | Operations |
|---|---|
| `client.issues` | `show`, `list`, `get`, `create`, `update`, `writeFields`, `delete` |
| `client.articles` | `show`, `list`, `children`, `create`, `update`, `delete` |
| `client.comments` | `list`, `create`, `update`, `delete` (for issues and articles) |
| `client.attachments` | `list`, `create` (`FormData`), `delete`, `download` |
| `client.links` | `list`, `add`, `remove` |
| `client.tags` | `list`, `create`, `delete`, `add`, `remove` |
| `client.workItems` | `list`, `create`, `update`, `delete` |
| `client.activities` | `list` (for issues and articles) |
| `client.projects` | `show`, `list` |
| `client.fields` | `show`, `list`, `metadata`, `readMetadata`, `bundle`, `catalog` |
| `client.users` | `show`, `list`, `me`, `find` |
| `client.request(...)` | Escape hatch for arbitrary YouTrack REST calls over the same transport |

## Error Handling

Every failure throws `YouTrackError` with one of 9 codes:

| Code | Meaning |
|---|---|
| `bad_usage` | Invalid arguments or project-metadata violation caught before writing |
| `unknown_name` | Field, tag, group, link phrase, or activity category not found (see `details.unknown` / `details.ambiguous`) |
| `missing_required` | Write leaves required project fields empty (`details.missing`) |
| `not_found` | HTTP 404 |
| `denied` | HTTP 401/403 or project with no visible custom fields |
| `rejected` | HTTP 400 (`details.upstream_error`, `details.upstream_message`) |
| `upstream_failed` | 5xx from YouTrack, connection error before send, timeout on read, or stale entity |
| `upstream_invalid` | Response does not match expected shape or post-write verification mismatch (`details.mismatch`) |
| `write_uncertain` | Write may have reached YouTrack but no authoritative response arrived |

```ts
try {
  await client.issues.update("DEV-1", { summary: "Updated" }, { fields: "idReadable,summary" });
} catch (err) {
  if (isYouTrackError(err, "not_found")) {
    console.error("Issue does not exist");
  } else if (isYouTrackError(err) && err.mayHaveWritten()) {
    // Either `write_uncertain` or `afterWrite === true`
    console.error("Instance may have changed:", err.code, err.details);
  }
}
```

## FieldType Primitives

```ts
import { FieldType, allValueKeys } from "ts-youtrack";

const period = new FieldType("period", false);
period.known();      // true
period.className();  // "PeriodIssueCustomField"
period.encode("PT1H30M"); // { body: { minutes: 90 }, key: "PT1H30M" }

const state = new FieldType("state", false);
state.hasBundle();   // true
state.named();       // true
state.same("open", "Open"); // true

allValueKeys();      // ["name", "login", "minutes", "text"]
```

## Metadata Cache

- `MemoryMetadataCache`: in-memory cache with 24h TTL for user star ID.
- `FileMetadataCache` (or `cacheDir` option on `YouTrackClient`): persists project metadata, instance field catalogue, and star ID in a `0700` per-`(address, token)` SHA-256 directory with `0600` files and no token stored on disk.

Cache entries confirm and never cause false refusals: any discrepancy with YouTrack triggers a single fresh read.

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
```

## License

MIT
