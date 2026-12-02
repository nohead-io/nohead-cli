import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { browserCommand, nodeRuntime } from "./node-runtime.ts"

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "nohead-cli-"))
})
afterEach(() => rm(directory, { recursive: true, force: true }))

const mode = async (path: string) => (await stat(path)).mode & 0o777

describe("writePrivateFile", () => {
  it("creates the file and its directory for the current user only", async () => {
    const path = join(directory, "nohead", "config.json")

    await nodeRuntime().writePrivateFile(path, '{"keys":{}}\n')

    expect(await nodeRuntime().readFile(path)).toBe('{"keys":{}}\n')
    expect(await mode(path)).toBe(0o600)
    expect(await mode(join(directory, "nohead"))).toBe(0o700)
  })

  it("replaces a file others could read, leaving no temporary file", async () => {
    const path = join(directory, "config.json")
    await writeFile(path, "old", { mode: 0o644 })

    await nodeRuntime().writePrivateFile(path, "new")

    expect(await nodeRuntime().readFile(path)).toBe("new")
    expect(await mode(path)).toBe(0o600)
    expect(await readdir(directory)).toEqual(["config.json"])
  })
})

describe("writeFile", () => {
  it("creates directories, and refuses to replace a file when exclusive", async () => {
    const path = join(directory, "out", "posts.jsonl")
    const runtime = nodeRuntime()

    await runtime.writeFile(path, "one")
    await expect(
      runtime.writeFile(path, "two", { exclusive: true })
    ).rejects.toMatchObject({ code: "EEXIST", path })
    expect(await runtime.readFile(path)).toBe("one")
  })
})

describe("browserCommand", () => {
  const url = "https://app.nohead.io/cli/login?code=WXYZ-4821&x=(1)"

  it("opens the default browser on each platform", () => {
    expect(browserCommand(url, "darwin", {})).toEqual({
      file: "open",
      args: [url],
    })
    expect(browserCommand(url, "linux", { DISPLAY: ":0" }, () => true)).toEqual(
      {
        file: "xdg-open",
        args: [url],
      }
    )
    // No shell: nothing reads the & or % in a sign-in URL.
    expect(browserCommand(url, "win32", {})).toEqual({
      file: "rundll32",
      args: ["url.dll,FileProtocolHandler", url],
    })
  })

  it("opens none over SSH, or without a display", () => {
    expect(browserCommand(url, "darwin", { SSH_CONNECTION: "1 2 3 4" })).toBe(
      undefined
    )
    expect(browserCommand(url, "linux", { SSH_TTY: "/dev/pts/0" })).toBe(
      undefined
    )
    expect(browserCommand(url, "linux", {})).toBe(undefined)
    expect(browserCommand(url, "darwin", { BROWSER: "none" })).toBe(undefined)
    expect(
      browserCommand(url, "linux", { WAYLAND_DISPLAY: "wayland-0" }, () => true)
        ?.file
    ).toBe("xdg-open")
  })

  // The URL is printed either way: never claim a browser opened when none can.
  it("opens none without xdg-open", () => {
    expect(browserCommand(url, "linux", { DISPLAY: ":0" }, () => false)).toBe(
      undefined
    )
  })
})

describe("listenForCallback", () => {
  const FINISH = "https://api.test/oauth/cli/finish"
  const visit = (url: string) => fetch(url, { redirect: "manual" })

  it("answers another sign-in's page with an error, and keeps waiting for its own", async () => {
    const callback = (await nodeRuntime().listenForCallback("mine", FINISH))!
    try {
      const other = await visit(`${callback.redirectUri}?code=c&state=theirs`)
      const own = await visit(`${callback.redirectUri}?code=c&state=mine`)

      expect(other.status).toBe(400)
      expect(await other.text()).toContain("another sign-in")
      // On to the finish page, without the code.
      expect(own.status).toBe(303)
      expect(own.headers.get("location")).toBe(FINISH)
      expect((await callback.next(1_000)).get("code")).toBe("c")
    } finally {
      callback.close()
    }
  })

  it("sends the browser on with OAuth's error", async () => {
    const callback = (await nodeRuntime().listenForCallback("mine", FINISH))!
    try {
      const own = await visit(
        `${callback.redirectUri}?error=access_denied&state=mine`
      )

      expect(own.headers.get("location")).toBe(`${FINISH}?error=access_denied`)
      expect((await callback.next(1_000)).get("error")).toBe("access_denied")
    } finally {
      callback.close()
    }
  })
})

describe("readLine", () => {
  it.each([
    ["gives nothing when the input ends before a line", "", ""],
    ["takes a last line that ends without a newline", "ABCD-1234", "ABCD-1234"],
  ])("%s", async (_, typed, line) => {
    const input = new PassThrough()
    input.end(typed)

    expect(await nodeRuntime(input).readLine("Code: ")).toBe(line)
  })
})
