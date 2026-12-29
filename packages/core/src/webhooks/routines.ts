import { product } from "../product";

/**
 * Claude Code routines (cloud scheduled tasks) start a run when their API trigger's Fire URL is
 * POSTed with a bearer token. That endpoint takes `{ "text": ... }`, not the product's JSON, and hands the
 * text to the run inside a `<routine-fire-payload>` block. A webhook registered at a Fire URL is
 * sent in that shape, so a routine can be an agent's webhook with nothing in between.
 */

/** The beta header the Fire URL requires while routines are in research preview. */
export const ROUTINE_BETA = "experimental-cc-routine-2026-04-01";
export const ROUTINE_API_VERSION = "2023-06-01";
/** Text past this is cut, keeping the summary lines; the run reads the rest from the product. */
export const ROUTINE_TEXT_MAX = 16_000;

const FIRE_PATH = /^\/v1\/claude_code\/routines\/[A-Za-z0-9_-]+\/fire$/;

/** Whether a webhook URL is a routine's Fire URL (copied from its API trigger in claude.ai/code/routines). */
export function isRoutineFireUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "api.anthropic.com" && !parsed.port && !parsed.search && FIRE_PATH.test(parsed.pathname);
  } catch {
    return false;
  }
}

/** The headers a Fire URL needs besides the routine's own token; the webhook's headers can override them. */
export const ROUTINE_HEADERS: Readonly<Record<string, string>> = { "anthropic-beta": ROUTINE_BETA, "anthropic-version": ROUTINE_API_VERSION };

interface PayloadLike {
  type?: string;
  [tenantNoun: string]: unknown;
  agent?: { name?: string };
  events?: { action?: string; summary?: string; reasons?: string[]; url?: string; data?: Record<string, unknown> }[];
}

const tenantName = (payload: PayloadLike) => (payload[product().tenantNoun] as { name?: string } | undefined)?.name;

/**
 * The product's payload as a routine run reads it: what happened, a line per event with its link,
 * then the payload itself. The run should treat it as a nudge and read the current state first.
 */
export function routineText(body: string): string {
  let payload: PayloadLike;
  try {
    payload = JSON.parse(body) as PayloadLike;
  } catch {
    return body.slice(0, ROUTINE_TEXT_MAX);
  }
  const events = payload.events ?? [];
  const { name, id } = product();
  const who = `${payload.agent?.name ?? "your agent"} in ${tenantName(payload) ?? name}`;
  const head =
    payload.type === `${id}.ping`
      ? `${name} webhook test (ping) for ${who}. Nothing to do.`
      : `${name}: ${events.length} ${events.length === 1 ? "change" : "changes"} for ${who}. This is a nudge: read the current state from ${name} before you act.`;
  const { routineNote } = product().events;
  const notes = events.map((event) => routineNote?.({ action: event.action ?? "", data: event.data ?? {}, reasons: event.reasons ?? [] }) ?? null);
  const advice = new Set(notes.flatMap((note) => (note?.advice ? [note.advice] : [])));
  const lines = events.map((event, index) => `- ${notes[index]?.mark ?? ""}${event.summary ?? ""}${event.reasons?.length ? ` [${event.reasons.join(", ")}]` : ""}${event.url ? ` ${event.url}` : ""}`);
  const summary = [head, ...advice, ...lines].join("\n");
  const whole = `${summary}\n\nPayload:\n${body}`;
  if (whole.length <= ROUTINE_TEXT_MAX) return whole;
  return `${summary.slice(0, ROUTINE_TEXT_MAX - 80)}\n\n(Payload left out for length; call get_activity for the rest.)`;
}

/** The request body for a Fire URL. */
export function routineBody(body: string): string {
  return JSON.stringify({ text: routineText(body) });
}
