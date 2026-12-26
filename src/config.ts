import fs from "node:fs";
import { beforeJev116 } from "./model.js";
import path from "node:path";
import { DEFAULT_CONFIG, type JevmemConfig } from "./types.js";

export const CONFIG_FILE = "jevmem.config.json";

function deepMerge<T>(base: T, patch: unknown): T {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return base;
  const out: any = { ...(base as any) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    const cur = out[k];
    out[k] = cur && typeof cur === "object" && !Array.isArray(cur) && v && typeof v === "object" && !Array.isArray(v)
      ? deepMerge(cur, v)
      : v;
  }
  return out;
}

/** `"writer": "openai"` is shorthand for `"writer": { "provider": "openai" }`. */
function normalize(raw: any): any {
  if (raw && typeof raw === "object" && typeof raw.writer === "string") return { ...raw, writer: { provider: raw.writer } };
  return raw;
}

/** Load `jevmem.config.json` from `root`, merged over defaults. Missing or invalid files yield defaults. */
export function loadConfig(root: string): JevmemConfig {
  const file = path.join(root, CONFIG_FILE);
  try {
    return parseConfig(fs.readFileSync(file, "utf8"));
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

/** The text of a `jevmem.config.json` merged over defaults. Throws when it is not a JSON object. */
export function parseConfig(text: string): JevmemConfig {
  const raw = JSON.parse(text);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("jevmem.config.json is not a JSON object");
  const base = structuredClone(DEFAULT_CONFIG);
  // A file that names an older Jev and leaves a threshold out gets the one tuned on that Jev, not on 1.16.
  if (beforeJev116(raw.jev?.model)) {
    Object.assign(base.thresholds, { alwaysMin: 0.5, recallChoiceMin: 0.03 });
    base.guard.blockMin = 0.9;
  }
  return deepMerge(base, normalize(raw));
}

/**
 * The writer provider exactly as jevmem.config.json states it (`undefined` when the file or the field is missing).
 * Projects set up before 0.5.4 have `"auto"`, which used whichever OpenAI or Anthropic key it found.
 */
export function configuredWriter(root: string): string | undefined {
  try {
    const raw = normalize(JSON.parse(fs.readFileSync(path.join(root, CONFIG_FILE), "utf8")));
    const p = raw?.writer?.provider;
    return typeof p === "string" ? p : undefined;
  } catch {
    return undefined;
  }
}

export function writeDefaultConfig(root: string): boolean {
  const file = path.join(root, CONFIG_FILE);
  if (fs.existsSync(file)) return false;
  // A new project checks its instruction files' rules too (0.7.9); the default stays off for files written earlier.
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.guard.files = true;
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
  return true;
}

/**
 * Has this project opted in? jevmem acts only in a project that contains `jevmem.config.json` (written by
 * `jevmem enable` or `jevmem init`). One file-exists check, nothing read or written.
 */
export function isEnabled(root: string): boolean {
  return fs.existsSync(path.join(root, CONFIG_FILE));
}

/**
 * Is this Claude Code hook entry one of jevmem's? Matches the `jevmem hook` command, the built CLI's path, and either
 * launcher (`jevmem-hook.sh`), with or without the plugin's `--plugin`.
 */
export function isJevmemHookCommand(h: any, command?: string): boolean {
  return typeof h?.command === "string" && ((command !== undefined && h.command === command) || /jevmem[^ ]*\s+hook\b/.test(h.command) || /jevmem\S*[\\/]dist[\\/]cli\.js"? hook\b/.test(h.command) || /jevmem-hook\.sh"?\s/.test(h.command));
}

export const NOT_ENABLED_MESSAGE = "jevmem isn't enabled in this project: run `jevmem enable`";
