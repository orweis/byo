import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import type { Resource, ServerContext } from "@modelcontextprotocol/server";
import { skillEntry, SkillsExtension, type Skill, type SkillFiles, type SkillReadResult, type SkillSource } from "@modelcontextprotocol/server/ext/skills";

/**
 * A product's agent skills, served over MCP by the Skills extension (SEP-2640, `io.modelcontextprotocol/skills`).
 *
 * The source is a folder of `<name>/SKILL.md` files, plus any files bundled beside them. They are read
 * once per process, on the first MCP request, and served from memory. An app keeps them in `skills/`
 * and traces that folder into its MCP routes' bundle (`outputFileTracingIncludes` in `next.config.ts`).
 *
 * Each skill is `skill://<name>/SKILL.md`, its files `skill://<name>/<path>`; `skills/list` and
 * `skills/get` carry each skill's frontmatter and a manifest of its files with their SHA-256 digests
 * and sizes, which clients verify every read against.
 */
export const SKILL_URI_SCHEME = "skill://";

/** The `SKILL.md` URI of a skill, as `skills/list` names it and the server instructions point to it. */
export const skillUri = (name: string) => `${SKILL_URI_SCHEME}${name}/SKILL.md`;

/** Called once per `SKILL.md` read: a client loading the skill. */
export type SkillFetchListener = (skill: string, ctx: ServerContext) => void;

export interface LoadedSkill {
  name: string;
  description: string;
  entry: Skill;
  /** Each file's content by its URI. */
  files: Map<string, SkillReadResult>;
}

const MIME_TYPES: Record<string, string> = { ".md": "text/markdown", ".txt": "text/plain", ".json": "application/json", ".py": "text/x-python", ".js": "text/javascript", ".ts": "text/x-typescript", ".yaml": "application/yaml", ".yml": "application/yaml" };

const decoder = new TextDecoder("utf-8", { fatal: true });

function contentOf(file: string, bytes: Uint8Array): SkillReadResult {
  const mimeType = MIME_TYPES[path.extname(file).toLowerCase()];
  try {
    return { text: decoder.decode(bytes), mimeType: mimeType ?? "text/plain" };
  } catch {
    return { bytes, mimeType: mimeType ?? "application/octet-stream" };
  }
}

/** A folder of skills on disk, through the SDK's storage interface. */
export const diskSkillFiles = (root: string): SkillFiles => ({
  list: async (dir) =>
    (await readdir(path.join(/* turbopackIgnore: true */ root, dir), { withFileTypes: true })).map((item) => ({
      name: item.name,
      kind: item.isDirectory() ? "directory" : item.isFile() ? "file" : "unsupported",
    })),
  read: async (file) => new Uint8Array(await readFile(path.join(/* turbopackIgnore: true */ root, file))),
});

/** Every file under a skill's folder, by its `/`-separated path; hidden files are left out. */
async function readSkillFolder(files: SkillFiles, name: string, dir = ""): Promise<Record<string, Uint8Array>> {
  const found: Record<string, Uint8Array> = {};
  for (const item of await files.list(dir ? `${name}/${dir}` : name)) {
    if (item.name.startsWith(".")) continue;
    const relative = dir ? `${dir}/${item.name}` : item.name;
    if (item.kind === "directory") Object.assign(found, await readSkillFolder(files, name, relative));
    else if (item.kind === "file") found[relative] = await files.read(`${name}/${relative}`);
  }
  return found;
}

const sha256 = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/**
 * Reads every skill (each top-level folder holding a `SKILL.md`), in name order: from a folder on
 * disk, or from any other storage. Throws if any skill breaks the rules.
 */
export async function loadSkills(source: string | SkillFiles): Promise<LoadedSkill[]> {
  const files = typeof source === "string" ? diskSkillFiles(source) : source;
  const names = (await files.list(""))
    .filter((item) => item.kind === "directory" && !item.name.startsWith("."))
    .map((item) => item.name)
    .sort();
  const skills: LoadedSkill[] = [];
  for (const name of names) {
    const raw = await readSkillFolder(files, name);
    if (!raw["SKILL.md"]) continue;
    // skillEntry checks the rules (frontmatter name matches the folder, a description) and computes the manifest.
    const entry = await skillEntry(name, raw);
    if (entry.resources === "dynamic") throw new Error(`Skill ${name} has no manifest`);
    // Clients read a file by its manifest URI, which percent-encodes the path (a space, a non-ASCII name).
    const prefix = `${SKILL_URI_SCHEME}${name}/`;
    const contents = new Map<string, SkillReadResult>();
    for (const resource of entry.resources) {
      const file = resource.uri.slice(prefix.length).split("/").map(decodeURIComponent).join("/");
      const bytes = raw[file];
      if (!resource.uri.startsWith(prefix) || !bytes || sha256(bytes) !== resource.digest) throw new Error(`Skill ${name}: no file matches ${resource.uri}`);
      contents.set(resource.uri, contentOf(file, bytes));
    }
    skills.push({ name, description: String(entry.frontmatter.description), entry, files: contents });
  }
  return skills;
}

/**
 * The extension's source over skills held in memory. `onFetch` hears each `SKILL.md` read, which is
 * how a client loads a skill (supporting files are not counted).
 */
export function skillSource(skills: LoadedSkill[], onFetch?: SkillFetchListener): SkillSource {
  const bySkillUri = new Map(skills.map((skill) => [skill.entry.uri, skill]));
  const byFileUri = new Map(skills.flatMap((skill) => [...skill.files.keys()].map((uri) => [uri, skill] as const)));
  return {
    list: async () => ({ skills: skills.map((skill) => skill.entry) }),
    get: async (uri) => bySkillUri.get(uri)?.entry,
    read: async (uri, ctx) => {
      const skill = byFileUri.get(uri);
      const content = skill?.files.get(uri);
      if (skill && content && uri === skill.entry.uri) onFetch?.(skill.name, ctx);
      return content;
    },
    // Clients without the extension still find each skill in resources/list, as an ordinary resource.
    listResources: async (): Promise<Resource[]> => skills.map((skill) => ({ uri: skill.entry.uri, name: skill.name, description: skill.description, mimeType: "text/markdown" })),
  };
}

/** The skills extension for these skills: attach it to each server the handler builds. */
export function skillsExtension(skills: LoadedSkill[], onFetch?: SkillFetchListener): SkillsExtension {
  // The files change only with a deployment, so clients may keep a listing for five minutes.
  return new SkillsExtension({ source: skillSource(skills, onFetch), cacheHint: { ttlMs: 5 * 60_000, cacheScope: "private" } });
}
