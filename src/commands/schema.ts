import type { Command } from "commander"

import type {
  Collection,
  FieldCreate,
  FieldMigrationPreview,
} from "@nohead/sdk"
import type { CommandContext } from "../context.ts"
import { CliError, ExitCode, unwrap } from "../errors.ts"
import { readSource, usageError } from "../input.ts"
import { count, printNotice, printResult } from "../output.ts"
import {
  fromCollections,
  fromYaml,
  RELATED_LISTS,
  searchOf,
  toYaml,
  type FieldSpec,
} from "../schema/format.ts"
import {
  applicable,
  describeChange,
  planChanges,
  type Change,
} from "../schema/plan.ts"
import { toTypeScript } from "../schema/types.ts"
import { counts, waitFor } from "./migrations.ts"
import { configurationChange } from "../field-types.ts"

const DEFAULT_FILE = "nohead.schema.yaml"
const DEFAULT_TYPES_FILE = "nohead-types.d.ts"

/**
 * The diff command for a file, quoted for a shell where it needs to be. A
 * leading - would read as an option and a leading = as zsh's command lookup.
 */
function diffCommand(file: string) {
  if (file === DEFAULT_FILE) return "nohead schema diff --json"
  const path = /^[-=]/.test(file) ? `./${file}` : file
  const quoted = /^[\w@%+=:,./-]+$/.test(path)
    ? path
    : `'${path.replaceAll("'", `'\\''`)}'`
  return `nohead schema diff ${quoted} --json`
}

/** Every active collection in the project, across pages. */
export async function remoteCollections(
  ctx: CommandContext
): Promise<Collection[]> {
  return unwrap(
    Array.fromAsync((await ctx.project()).collections.list({ limit: 100 }))
  )
}

async function plan(ctx: CommandContext, file: string) {
  const desired = fromYaml(await readSource(ctx.runtime, file), file)
  const remote = await remoteCollections(ctx)
  return {
    remote,
    changes: planChanges(desired, fromCollections(remote), remote),
  }
}

function describePlan(changes: Change[]): string {
  if (applicable(changes).length === 0)
    return ["Schema is up to date.", ...changes.map(describeChange)].join("\n")
  return changes.map(describeChange).join("\n")
}

/** Field IDs by collection slug, then API key, as the push learns them. */
export type FieldIds = Map<string, Map<string, string>>

export function fieldIdsOf(collections: Collection[]): FieldIds {
  return new Map(
    collections.map((c) => [
      c.slug,
      new Map(c.fields.map((f) => [f.key, f.id])),
    ])
  )
}

/**
 * A related field's ID from a schema file's list: its key among the target
 * collection's `known` fields, or an ID written as one.
 */
function relatedId(
  known: Map<string, string> | undefined,
  item: unknown
): string | undefined {
  const key = String(item)
  return known?.get(key) ?? (key.startsWith("fld_") ? key : undefined)
}

/**
 * A field's options as the API's configuration: a relation's target
 * collection resolves slug -> ID (null, when an option is removed, stays),
 * and the related fields its searches match and its search hits return
 * (`search.searchable`, `search.returned`) key -> ID (`target`: the
 * relation's target collection, by slug).
 */
export function apiOptions(
  options: Record<string, unknown>,
  ids: Map<string, string>,
  key: string,
  fields: FieldIds = new Map(),
  target?: unknown
): Record<string, unknown> {
  const { collection, ...rest } = options
  const configuration: Record<string, unknown> = { ...rest }
  if (typeof target === "string" && Object.keys(searchOf(rest)).length > 0) {
    const search = { ...searchOf(rest) }
    const known = fields.get(target)
    for (const setting of RELATED_LISTS) {
      const listed = search[setting]
      if (!Array.isArray(listed)) continue
      search[setting] = listed.map((item: unknown) => {
        const id = relatedId(known, item)
        if (!id)
          throw usageError(
            `Field ${key}: search.${setting} lists ${String(item)}, which isn't a field of ${target}`
          )
        return id
      })
    }
    configuration.search = search
  }
  if (collection === null) configuration.target_collection_id = null
  else if (typeof collection === "string") {
    const target =
      ids.get(collection) ??
      (collection.startsWith("col_") ? collection : undefined)
    if (!target)
      throw usageError(
        `Field ${key}: no collection "${collection}" in the project or the file`
      )
    configuration.target_collection_id = target
  }
  return configuration
}

