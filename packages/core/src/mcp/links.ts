import { product } from "../product";

/**
 * Adds an absolute `url` to everything in a tool's result that a person can open: each object whose
 * `id` (or an activity entry's `entityId`) the product's `linkOf` knows. Agents paste these into
 * chats and handoff notes, so a person lands on the exact thing. Without `linkOf`, results pass as they are.
 */
export function withUrls<T>(value: T, slug: string, absolute: (path: string) => string): T {
  const linkOf = product().linkOf;
  if (!linkOf) return value;
  const pathFor = (id: unknown) => (typeof id === "string" ? linkOf(slug, id) : null);
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(visit);
    if (!node || typeof node !== "object" || node instanceof Date) return node;
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(node)) out[key] = visit(child);
    if (!("url" in out)) {
      const path = pathFor(out.id) ?? pathFor(out.entityId);
      if (path) out.url = absolute(path);
    }
    return out;
  };
  return visit(value) as T;
}
