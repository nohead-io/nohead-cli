# Changelog

Changes to the `nohead` CLI (`@nohead/cli`, and `nohead`, which runs it) that
you can notice. Versions follow [Semantic Versioning](https://semver.org):
new commands and options are minor releases; a change that could break your
scripts (output, exit codes, flags) is a major one. Before 1.0, a minor release
may also break scripts, and its notes mark each such change **Breaking**. Each
release's section is its GitHub release's notes.

## 0.17.0

- `schema types` writes a TypeScript interface for each collection's record
  data (`PostsData`) from `nohead.schema.yaml`, or from the project with
  `--remote`, to `nohead-types.d.ts`: choices as unions, lists as arrays, and
  fields that aren't required as optional. Pass one to the SDK:
  `nohead.records.list<PostsData>("posts")`. A collection with rich text
  takes the type a read gets it as: `PostsData<string>` for HTML, Markdown or
  text, `PostsData<RichTextNode>` for the document.
- `assets get` shows a video's `length`, and `--json` has it as `duration_ms`,
  with `has_audio`.
- `--returned` and a schema file's `returned` take `duration_ms`, a video's
  length in public search hits.

## 0.16.0

- `assets get` leaves out a video's `pixels` when its longer side is 2000 or
  more. The API gives the size of the video's poster, which is scaled down to
  fit 2000×2000, so the video itself may be larger. `--json` is unchanged.
- `records list` and `search` title records as the web app does, by their
  collection's first text field with one value. A record whose collection
  starts with a relation used to show the related record's ID. A key without
  the **Read schema** scope still gets each record's first text. `--json` is
  unchanged.
- **Breaking:** `assets list` lists uploaded files only, no longer uploads
  that are unfinished or failed, so its table has no `STATUS` column.

## 0.15.0

- With the sign-in of `nohead login`, `records import` and `import` can put
  the same file into another of your projects within 24 hours. Both reused
  the first project's idempotency keys, so the second import was refused, or
  reported the first project's records as created.
- **Breaking:** when the sign-in of `nohead login` reaches several projects
  and none is chosen, a command that names a collection by its slug, such as
  `records list posts`, exits with 2, a usage error, as other commands do. It
  exited with 1.
- `records bulk` changes any number of large records. The API changes at most
  10 MB of records in a batch and reports the rest as failed; the command
  sends those again in further batches.
- `import` points the videos in rich text at their imported copies, as it
  does images, and leaves out and counts those whose file wasn't copied. A
  record that shows a video would have been refused.

## 0.14.0

- When the sign-in of `nohead login` was revoked in Nohead, a command says
  to run `nohead login` again, as it does once the sign-in expires, rather
  than only that its token was refused.
- **Breaking:** with `--json`, stderr carries only the error, as one JSON
  document: progress and summary lines (`Exported 2 posts records`,
  `Uploaded …`, a migration's status) are left out. That includes the plan
  `schema push` prints before it asks for `--yes`: its refusal points to
  `schema diff --json` for the same file, which has it on stdout. What stays: the browser
  sign-in's instructions and the wait for an API key on stdin.
- `export` records what its key couldn't read in the manifest: `skipped`
  has the reason for drafts or assets left out, for scripts that check an
  export is whole (with `--json`, stdout prints the manifest).
- **Breaking:** an option or argument that takes a number, an asset kind or
  a field type names it and the value in its error, then shows the
  command's help, like commander's own refusals. A number is digits only:
  `0x10`, `1e2` and `+5` are refused. `--limit ten` now says
  `option '--limit <n>' argument 'ten' is invalid. It must be a whole number of 1 or more.`
  rather than `--limit must be a positive integer`. The exit code is still
  2, and `--json` still prints the error envelope.
- `--expand` reads its comma-separated list as the other list options do
  (`--events`, `--options`, `--kind`): spaces around an item and empty items
  are dropped, so `--expand "author, tags"` works.
- `assets upload` and `import` give up on a stalled API call after the usual
  60 seconds. Only the file's transfer gets longer for a large file; before,
  the calls around it did too.
- `schema push` and `import` say `1 record` or `2 records` where they said
  `record(s)`, and a failed line of `records import` lists its details as
  `import` does (`; title: is required`).

## 0.13.1

- `nohead login` sends the browser back to a page on Nohead once you allow
  or deny the sign-in, instead of a plain text page from the CLI.
- `nohead login` and errors use color and bold in a terminal that shows
  them (not with `NO_COLOR`, nor when piped), and the sign-in's success
  line says where the CLI saved it.

## 0.13.0

- **Breaking:** `nohead login` signs the CLI in as an app you approve in the
  browser: you choose the projects it reaches (some, or all of yours) and
  whether it may change the schema, and it works within your role there.
  The browser comes back to the CLI on this machine; where none opens (an
  SSH session), you paste a code the page shows, or with no terminal either
  (a coding agent), the agent finishes with `nohead login --code <code>`. One sign-in covers those
  projects: choose one per command with `--project`, `NOHEAD_PROJECT` or
  `nohead link`, or none when it reaches only one. Its token refreshes
  itself, and `nohead logout` revokes it. A project API key piped in (`echo
$KEY | nohead login`) and `NOHEAD_API_KEY` work as before. An older CLI's
  browser sign-in stops working once the API moves to this one: update, then
  sign in again.
- `webhooks create` says after the signing secret that it won't be shown
  again.
- `schema pull` writes a field's options in the file's order (`description`
  first, `min` before `max`), as it reads them, rather than in the order the
  API stores them. A file pulled again changes only in that order.

## 0.12.0

- **Breaking:** the schema file groups a field's search settings under
  `search`, one key per idea, in the order `searchable`, `filterable`,
  `sortable`, `returned`. They replace the top-level `searchable`,
  `filterable`, `sortable`, `included`, `expanded` and `searched`; a file
  that still has those is a usage error that says where each one goes now.
  - `returned: false` leaves a field out of public search hits; an asset's
    `returned` lists its parts (`returned: [image_url, alt]`), and a
    relation's the related collection's fields by key (`returned: [name]`).
    `returned: true`, the default, isn't written, nor an empty group.
  - A relation's `searchable` lists the related fields searches match
    (`searchable: [name]`), or is false; `searchable: true` is refused, as
    a relation holds IDs, no words.

  ```yaml
  author:
    type: relation
    collection: people
    search:
      searchable: [name]
      filterable: true
      returned: [name, portrait]
  ```

- **Breaking:** `nohead fields add`, `update` and `migrate` take
  `--searchable [fields]` (a relation's related field keys),
  `--returned [list]` (an asset's parts, or a relation's related field
  keys) and `--no-returned`, beside `--[no-]searchable`, `--[no-]filterable`
  and `--[no-]sortable`. They send only the settings given, which the API
  merges onto the field's. `--included`, `--no-included`, `--expanded` and
  `--searched` are gone.
- Needs the API's grouped search settings, which refuses the old top-level
  keys.

## 0.11.0

- `--idempotency-key` works with commands that send several requests: each
  gets its own key, `<key>:0`, `<key>:1` and so on. `records bulk` with more
  than 100 records no longer fails on its second batch, and `assets upload`
  no longer drops the key. `import <dir>` and `schema push` ignore the flag,
  as its help now says.
- `nohead webhooks get <id>` shows a webhook and how its deliveries are
  doing: since when they fail, the last attempt's status code or error, and
  the last success.
- `nohead webhooks update <id>` changes a webhook's URL, events, description
  or `--[no-]published-only`, and turns it off (`--disable`) or on again
  (`--enable`), as after Nohead disabled it for failing.
- `webhooks create --events` refuses a list with no event type (`--events ""`)
  instead of sending an empty one, and `--description ""` leaves the
  description empty (null), as in `webhooks update`.
- `schema push` (and `schema diff`'s previews) no longer refuse a relation
  that becomes required, or migrates (such as to `multiple`), while its
  `expanded` or `searched` lists a field the same push adds to the related
  collection. They stopped with "isn't a field of" (exit 2) before changing
  anything.
- **Breaking:** `nohead drafts list --record <id>` takes no collection: one
  given with `--record` is a usage error instead of being ignored. Before,
  `--record` needed one.
- A broken saved config file (not JSON, say) no longer stops commands that
  use no saved API key: `--help`, `health`, and commands run with
  `NOHEAD_API_KEY`. `login`, `logout` and `link` still refuse it, before
  changing anything.
- `nohead import` reports a damaged `manifest.json` (no list of collections
  or project ID, a collection without its counts or listed twice), and
  record or draft IDs with spaces or control characters, as a damaged
  export, exit code 2, before importing anything, instead of an unexpected
  error partway through.
- **Breaking:** API keys saved by 0.3.0 or earlier, which no later version
  has saved again, are no longer read: run `nohead login` again.
- `nohead fields add`, `update` and `migrate` take the field settings the
  schema file has: `--min-length`, `--accepted-types` (asset fields),
  `--included`/`--no-included` (public search hits), `--expanded` (an
  asset's parts, or the related collection's fields by key) and
  `--searched` (relation fields, the related collection's fields by key).
- `nohead collections create blog-posts` names the collection "Blog Posts",
  as the schema file does, so the next `schema pull` writes no `name`.
- `nohead search` labels each hit with its first text value that isn't
  blank, as `nohead records list` does.
- Built on `@nohead/sdk` 0.24.0.

## 0.10.0

- **Breaking:** `nohead webhooks list` says how each webhook is doing: its
  STATUS is `failing` while its deliveries fail, and `disabled (failing)`
  when Nohead disabled it after 3 days of failures (enable it again in the
  web app). A script reading that column for `enabled` should use `--json`
  (`enabled`, `failing_since`, `disabled_reason`).
- `nohead schema push` puts the fields of collections it creates in the
  file's order in one push, relations into collections the same push creates
  included; a second push did that before.
- Built on `@nohead/sdk` 0.23.0.

## 0.9.0

- The schema file keeps each field's public search options:
  - `included: false` leaves a field out of public search hits.
    `included: true`, the default, isn't written.
  - An asset or relation field's `expanded` lists what hits return of what
    it points at: an asset's parts (`[image_url, dimensions, alt]`), or the
    related collection's fields by key (`expanded: [name, portrait]`).
  - A relation field's `searched` lists the related fields searches match
    (`searched: [name]`).

  `schema push` sends related fields as field IDs, and `schema pull` writes
  them back as keys.

- `schema push` no longer dry-runs a field change that only touches its
  description or search settings (searchable, filterable, sortable,
  included), since those can't make its values invalid.
- Counts in messages agree with their number: "Imported 2 records into
  1 collection", "+ collection posts (1 field)", "1 record: 1 converted", not
  "1 collections", "1 fields" or "1 records" (`import`, `export`,
  `records export`/`import`, `schema pull`/`diff`/`push`, field migrations).
  `--json` output is unchanged.

## 0.8.1

- `schema diff` and `schema push` count the plan's collections per project,
  as the API now limits them: "Your plan allows 5 collections per project, and
  this project has room for 1". Before, they counted the whole organization.
- `nohead import` creates each collection after the ones its relations point
  at, and sets a relation when its record is created if the target exists
  already, so records with a required relation import (before, every
  relation waited for a second pass, and records with a required one were
  refused). A required relation to a record later in the same collection, or
  around a cycle of collections, still can't be set on create. A record that
  fails shows the API's field errors, and `relinked` in `--json` output counts
  records whose relations were set on create too.

## 0.8.0

- Field updates and migrations (`fields update`, `fields migrate`,
  `schema push`) send only the options that change, and `null` for each one
  removed, as the API now merges a field's configuration. An option changed
  meanwhile in the web app, and not by this command, stays as it is. Needs
  the API with merged configurations.
- `schema diff` and `schema push` show a field's options as that change: only
  the ones that differ, with `null` for each one the file removes.
- `assets upload` leaves a file's content type to the API unless
  `--content-type` gives one: the API types it by its filename, the same for
  every client, instead of the CLI's `mime` package. Needs `@nohead/sdk`
  0.19.

## 0.7.0

- `nohead assets upload --alt <text>` sets a file's alt text as it uploads
  (one file at a time).
- `nohead records create --publish` creates the record published, in one
  request.
- `nohead import` uploads each file with its alt text, and creates a published
  record that has no relations to set published, so neither takes a second
  request.

## 0.6.0

- `nohead schema push` and `diff` handle a field migrated to a relation into
  a collection the same push creates. It can't be previewed before that
  collection exists, so `diff` says so, and `push` needs `--clear-invalid`
  (the new collection has no records, so any value the field holds is
  cleared); it creates the collection, then migrates the field. A conversion
  that isn't possible at all is still refused before anything changes. Before, both
  stopped with `no collection "…" in the project or the file`, though the
  file defined it.
- `nohead schema push` (and `nohead import`, which pushes the export's
  schema) refuses a file whose new collections won't fit the organization's
  plan before creating any, saying how many the plan allows and how many are
  left. The limit counts every project in the organization. Before, a push
  created collections until the API refused one, leaving the project half set
  up. `nohead schema diff` says how many are left whenever the file creates
  collections, and whether push would be refused (`collections` in `--json`).
  It needs an API that reports the room (an API key with `schema:write`);
  otherwise the API's own limit applies, as before.

## 0.5.0

- `--help` ends with a link to the CLI's docs, for every command.
- `nohead webhooks create --published-only` creates a webhook that sends only
  changes to published content: no drafts, schedules or edits to unpublished
  records. `nohead webhooks list` marks such webhooks with
  `(published only)` after their events.
- Runs on `@nohead/sdk` 0.12.0.

## 0.4.1

- Runs on `@nohead/sdk` 0.9.0: a redirect from the API is an error that
  says to check the API's address, never followed with your key, and a
  slow response that keeps arriving no longer times out.

## 0.4.0

- `BROWSER=none` keeps `nohead login` from opening a browser: it only
  prints the page to open, as over SSH.
- `nohead login` signs you in with the browser, at a terminal or run by a
  coding agent (no terminal and nothing on stdin). It prints a code, then
  opens the web app (or, over SSH or without a display, prints the page to
  open), where you check the code and choose the project, the key's scopes
  and its expiry; the CLI waits for you to choose Allow and saves the new
  key for that project, as a piped key is saved. In a folder that uses a
  project (`--project`, `NOHEAD_PROJECT` or a `nohead.json`), it asks for a
  key for that project, the only one the page then offers. Approving another
  sign-in from the same machine for the same project replaces the key: the
  CLI saves the new one, and the earlier one is revoked. The code and the
  page go to stderr even with `--json`; stdout carries the same result as
  for a piped key. A key piped in (`echo "$KEY" | nohead login`) is checked
  and saved as before, replacing the saved key without revoking it. When
  stdin is left open with nothing on it (`ssh host nohead login` without
  `-t`), it says on stderr after a second that it is waiting for a key
  there.
- **Breaking:** `nohead login` at a terminal no longer asks you to paste an
  API key: it signs you in with the browser. To save a key you already
  have, pipe it in. With nothing on stdin it signs in with the browser too;
  something piped in that holds no key (an unset variable in
  `echo "$KEY"`) still fails with exit code 2, and so does a login with no
  key in CI (`CI` set), which can't wait for a browser.
- **Breaking:** API keys are saved by project, and profiles are gone:
  `--profile` and `NOHEAD_PROFILE` no longer exist. An API key belongs to
  one project, so choosing a project now chooses its saved key: a command
  works in `--project`, else `NOHEAD_PROJECT`, else the project in the
  nearest `nohead.json` (in the current folder or one above it), else the
  project of the only saved key. With keys saved for several projects and
  none chosen, a command exits 2 and lists them. `nohead login` saves a key
  for its project next to other projects' keys (a new key for the same
  project replaces the old one) and says which project it saved;
  `nohead logout` forgets the key of the project in use. Keys saved as
  profiles by earlier versions keep working: each is read as its project's
  key, and the config file is saved in the new shape the next time it
  changes. `NOHEAD_API_KEY` still wins over saved keys, in its own project
  (or `--project`, or `NOHEAD_PROJECT`); `nohead.json` doesn't apply to it.
  With `--json`, `login` prints `replaced` (whether it replaced a saved
  key) instead of `profile`, and `logout` prints `project_id` instead.
- `nohead link <project>` writes `nohead.json` in the current folder,
  `{ "project": "prj_..." }`, so commands run there or below use that
  project and its saved key. It holds no secret: commit it. Linking a
  folder that has one replaces its project and keeps anything else in it.
- `nohead whoami` says which project is in use and where it came from
  (`--project`, `NOHEAD_PROJECT`, a `nohead.json` and its path, the only
  saved key, or `NOHEAD_API_KEY`), and names a folder's `nohead.json` that
  something else overrides; with `--json`, in `project_id`,
  `project_source`, `link_file` and `unused_link_file`.
- `nohead login` says when the key's project isn't the one the folder (or
  `--project`, `NOHEAD_PROJECT`) uses.
- `--api-url` is no longer in `--help`: there is one API,
  `https://api.nohead.io`. It and `NOHEAD_API_URL` still work, for a local
  or test API.
- Every list command pages: `collections list`, `collections history`,
  `fields list`, `migrations list`, `webhooks list`, `webhooks deliveries`
  and `audit` stopped at the first 100 (`audit`: its `--limit`) without
  saying there were more. Like `records list`, they now end with
  `More: --cursor <cursor>` when there are, and take `--limit`, `--cursor`
  and `--all` (every page). `records history` takes `--all` too, and
  `assets list` takes `--limit`. `--all` reads 100 to a page whatever the
  command's default page size. A `--limit` that is not a positive integer
  is refused before any request, by `search` too.
- Commands that take a field key (`fields update`, `fields delete`,
  `fields restore`, `fields migrate`) find a field in a collection with
  more than 100 fields; they looked in the first 100 only.
- An empty environment variable counts as unset, as in the SDKs: an empty
  `NOHEAD_API_KEY`, `NOHEAD_API_URL` or `NOHEAD_PROJECT` (say,
  `NOHEAD_API_KEY=` in an `.envrc`) no longer hides the saved key, and an empty `XDG_CONFIG_HOME` no longer moves the
  config file into the current directory.
- A list page that says there is more but gives no cursor no longer ends
  with `More: --cursor null`; like the SDKs, the CLI stops there.
- With `--json`, usage errors (a missing argument, an unknown command or
  option) print the error envelope on stderr, as other errors do, such as
  `{ "error": { "type": "invalid_request", "message": "missing required argument 'id'" } }`,
  instead of commander's message and the command's help. They still exit 2.
- Options and arguments with a fixed set of values (`records list`,
  `records bulk` and `records export` `--status`, the `records bulk`
  action, `records scheduled --sort`, `assets url --fit` and `--format`,
  `webhooks deliveries --status`) list their choices in `--help`, and refuse
  any other value as other usage errors do, with a new message such as
  `option '--fit <fit>' argument 'crop' is invalid. Allowed choices are contain, cover, fill.`
  `assets url` checks `--fit` and `--format` before any request, and
  `webhooks deliveries --status` before the API sees it. Flags that cannot
  go together (`fields update --required --optional`, and in
  `fields migrate` also `--multiple --single` and `--backfill --backfill-json`)
  say so in the same way: `option '--optional' cannot be used with option '--required'`.
- `assets download` and `export --include-files` treat storage that cannot
  be reached like the API: they exit 3 with `network_error` (it was exit 4,
  `Unexpected error`). A download gives up after the time an upload of the
  file may take (a minute, longer for a large file), with the same error.
- Numbers and field types given to a command are checked before it makes
  any request, with the same messages: `fields migrate --type`,
  `--max-length`, `--min` and `--max` on `fields update` and
  `fields migrate` (which looked the field up first), and `assets url`
  `--width`, `--height` and `--quality` (which read the asset first). An
  empty `--if-revision ""` is refused as not a positive integer; it was
  ignored, so the write went ahead unguarded.
- `import` checks `assets.jsonl` (with `--include-files` exports) along
  with the records and drafts, and lists its problems (a line without an
  asset ID, the file missing) in the same `incomplete or damaged` error
  instead of stopping at the first.

## 0.3.0

- `nohead assets download` and `nohead export --include-files` fetch files
  from the asset's `file_url` (the API's download links are gone), on
  `@nohead/sdk` 0.8.0. **Breaking:** `assets download` now saves a deleted
  asset's file too, until it is purged (it was refused with `deleted`); an
  asset whose upload was never completed has no file, and exits 1 with
  `not_uploaded`.

## 0.2.0

- `nohead assets list --search <words>` finds assets whose filename or alt
  text has every word, and `--kind image,video` lists only assets of those
  kinds (`image`, `video`, `audio`, `document` or `other`). `--all` follows
  every page, and `--cursor` continues from one: without them the list ends
  at 100 with the cursor for the next page, as `records list` does.

- **Breaking (for scripts):** `nohead --version` also prints the SDK version
  it calls the API through, such as `0.2.0 (SDK 0.7.0)`. The CLI's own version stays
  the first word; a script that compares the whole output should read that
  word instead (`nohead --version | cut -d" " -f1`).

## 0.1.0

The first release.

- Install with `npm install -g @nohead/cli`, or run `npx nohead`. It talks to
  `https://api.nohead.io` unless `--api-url` or `NOHEAD_API_URL` says
  otherwise.
- `nohead login` (named profiles; at a terminal it reads the key without
  echoing it), `whoami`, `health`.
- Collections, fields, migrations, records (history, revision, diff, revert,
  bulk, import/export as JSON Lines), drafts (create, update, merge now or on
  a schedule, discard), assets (`assets update --filename --alt` renames one
  and sets its alt text), search, webhooks, audit.
- Schema as code (`schema pull`, `diff`, `push`) and project export/import,
  drafts and assets' alt text included. A push puts fields in the file's
  order with one reorder, after adding new ones.
- `--json` output, stable exit codes (0-4), retries for rate limits and
  transient failures.
- `assets url <id>` builds a rendition URL from the image's `image_url`, with
  no request for it; `--json` prints `{ "url": ... }`.
- `collections create --public-search` and
  `collections update --[no-]public-search` include a collection in public
  search or remove it; `collections search-index` shows the index's name. Schema files carry it
  (`public_search: true`), so schema push and project export/import keep it.