/** A field spec as an API field definition. */
function fieldBody(
  field: FieldSpec,
  ids: Map<string, string>,
  fields?: FieldIds
): FieldCreate {
  return {
    name: field.name,
    key: field.key,
    type: field.type,
    required: field.required,
    multiple: field.multiple,
    configuration: apiOptions(
      field.options,
      ids,
      field.key,
      fields,
      field.options.collection
    ),
  } as FieldCreate // any type's options; the API checks them against the type
}

type MigrateChange = Extract<Change, { kind: "migrate_field" }>
type UpdateChange = Extract<Change, { kind: "update_field" }>

/**
 * A field migration for a change. A unique target is refused while values
 * would be shared (`duplicate_values`), dry runs included. A relation's
 * related lists leave out the fields the push has yet to add to its target
 * (`adding`: dry runs come before any): they can't make values invalid.
 */
function migrationBody(
  change: MigrateChange | UpdateChange,
  ids: Map<string, string>,
  clearInvalid: boolean,
  fields: FieldIds,
  adding: FieldKeys
) {
  const { type, multiple, required } = change.to
  // The API merges the change onto the options that carry over.
  const options =
    change.kind === "migrate_field"
      ? configurationChange(change.from.options, change.to.options)
      : { ...change.changes.options }
  const target = change.to.options.collection
  if (typeof target === "string" && Object.keys(searchOf(options)).length > 0) {
    const known = fields.get(target)
    const search = { ...searchOf(options) }
    for (const setting of RELATED_LISTS) {
      const listed = search[setting]
      if (!Array.isArray(listed)) continue
      const exist = listed.filter(
        (item: unknown) =>
          relatedId(known, item) || !adding.get(target)?.has(String(item))
      )
      // A list of only fields to come is left out, so the field keeps its
      // current setting until they exist (and the dry run can't check them).
      if (exist.length > 0 || listed.length === 0) search[setting] = exist
      else delete search[setting]
    }
    if (Object.keys(search).length > 0) options.search = search
    else delete options.search
  }
  return {
    type,
    multiple,
    required,
    configuration: apiOptions(
      options,
      ids,
      change.to.key,
      fields,
      change.to.options.collection
    ),
    on_invalid: clearInvalid ? ("clear" as const) : ("fail" as const),
  }
}

/** A change's dry run as a migration: what it would do to records. */
function dryRun(
  ctx: CommandContext,
  change: MigrateChange | UpdateChange,
  ids: Map<string, string>,
  clearInvalid: boolean,
  fields: FieldIds,
  adding: FieldKeys
) {
  return unwrap(
    ctx.api.migrations.create(ids.get(change.slug) ?? change.slug, {
      field_id: change.field_id,
      ...migrationBody(change, ids, clearInvalid, fields, adding),
      dry_run: true,
    })
  )
}

/**
 * Changes that can tighten a field: becoming required, or new options (a
 * shorter max_length, fewer enum options). The API refuses them while records
 * would violate the new settings, so they are dry-run like migrations first.
 */
function tightens(change: Change): change is UpdateChange {
  return (
    change.kind === "update_field" &&
    (change.changes.required === true ||
      Object.keys(change.changes.options ?? {}).some(
        (option) => !LOOSE_OPTIONS.has(option)
      ))
  )
}

/** Options that never make a field's values invalid: help text and search. */
const LOOSE_OPTIONS = new Set(["description", "search"])

/** Field keys by collection slug. */
type FieldKeys = Map<string, Set<string>>

/** The fields this push adds, or renames to, by collection. */
function fieldsAdded(todo: Change[]): FieldKeys {
  const added: FieldKeys = new Map()
  const add = (slug: string, key: string) =>
    added.set(slug, (added.get(slug) ?? new Set()).add(key))
  for (const change of todo) {
    if (change.kind === "create_collection")
      for (const field of change.collection.fields)
        add(change.collection.slug, field.key)
    else if (change.kind === "add_field") add(change.slug, change.field.key)
    else if (change.kind === "update_field" && change.changes.key)
      add(change.slug, change.changes.key)
  }
  return added
}

/**
 * The collection a field change makes a relation point at, when this push
 * creates it: it doesn't exist yet, so nothing can be dry-run against it.
 */
function newTarget(change: Change, todo: Change[]): string | undefined {
  if (change.kind !== "migrate_field" && change.kind !== "update_field")
    return undefined
  const target = change.to.options.collection
  return todo.some(
    (c) => c.kind === "create_collection" && c.collection.slug === target
  )
    ? (target as string)
    : undefined
}

