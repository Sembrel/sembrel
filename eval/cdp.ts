/**
 * A minimal Chrome DevTools Protocol client for the evaluation scripts, with no dependencies. It launches a throwaway
 * Chrome profile, optionally headed, and signs in to a local installation from the key file beside the selected database without ever
 * printing the key.
 */
import { databasePath } from "../core/store.ts";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

type Message = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message: string } };

export class Cdp {
  private next = 0;
  private waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private listeners = new Map<string, ((params: Record<string, unknown>) => void)[]>();
  private socket: WebSocket;
  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", event => {
      const message = JSON.parse(String(event.data)) as Message;
      if (message.id !== undefined) {
        const waiter = this.waiting.get(message.id);
        this.waiting.delete(message.id);
        if (message.error) waiter?.reject(new Error(message.error.message)); else waiter?.resolve(message.result);
      } else if (message.method) for (const listener of this.listeners.get(message.method) ?? []) listener(message.params ?? {});
    });
  }
  static async open(address: string) {
    const socket = new WebSocket(address);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error(`Could not connect to ${address}`)), { once: true });
    });
    return new Cdp(socket);
  }
  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}) {
    const id = ++this.next;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise<T>((resolve, reject) => this.waiting.set(id, { resolve: value => resolve(value as T), reject }));
  }
  on(method: string, listener: (params: Record<string, unknown>) => void) {
    this.listeners.set(method, [...this.listeners.get(method) ?? [], listener]);
  }
  close() { this.socket.close(); }
}

export function findChrome() {
  const found = [process.env.CHROME, "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe", `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome", "/usr/bin/chromium"].find(path => path && existsSync(path));
  if (!found) throw new Error("Chrome was not found. Set CHROME to its executable.");
  return found;
}

export interface Session {
  client: Cdp;
  evaluate: <T = unknown>(expression: string) => Promise<T>;
  /** Signs in with the installation key beside the selected database; the key is never printed. */
  signIn: (origin: string) => Promise<void>;
  close: () => void;
}

export async function waitForDebugPort(profile: string) {
  const file = join(profile, "DevToolsActivePort");
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const port = readFileSync(file, "utf8").split("\n")[0].trim();
      if (/^\d+$/.test(port)) return port;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "EBUSY") throw error;
    }
    await delay(100);
  }
  throw new Error("Chrome did not open a debugging port.");
}

/** `profile` reuses a browser profile directory (and its GPU shader cache) across runs instead of a throwaway one. */
export async function launch(options: { headed?: boolean; width: number; height: number; mobile?: boolean; profile?: string }): Promise<Session> {
  const profile = options.profile ?? mkdtempSync(join(tmpdir(), "sembrel-eval-"));
  // A reused profile still holds the previous browser's port file.
  if (options.profile) rmSync(join(profile, "DevToolsActivePort"), { force: true });
  const browser: ChildProcess = spawn(findChrome(), [...options.headed ? [] : ["--headless=new"], "--remote-debugging-port=0",
    `--user-data-dir=${profile}`, `--window-size=${options.width},${options.height}`, "--no-first-run", "--no-default-browser-check",
    "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
  let client: Cdp | undefined;
  const close = () => { client?.close(); browser.kill(); if (!options.profile) try { rmSync(profile, { recursive: true, force: true, maxRetries: 3 }); } catch { /* still in use */ } };
  try {
    const port = await waitForDebugPort(profile);
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
    const page = targets.find(target => target.type === "page");
    if (!page) throw new Error("No page target.");
    client = await Cdp.open(page.webSocketDebuggerUrl);
    const cdp = client;
    await Promise.all(["Page.enable", "Runtime.enable", "Network.enable"].map(method => cdp.send(method)));
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: options.width, height: options.height, deviceScaleFactor: 1, mobile: Boolean(options.mobile) });
    if (options.mobile) await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const evaluate = async <T,>(expression: string) => {
      const reply = await cdp.send<{ result: { value?: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>(
        "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
      return reply.result.value as T;
    };
    const signIn = async (origin: string) => {
      const key = readFileSync(`${databasePath()}.key`, "utf8").trim();
      await cdp.send("Page.navigate", { url: origin });
      await delay(300);
      const login = await evaluate<{ ok?: boolean; error?: string }>(`fetch('/api/workspace', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify({ action: "login", key }))} })
        .then(async response => ({ ok: response.ok, error: response.ok ? undefined : await response.text() }))`);
      if (!login?.ok) throw new Error(`Local sign-in failed: ${login?.error ?? "no response"}`);
    };
    return { client: cdp, evaluate, signIn, close };
  } catch (error) { close(); throw error; }
}
