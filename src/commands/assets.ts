import { basename } from "node:path"

import { InvalidArgumentError, Option, type Command } from "commander"

import type { Asset, AssetKind } from "@nohead/sdk"
import { imageUrl } from "@nohead/sdk/images"
import { requestKey, type CommandContext } from "../context.ts"
import { CliError, ExitCode, storageUnreachable, unwrap } from "../errors.ts"
import { integer, list, usageError } from "../input.ts"
import { details, printNotice, printResult, table } from "../output.ts"
import { pageQuery, printList, withPaging, type PageOptions } from "../pages.ts"

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  return kb < 1024 ? `${kb.toFixed(1)} KB` : `${(kb / 1024).toFixed(1)} MB`
}

/** A video's length as players show it: "0:05", "1:22", "1:02:03". */
function clock(ms: number): string {
  const seconds = Math.round(ms / 1000)
  const [h, m, s] = [
    Math.floor(seconds / 3600),
    Math.floor(seconds / 60) % 60,
    String(seconds % 60).padStart(2, "0"),
  ]
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`
}

/**
 * The longest a download may take: the file at 64 KB/s (a slow connection),
 * and at least a minute. 100 MB gets about 27 minutes. The SDK gives an
 * upload's transfer the same.
 */
const transferTimeout = (bytes: number) => Math.max(60_000, bytes / 64)

/**
 * Uploads a file the platform way: start the upload, PUT the bytes
 * straight to storage, then complete it. With a key, a re-run picks up where
 * it stopped (the SDK returns an asset the first run finished); with null,
 * the SDK makes one up.
 */
export async function uploadAsset(
  ctx: CommandContext,
  file: {
    bytes: Uint8Array
    filename: string
    /** Without one, the API types the file by its filename, as for every client. */
    contentType?: string
    alt?: string | null
  },
  idempotencyKey: string | null
): Promise<Asset> {
  const api = await ctx.project()
  return unwrap(
    api.assets.upload(
      new Uint8Array(file.bytes),
      {
        filename: file.filename,
        ...(file.contentType && { content_type: file.contentType }),
        ...(file.alt && { alt: file.alt }),
      },
      ctx.writeOptions(idempotencyKey)
    )
  )
}

/**
 * An asset's file, from its `file_url`, of `size` bytes (its byte_size).
 * Storage that cannot be reached or stalls is a network error, as for
 * uploads; one that refuses names the file when there is a `filename`.
 */
export async function downloadFile(
  ctx: CommandContext,
  url: string,
  size: number,
  filename?: string
): Promise<Uint8Array> {
  const timeout = transferTimeout(size)
  try {
    const response = await ctx.runtime.fetch(
      new Request(url, { signal: AbortSignal.timeout(timeout) })
    )
    if (!response.ok)
      throw new CliError(ExitCode.ApiError, {
        type: "download_failed",
        message: filename
          ? `${filename}: storage returned ${response.status}`
          : `Storage returned ${response.status}`,
      })
    return await response.bytes()
  } catch (error) {
    if (error instanceof CliError) throw error
    throw storageUnreachable(
      error instanceof DOMException && error.name === "TimeoutError"
        ? new Error(`The download timed out after ${timeout} ms`)
        : error
    )
  }
}

/**
 * Whether an asset's width and height may not be its own: a video's are its
 * poster's, scaled down to fit in 2000×2000 from a larger one.
 */
const scaledDown = (asset: Asset) =>
  asset.content_type.startsWith("video/") &&
  Math.max(asset.width ?? 0, asset.height ?? 0) >= 2000

function describe(asset: Asset): string {
  return details([
    ["id", asset.id],
    ["filename", asset.filename],
    ...(asset.alt ? ([["alt", asset.alt]] as [string, string][]) : []),
    ["type", asset.content_type],
    ["size", size(asset.byte_size)],
    ...(asset.width && asset.height && !scaledDown(asset)
      ? ([["pixels", `${asset.width}×${asset.height}`]] as [string, string][])
      : []),
    ...(asset.duration_ms
      ? ([["length", clock(asset.duration_ms)]] as [string, string][])
      : []),
    ["status", asset.deleted_at ? "deleted" : asset.status],
  ])
}

export function registerAssets(
  program: Command,
  context: () => CommandContext
) {
  const assets = program
    .command("assets")
    .description("Manage the project's files (media)")

  withPaging(
    assets
      .command("list")
      .description("List assets, newest first")
      .option("--deleted", "list deleted assets instead", false)
      .option(
        "--search <words>",
        "only assets whose filename or alt text has every word"
      )
      .option(
        "--kind <kinds>",
        `only assets of a kind, or several: ${ASSET_KINDS.join(", ")} (comma-separated)`,
        kinds
      ),
    "asset"
  ).action(
    async (
      options: PageOptions & {
        deleted: boolean
        search?: string
        kind?: AssetKind[]
      }
    ) => {
      const ctx = context()
      const query = {
        ...pageQuery(options),
        deleted: options.deleted,
        // An empty search (an unset shell variable) means no search.
        q: options.search || undefined,
        kind: options.kind,
      }
      const api = await ctx.project()
      await printList(
        ctx,
        options.all,
        () => api.assets.list(query),
        (items) =>
          table(
            ["ID", "FILENAME", "TYPE", "SIZE"],
            items.map((a) => [
              a.id,
              a.filename,
              a.content_type,
              size(a.byte_size),
            ])
          )
      )
    }
  )

  assets
    .command("upload")
    .description("Upload files; prints their asset IDs for use in records")
    .argument("<files...>", "files to upload")
    .option(
      "--content-type <type>",
      "override the type guessed from the extension"
    )
    .option(
      "--alt <text>",
      "alt text: what the image or video shows (one file at a time)"
    )
    .action(
      async (
        files: string[],
        options: { contentType?: string; alt?: string }
      ) => {
        const ctx = context()
        if (options.alt !== undefined && files.length > 1)
          throw usageError(
            "--alt describes one file: upload the files one at a time to give each its own"
          )
        await ctx.project()
        const uploaded: Asset[] = []
        for (const [index, path] of files.entries()) {
          let bytes: Uint8Array
          try {
            bytes = await ctx.runtime.readBinaryFile(path)
          } catch {
            throw usageError(`Cannot read ${path}`)
          }
          const asset = await uploadAsset(
            ctx,
            {
              bytes,
              filename: basename(path),
              contentType: options.contentType,
              alt: options.alt,
            },
            requestKey(ctx, index)
          )
          printNotice(ctx, `Uploaded ${asset.filename}`)
          uploaded.push(asset)
        }
        printResult(ctx, { data: uploaded }, () =>
          uploaded.map((a) => a.id).join("\n")
        )
      }
    )

  assets
    .command("get")
    .description("Show an asset")
    .argument("<id>", "asset ID (ast_...)")
    .action(async (id: string) => {
      const ctx = context()
      const asset = await unwrap(ctx.api.assets.get(id))
      printResult(ctx, asset, () => describe(asset))
    })

  assets
    .command("update")
    .description("Rename an asset or set its alt text")
    .argument("<id>", "asset ID (ast_...)")
    .option("--filename <name>", "new filename (downloads use it)")
    .option(
      "--alt <text>",
      'alt text: what the image or video shows ("" clears it)'
    )
    .action(
      async (id: string, options: { filename?: string; alt?: string }) => {
        const ctx = context()
        if (options.filename === undefined && options.alt === undefined)
          throw usageError("Nothing to update: pass --filename or --alt")
        const asset = await unwrap(
          ctx.api.assets.update(
            id,
            {
              ...(options.filename !== undefined
                ? { filename: options.filename }
                : {}),
              ...(options.alt !== undefined
                ? { alt: options.alt || null }
                : {}),
            },
            ctx.writeOptions()
          )
        )
        printResult(ctx, asset, () => `Updated ${asset.filename}`)
      }
    )

  assets
    .command("url")
    .description("Print an image's URL, resized, cropped or converted")
    .argument("<id>", "asset ID (ast_...)")
    .option("--width <px>", "width in pixels", integer({ max: 4096 }))
    .option("--height <px>", "height in pixels", integer({ max: 4096 }))
    .addOption(
      new Option("--fit <fit>", "how the image fills width and height")
        .choices(FITS)
        .default("contain")
    )
    .addOption(
      new Option("--format <format>", "the image format")
        .choices(["original", ...FORMATS])
        .default("original")
    )
    .option("--quality <n>", "1-100", integer({ max: 100 }))
    .action(
      async (
        id: string,
        options: {
          width?: number
          height?: number
          fit: Fit
          format: Format | "original"
          quality?: number
        }
      ) => {
        const ctx = context()
        const url = renditionUrl(await unwrap(ctx.api.assets.get(id)), options)
        printResult(ctx, { url }, () => url)
      }
    )

  assets
    .command("download")
    .description("Download the original file")
    .argument("<id>", "asset ID (ast_...)")
    .option("--output <file>", "where to save it (default: its filename)")
    .option("--force", "replace the file if it exists")
    .action(
      async (id: string, options: { output?: string; force?: boolean }) => {
        const ctx = context()
        const asset = await unwrap(ctx.api.assets.get(id))
        // The file as uploaded, under the asset's file_url; none until the
        // upload is completed.
        if (!asset.file_url)
          throw new CliError(ExitCode.ApiError, {
            type: "not_uploaded",
            message: `Asset ${asset.id} has no file yet: its upload was never completed`,
          })
        const bytes = await downloadFile(ctx, asset.file_url, asset.byte_size)
        // The filename is anyone's choice, so nothing is replaced without
        // --force, and a dotfile (".pnpmfile.cjs", ".envrc", which tools run
        // from the current directory) is saved under the asset's ID.
        const name = basename(asset.filename)
        const output =
          options.output ??
          (name && !name.startsWith(".") ? name : `${asset.id}${name}`)
        try {
          await ctx.runtime.writeFile(output, bytes, {
            exclusive: !options.force,
          })
        } catch (error) {
          if ((error as { code?: string }).code !== "EEXIST") throw error
          throw usageError(
            `${output} already exists; pass --force to replace it`
          )
        }
        printResult(
          ctx,
          { asset_id: id, file: output },
          () => `Saved ${asset.filename} to ${output}`
        )
      }
    )

  assets
    .command("delete")
    .description("Delete an asset (kept for 30 days; restore brings it back)")
    .argument("<id>", "asset ID (ast_...)")
    .action(async (id: string) => {
      const ctx = context()
      const asset = await unwrap(ctx.api.assets.delete(id, ctx.writeOptions()))
      printResult(
        ctx,
        asset,
        () =>
          `Deleted ${asset.filename}. Restore it with: nohead assets restore ${asset.id}`
      )
    })

  assets
    .command("restore")
    .description("Restore a deleted asset")
    .argument("<id>", "asset ID (ast_...)")
    .action(async (id: string) => {
      const ctx = context()
      const asset = await unwrap(ctx.api.assets.restore(id, ctx.writeOptions()))
      printResult(ctx, asset, () => `Restored ${asset.filename}`)
    })
}

const FITS = ["contain", "cover", "fill"] as const
type Fit = (typeof FITS)[number]
const FORMATS = ["webp", "avif", "jpeg", "png"] as const
type Format = (typeof FORMATS)[number]
const ASSET_KINDS: AssetKind[] = [
  "image",
  "video",
  "audio",
  "document",
  "other",
]

/**
 * `--kind image,video` as the kinds, checked, so a typo is a usage error.
 * Empty pieces (`image,`) are skipped.
 */
function kinds(value: string): AssetKind[] {
  const names = list(value)
  const unknown = names.find((name) => !ASSET_KINDS.some((k) => k === name))
  if (names.length === 0 || unknown !== undefined)
    throw new InvalidArgumentError(
      `${unknown === undefined ? "It needs a kind" : `"${unknown}" isn't a kind`}: use ${ASSET_KINDS.join(", ")}.`
    )
  return names as AssetKind[]
}

/**
 * An image's URL with imgproxy's options for these (`imageUrl` from
 * `@nohead/sdk/images`): image URLs are open, so renditions need no request.
 */
function renditionUrl(
  asset: Asset,
  options: {
    width?: number
    height?: number
    fit: Fit
    format: Format | "original"
    quality?: number
  }
): string {
  if (!asset.image_url)
    throw usageError(
      `${asset.id} has no image URL: it isn't a ready JPEG, PNG, GIF, WebP or AVIF image`
    )
  return imageUrl(asset, {
    width: options.width,
    height: options.height,
    quality: options.quality,
    fit: options.fit,
    format: options.format === "original" ? undefined : options.format,
  })
}