/**
 * Dry runs of the plan's field migrations: what each would do to records.
 * A migration to a relation into a collection this push creates can't be
 * dry-run before that collection exists; it is listed under `waiting`.
 */
async function previewMigrations(
  ctx: CommandContext,
  remote: Collection[],
  todo: Change[],
  { clearInvalid }: { clearInvalid: boolean }
): Promise<{
  previews: { change: MigrateChange; preview: FieldMigrationPreview }[]
  waiting: { change: MigrateChange; target: string }[]
}> {
  const ids = new Map(remote.map((c) => [c.slug, c.id]))
  const fields = fieldIdsOf(remote)
  const adding = fieldsAdded(todo)
  const previews = []
  const waiting = []
  for (const change of todo) {
    if (change.kind !== "migrate_field") continue
    const target = newTarget(change, todo)
    if (target) {
      // Its counts would mean nothing, but a dry run against a collection
      // that exists (the field's own) still refuses a conversion that isn't
      // possible at all, before anything is created.
      const own = ids.get(change.slug) ?? change.slug
      await dryRun(
        ctx,
        change,
        new Map(ids).set(target, own),
        clearInvalid,
        fields,
        adding
      )
      waiting.push({ change, target })
      continue
    }
    const preview = await dryRun(ctx, change, ids, clearInvalid, fields, adding)
    previews.push({ change, preview })
  }
  return { previews, waiting }
}

/** Why a migration into a collection this push creates needs --clear-invalid. */
function waitingNote({
  change,
  target,
}: {
  change: MigrateChange
  target: string
}): string {
  return `${change.slug}.${change.key}: migrates to a relation into "${target}", which this push creates, so it runs once "${target}" exists and can't be previewed; "${target}" has no records then, so any value the field holds is cleared (push with --clear-invalid)`
}

/** The project's collections against its plan, from the key's `/v1/me`. */
type Room = { usage: number; limit: number | null }

/**
 * Collections the plan creates, and the project's room for them, when the API
 * says (an API key with `schema:write`), so a push can stop before creating
 * any.
 */
async function collectionRoom(
  ctx: CommandContext,
  todo: Change[]
): Promise<(Room & { creating: number }) | undefined> {
  const creating = todo.filter((c) => c.kind === "create_collection").length
  if (creating === 0) return undefined
  const me = await unwrap(ctx.api.me.get())
  // Null for a key without schema:write; an older API leaves it out.
  const room = me.api_key?.collections
  return room ? { ...room, creating } : undefined
}

function describeRoom({
  creating,
  usage,
  limit,
}: Room & { creating: number }): string | undefined {
  if (limit === null) return undefined
  const left = Math.max(limit - usage, 0)
  return `Your plan allows ${count(limit, "collection")} per project, and this project has room for ${left}; this would create ${creating}.`
}

function tooMany(room: Room & { creating: number }): boolean {
  return room.limit !== null && room.usage + room.creating > room.limit
}

/**
 * Puts a collection's fields in the order of `keys`, every field by its key.
 * A reorder lists every field, so it fails if they changed since the plan
 * (another push, the web app); what was applied stays.
 */
async function reorderFields(
  ctx: CommandContext,
  slug: string,
  collectionId: string,
  keys: string[],
  fieldIds: FieldIds,
  writes: ReturnType<CommandContext["writeOptions"]>
) {
  const changed = new CliError(ExitCode.ApiError, {
    type: "schema_changed",
    message: `${slug}: its fields changed during the push, so they were not put in the file's order; run the push again`,
  })
  const known = fieldIds.get(slug)
  const ordered = keys.map((key) => known?.get(key))
  if (ordered.some((id) => id === undefined)) throw changed
  try {
    await unwrap(
      ctx.api.fields.reorder(
        collectionId,
        { field_ids: ordered as string[] },
        writes
      )
    )
  } catch (error) {
    if (
      error instanceof CliError &&
      error.body.details?.some((d) => d.field === "field_ids")
    )
      throw changed
    throw error
  }
}

/**
 * Applies a plan (see planChanges): collections first (relations to new
 * collections once those exist, then the file's field order), then collection
 * and field changes, then field migrations one at a time, each waited for.
 * Migrations are previewed before anything is changed. Returns the number of
 * changes applied and slug -> ID.
 */
