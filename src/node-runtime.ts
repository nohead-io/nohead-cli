import { spawn } from "node:child_process"
import { accessSync, constants } from "node:fs"
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { createInterface } from "node:readline/promises"
import { delimiter, dirname, join } from "node:path"
import { text } from "node:stream/consumers"
import { setTimeout } from "node:timers/promises"

import type { Runtime } from "./context.ts"

/** The runtime of the `nohead` process (its input replaceable in tests). */
export function nodeRuntime(
  stdin: NodeJS.ReadableStream = process.stdin
): Runtime {
  return {
    stdout: (output) => process.stdout.write(output),
    stderr: (output) => process.stderr.write(output),
    env: process.env,
    cwd: () => process.cwd(),
    fetch: globalThis.fetch,
    readFile: (path) => readFile(path, "utf8"),
    readBinaryFile: (path) => readFile(path),
    writeFile: async (path, content, options) => {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, content, { flag: options?.exclusive ? "wx" : "w" })
    },
    readStdin: () => text(process.stdin),
    stdinIsTTY: Boolean(process.stdin.isTTY),
    colors: {
      stdout: showsColors(process.stdout),
      stderr: showsColors(process.stderr),
    },
    // Written to a temporary file and renamed, so an interrupted write never
    // leaves a truncated config (the file holds every saved API key).
    writePrivateFile: async (path, content) => {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      const temporary = `${path}.${process.pid}.tmp`
      await writeFile(temporary, content, { encoding: "utf8", mode: 0o600 })
      await chmod(temporary, 0o600)
      await rename(temporary, path)
    },
    sleep: (ms) => setTimeout(ms),
    now: () => new Date(),
    openUrl: (url) => {
      const command = browserCommand(url, process.platform, process.env)
      if (!command) return false
      try {
        // Detached and unwaited: the browser outlives the CLI.
        const child = spawn(command.file, command.args, {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        })
        child.on("error", () => {})
        child.unref()
        return true
      } catch {
        return false // the URL is printed for the person anyway
      }
    },
    listenForCallback: async (state, finishUrl) => {
      const arrived = Promise.withResolvers<URLSearchParams>()
      const server = createServer((request, response) => {
        const url = new URL(request.url ?? "/", "http://127.0.0.1")
        if (url.pathname !== "/callback") {
          response.writeHead(404).end()
          return
        }
        // Another sign-in's page (an old tab, or another site's): this one
        // keeps waiting for its own.
        if (url.searchParams.get("state") !== state) {
          response
            .writeHead(400, { "Content-Type": "text/plain; charset=utf-8" })
            .end(
              "This page belongs to another sign-in: go back to the terminal."
            )
          return
        }
        // On to the web app's page saying to finish here: never the code.
        const finish = new URL(finishUrl)
        const error = url.searchParams.get("error")
        if (error) finish.searchParams.set("error", error)
        // Once the answer is sent: the CLI may exit right after.
        response.on("finish", () => arrived.resolve(url.searchParams))
        response.writeHead(303, { Location: finish.toString() }).end()
      })
      try {
        await new Promise<void>((done, fail) => {
          server.once("error", fail)
          server.listen(0, "127.0.0.1", done)
        })
      } catch {
        return undefined
      }
      const { port } = server.address() as AddressInfo
      return {
        redirectUri: `http://127.0.0.1:${port}/callback`,
        next: (timeoutMs) =>
          Promise.race([
            arrived.promise,
            // Unreferenced: it mustn't keep the CLI running once done. The
            // caller says what timed out.
            setTimeout(timeoutMs, undefined, { ref: false }).then(() => {
              throw new Error("Timed out")
            }),
          ]),
        // Stops listening; the page it answered with still reaches the
        // browser (idle connections only are closed).
        close: () => {
          server.close()
          server.closeIdleConnections()
        },
      }
    },
    // Empty when the input ends (Ctrl-D, or a closed pipe) before a line.
    // By its line event: question() never answers with a last line that
    // has no newline.
    readLine: async (prompt) => {
      const lines = createInterface({ input: stdin, output: process.stderr })
      try {
        return await new Promise<string>((resolve) => {
          lines.once("line", resolve)
          lines.once("close", () => resolve(""))
          lines.setPrompt(prompt)
          lines.prompt()
        })
      } finally {
        lines.close()
      }
    },
  }
}

/**
 * Whether a stream shows colors: a terminal whose depth Node reads from
 * TERM, NO_COLOR and FORCE_COLOR.
 */
function showsColors(stream: NodeJS.WriteStream): boolean {
  return Boolean(stream.isTTY && stream.hasColors())
}

/** Whether `file` is an executable on the PATH. */
function onPath(file: string, env: Runtime["env"]): boolean {
  return (env.PATH ?? "").split(delimiter).some((dir) => {
    try {
      accessSync(join(dir, file), constants.X_OK)
      return true
    } catch {
      return false
    }
  })
}

/**
 * How to open `url` in the default browser on this platform: none in an SSH
 * session, or (Linux and the like) without a display or without xdg-open,
 * where it would fail or start a text browser with no terminal. None means
 * the person opens the printed URL themselves, so it is never claimed open
 * when it can't be.
 */
export function browserCommand(
  url: string,
  platform: NodeJS.Platform,
  env: Runtime["env"],
  installed: (file: string) => boolean = (file) => onPath(file, env)
): { file: string; args: string[] } | undefined {
  // BROWSER=none, the usual way to say "never open one" (scripts, tests).
  if (env.BROWSER === "none" || env.SSH_CONNECTION || env.SSH_TTY)
    return undefined
  if (platform === "darwin") return { file: "open", args: [url] }
  // The URL handler directly, with no shell to read & or % in it.
  if (platform === "win32")
    return { file: "rundll32", args: ["url.dll,FileProtocolHandler", url] }
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return undefined
  if (!installed("xdg-open")) return undefined
  return { file: "xdg-open", args: [url] }
}