export async function applyPlan(
  ctx: CommandContext,
  remote: Collection[],
  todo: Change[],
  options: { clearInvalid: boolean }
): Promise<{ applied: number; ids: Map<string, string> }> {
  const ids = new Map(remote.map((c) => [c.slug, c.id]))
  const fieldIds = fieldIdsOf(remote)
  const migrations = todo.filter((c) => c.kind === "migrate_field")

  // Refuse a plan that the project's collection limit won't fit, before
  // creating any of it.
  const room = await collectionRoom(ctx, todo)
  if (room && tooMany(room))
    throw new CliError(ExitCode.ApiError, {
      type: "plan_limit_exceeded",
      message: `${describeRoom(room)} Nothing was changed; delete collections you no longer need, or upgrade the plan.`,
    })

  // Check tightening changes before changing anything. (Duplicates for a new
  // `unique` refuse the dry run.) A relation pointed at a collection this push
  // creates can't be checked yet; the API refuses that change if the field
  // holds values.
  const adding = fieldsAdded(todo)
  for (const change of todo.filter(tightens)) {
    if (newTarget(change, todo)) continue
    const preview = await dryRun(ctx, change, ids, false, fieldIds, adding)
    if (preview.records.invalid > 0)
      throw new CliError(ExitCode.ApiError, {
        type: "validation_error",
        message: `${change.slug}.${change.key}: ${count(preview.records.invalid, "record")} would not meet the new settings (missing or no longer valid values), so nothing was changed; fix them, or migrate the field with a backfill (nohead fields migrate --help)`,
      })
  }

  // Preview every migration before changing anything.
  const { previews, waiting } = await previewMigrations(
    ctx,
    remote,
    todo,
    options
  )
  if (waiting.length > 0 && !options.clearInvalid)
    throw new CliError(ExitCode.ApiError, {
      type: "validation_error",
      message: `${waiting.map(waitingNote).join("\n")}\nNothing was changed.`,
    })
  for (const item of waiting) printNotice(ctx, waitingNote(item))
  for (const { change, preview } of previews) {
    if (preview.records.invalid > 0 && !options.clearInvalid) {
      throw new CliError(ExitCode.ApiError, {
        type: "validation_error",
        message: `${change.slug}.${change.key}: values in ${count(preview.records.invalid, "record")} cannot be converted, so nothing was changed; fix them or push with --clear-invalid`,
      })
    }
  }

  const writes = ctx.writeOptions(null)
  let applied = 0
  const creates = todo.filter((c) => c.kind === "create_collection")
  const creating = new Set(creates.map((c) => c.collection.slug))
  // Relations to collections created in this push are added once those exist.
  const deferred: { slug: string; field: FieldSpec }[] = []
  // Relations that list fields this push adds to their target are added
  // last, once those exist.
  const last: { slug: string; field: FieldSpec }[] = []
  const addField = async (slug: string, field: FieldSpec) => {
    const added = await unwrap(
      ctx.api.fields.create(
        ids.get(slug)!,
        fieldBody(field, ids, fieldIds),
        writes
      )
    )
    fieldIds.get(slug)?.set(added.key, added.id)
  }
  const listsUnknown = (field: FieldSpec) => {
    const known = fieldIds.get(String(field.options.collection))
    return RELATED_LISTS.some((setting) => {
      const listed = searchOf(field.options)[setting]
      return (
        Array.isArray(listed) && listed.some((key) => !relatedId(known, key))
      )
    })
  }
  for (const change of creates) {
    const now: FieldSpec[] = []
    for (const field of change.collection.fields) {
      const target = field.options.collection
      if (
        typeof target === "string" &&
        creating.has(target) &&
        !ids.has(target)
      )
        deferred.push({ slug: change.collection.slug, field })
      else if (listsUnknown(field))
        last.push({ slug: change.collection.slug, field })
      else now.push(field)
    }
    const created = await unwrap(
      (await ctx.project()).collections.create(
        {
          name: change.collection.name,
          slug: change.collection.slug,
          description: change.collection.description,
          public_search: change.collection.public_search,
          fields: now.map((f) => fieldBody(f, ids, fieldIds)),
        },
        writes
      )
    )
    ids.set(created.slug, created.id)
    fieldIds.set(
      created.slug,
      new Map(created.fields.map((f) => [f.key, f.id]))
    )
    applied++
  }
  for (const { slug, field } of deferred) {
    if (listsUnknown(field)) {
      last.push({ slug, field })
      continue
    }
    await addField(slug, field)
  }

  // Field changes that list fields of their target go after the rest,
  // which may add or rename those fields; reorders go after every field
  // exists.
  const listsRelated = (change: Change) =>
    RELATED_LISTS.some(
      (setting) =>
        (change.kind === "update_field" &&
          Array.isArray(searchOf(change.changes.options ?? {})[setting])) ||
        (change.kind === "add_field" &&
          Array.isArray(searchOf(change.field.options)[setting]))
    )
  const ordered = [
    ...todo.filter((c) => !listsRelated(c) && c.kind !== "reorder_fields"),
    ...todo.filter(listsRelated),
    ...todo.filter((c) => c.kind === "reorder_fields"),
  ]
  for (const change of ordered) {
    switch (change.kind) {
      case "update_collection":
        await unwrap(
          ctx.api.collections.update(
            change.id,
            // Only what changed: what is undefined isn't sent.
            {
              name: change.name,
              description: change.description,
              public_search: change.public_search,
            },
            writes
          )
        )
        break
      case "add_field":
        await addField(change.slug, change.field)
        break
      case "update_field": {
        const { key, name, required, options: fieldOptions } = change.changes
        const configuration = fieldOptions
          ? apiOptions(
              fieldOptions,
              ids,
              change.key,
              fieldIds,
              change.to.options.collection
            )
          : undefined
        await unwrap(
          ctx.api.fields.update(
            change.field_id,
            {
              key,
              name,
              required,
              ...(configuration ? { configuration } : {}),
            },
            writes
          )
        )
        // Later lookups use the new key.
        if (key) {
          const known = fieldIds.get(change.slug)
          known?.delete(change.key)
          known?.set(key, change.field_id)
        }
        break
      }
      case "reorder_fields":
        await reorderFields(
          ctx,
          change.slug,
          change.id,
          change.api_keys,
          fieldIds,
          writes
        )
        break
      default:
        continue
    }
    applied++
  }

  for (const { slug, field } of last) await addField(slug, field)

  // Fields added after their collection was created came last: put the new
  // collections' fields in the file's order. (Their IDs are known in the
  // order they were added.)
  for (const { collection } of creates) {
    const keys = collection.fields.map((f) => f.key)
    const added = [...(fieldIds.get(collection.slug)?.keys() ?? [])]
    if (added.join() === keys.join()) continue
    await reorderFields(
      ctx,
      collection.slug,
      ids.get(collection.slug)!,
      keys,
      fieldIds,
      writes
    )
  }

  // Migrations last and one at a time: each makes its collection read-only.
  for (const change of migrations) {
    if (change.kind !== "migrate_field") continue
    const started = await unwrap(
      ctx.api.migrations.create(
        ids.get(change.slug) ?? change.slug,
        {
          field_id: change.field_id,
          // Every field exists by now.
          ...migrationBody(
            change,
            ids,
            options.clearInvalid,
            fieldIds,
            new Map()
          ),
        },
        writes
      )
    )
    if (started.object !== "field_migration") continue
    const finished = await waitFor(ctx, started)
    if (finished.status !== "complete")
      throw new CliError(ExitCode.ApiError, {
        type: `migration_${finished.status}`,
        message: `${change.slug}.${change.key}: migration ${finished.status}${finished.failure ? `: ${finished.failure.message}` : ""}`,
      })
    applied++
  }
  return { applied, ids }
}

export function registerSchema(
  program: Command,
  context: () => CommandContext
) {
  const schema = program
    .command("schema")
    .description(
      "Keep the project's collections and fields in a file (schema as code)"
    )

  schema
    .command("pull")
    .description(
      `Write the project's schema to a file (default ${DEFAULT_FILE}; - for stdout)`
    )
    .option("--output <file>", "where to write it", DEFAULT_FILE)
    .action(async (options: { output: string }) => {
      const ctx = context()
      const collections = fromCollections(await remoteCollections(ctx))
      const yaml = toYaml(collections)
      if (options.output === "-") {
        ctx.runtime.stdout(yaml)
        return
      }
      await ctx.runtime.writeFile(options.output, yaml)
      printResult(
        ctx,
        { file: options.output, collections: collections.length },
        () =>
          `Wrote ${count(collections.length, "collection")} to ${options.output}`
      )
    })

  schema
    .command("types")
    .description(
      "Write a TypeScript interface for each collection's record data, from the schema file"
    )
    .argument("[file]", "schema file", DEFAULT_FILE)
    .option("--remote", "read the project's schema instead of a file", false)
    .option(
      "--output <file>",
      "where to write them (- for stdout)",
      DEFAULT_TYPES_FILE
    )
    .action(
      async (
        file: string,
        options: { remote: boolean; output: string },
        command: Command
      ) => {
        const ctx = context()
        if (options.remote && command.args.length > 0)
          throw usageError("Pass a schema file or --remote, not both")
        const collections = options.remote
          ? fromCollections(await remoteCollections(ctx))
          : fromYaml(await readSource(ctx.runtime, file), file)
        const types = toTypeScript(collections)
        if (options.output === "-") {
          ctx.runtime.stdout(types)
          return
        }
        await ctx.runtime.writeFile(options.output, types)
        printResult(
          ctx,
          { file: options.output, collections: collections.length },
          () =>
            `Wrote types for ${count(collections.length, "collection")} to ${options.output}`
        )
      }
    )

  schema
    .command("diff")
    .description("Show what push would change")
    .argument("[file]", "schema file", DEFAULT_FILE)
    .option("--exit-code", "exit 1 when there are changes", false)
    .option("--no-preview", "skip dry runs of field migrations")
    .action(
      async (
        file: string,
        options: { exitCode: boolean; preview: boolean }
      ) => {
        const ctx = context()
        const { changes, remote } = await plan(ctx, file)
        const room = await collectionRoom(ctx, applicable(changes))
        const { previews, waiting } = options.preview
          ? await previewMigrations(ctx, remote, changes, {
              clearInvalid: false,
            })
          : { previews: [], waiting: [] }
        const migrations = [
          ...previews.map(({ change, preview }) => ({
            collection: change.slug,
            field: change.key,
            conversion: preview.conversion,
            records: preview.records,
          })),
          ...waiting.map(({ change, target }) => ({
            collection: change.slug,
            field: change.key,
            new_target: target,
          })),
        ]
        const roomNote = room && describeRoom(room)
        printResult(
          ctx,
          { changes, migrations, ...(room ? { collections: room } : {}) },
          () =>
            [
              describePlan(changes),
              ...(roomNote
                ? [
                    `\n${roomNote}${tooMany(room) ? " Push would be refused before changing anything." : ""}`,
                  ]
                : []),
              ...previews.map(
                ({ change, preview }) =>
                  `\n${change.slug}.${change.key} migration preview (${preview.conversion}): ${count(preview.records.total, "record")}, ${counts(preview.records) || "nothing to change"}${preview.records.invalid > 0 ? "\n  Values that cannot be converted block the push unless you pass --clear-invalid; see `nohead fields migrate --dry-run`." : ""}`
              ),
              ...waiting.map((item) => `\n${waitingNote(item)}`),
            ].join("")
        )
        if (options.exitCode && applicable(changes).length > 0)
          throw new CliError(ExitCode.ApiError, {
            type: "schema_differs",
            message: "The project's schema differs from the file",
          })
      }
    )

  schema
    .command("push")
    .description(
      "Change the project's schema to match the file (never deletes anything)"
    )
    .argument("[file]", "schema file", DEFAULT_FILE)
    .option(
      "--yes",
      "apply the changes (without it, push only shows them)",
      false
    )
    .option(
      "--allow-migrations",
      "allow type and multiple changes, which rewrite record values",
      false
    )
    .option(
      "--clear-invalid",
      "in migrations, clear values that cannot be converted",
      false
    )
    .action(
      async (
        file: string,
        options: {
          yes: boolean
          allowMigrations: boolean
          clearInvalid: boolean
        }
      ) => {
        const ctx = context()
        const { remote, changes } = await plan(ctx, file)
        const todo = applicable(changes)
        if (todo.length === 0) {
          printResult(ctx, { changes, applied: 0 }, () => describePlan(changes))
          return
        }
        printNotice(ctx, describePlan(changes))

        const migrations = todo.filter((c) => c.kind === "migrate_field")
        if (migrations.length > 0 && !options.allowMigrations) {
          throw usageError(
            "The file changes field types or multiple, which rewrites record values; review them with `nohead fields migrate --dry-run`, then push with --allow-migrations"
          )
        }
        // With --json the plan above was left out: schema diff has it.
        if (!options.yes)
          throw usageError(
            `Nothing was changed; run again with --yes to apply ${ctx.options.json ? `the changes \`${diffCommand(file)}\` lists` : "this plan"}`
          )

        const { applied } = await applyPlan(ctx, remote, todo, options)

        printResult(
          ctx,
          { changes, applied },
          () => `Applied ${count(applied, "change")}.`
        )
      }
    )
}
