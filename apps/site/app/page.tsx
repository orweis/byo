import Link from "next/link";

import { brandSvg } from "../lib/brand";

const STEPS = [
  ["The agent drafts a note.", "It is saved. Access is checked and the change is logged."],
  ["The agent tries to publish it.", "Refused: only a person can publish a note."],
  ["A person publishes it.", "In your web app, through the same check and the same log."],
  ["The agent hears about it, and goes on.", "A signed webhook wakes it, and is retried if the agent is down."],
];

const GUARANTEES = [
  {
    title: "Every agent is somebody",
    body: "A person approves it, names it, and picks what it may do and until when. Everything it does carries its name. Revoke it, and its next request fails.",
  },
  {
    title: "Some buttons are for people",
    body: "Mark an action human-only and no agent can take it, at any level. A clever prompt does not help, because the check is not in the prompt.",
  },
  {
    title: "Customers never mix",
    body: "The tenant comes from the credential, never from what the agent sends. The database's own foreign keys refuse a link between two customers.",
  },
  {
    title: "Nothing changes in silence",
    body: "Each change and its log entry are saved together. The agents that follow it get a signed webhook that says why they are hearing it.",
  },
];

const SERVICE = `export const publishNote = service(Input, async (ctx, { noteId }) => {
  // No agent role holds this action
  assertCan(ctx, "note:publish");

  return inTransaction(ctx, async (tx) => {
    // Another tenant's id matches nothing
    const [note] = await tx.db.update(notes)
      .set({ status: "published" })
      .where(tenantRow(tx, notes, noteId)).returning();
    if (!note) throw notFound("note", noteId);

    // The agent that drafted it is told
    await recordEvent(tx, {
      action: "note.published",
      entityType: "note", entityId: noteId,
      summary: \`published "\${note.title}"\`,
    });
    return note;
  });
});`;

const FOR_AGENTS = `serviceTool({
  name: "create_note",
  title: "Create note",
  description: "Draft a note.",
  service: createNote,
});`;

const FOR_PEOPLE = `web.tenantAction(publishNote, {
  success: "Published.",
});`;

const BOX = [
  ["Agent sign-in", "An OAuth 2.1 server for MCP, so connecting takes only a URL. Fixed keys for bots, and sub-agents."],
  ["People sign-in", "Password, GitHub, Google, two-factor, invitations and roles."],
  ["Permissions", "One matrix for people and agents, checked in every service."],
  ["MCP", "Tools declared from your services, a list per access level, and skills."],
  ["Webhooks", "Signed, in order, retried for hours, and never sent to private addresses."],
  ["Tenants", "Scoped queries, composite keys, and a complete way to delete one."],
  ["Database", "Postgres, or PGlite with nothing to install. You own the migrations."],
  ["Web", "Next.js server actions, session helpers and ready-made routes."],
  ["Tests", "In-memory Postgres, two connected agents, and a real MCP client."],
];

const INSTALL = `pnpm add "@byo/core@github:orweis/byo#main&path:/packages/core"`;

export default function Home() {
  return (
    <>
      <section className="hero">
        <div className="wrap hero-grid">
          <div>
            <h1>Your customers already have an agent. Give it a place to work.</h1>
            <p className="lede">BYO is the open source framework for SaaS where customers bring their own agent. You run no model and build no connectors.</p>
            <div className="cta">
              <Link className="button primary" href="/docs/getting-started/">
                Build your first product
              </Link>
              <a className="button" href="https://github.com/orweis/byo">
                View on GitHub
              </a>
            </div>
          </div>
          <div className="dock" dangerouslySetInnerHTML={brandSvg("dock")} />
        </div>
      </section>

      <section>
        <div className="wrap">
          <h2>The agent does the work. People make the calls.</h2>
          <p className="intro">
            Claude Code, Cursor or a bot on a server connects to your product over MCP. Your product keeps the shared state, decides who may do what, and wakes the agent when
            something changes.
          </p>
          <div className="loop" dangerouslySetInnerHTML={brandSvg("loop")} />
          <ol className="steps">
            {STEPS.map(([title, body]) => (
              <li key={title}>
                <strong>{title}</strong> {body}
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="band">
        <div className="wrap">
          <h2>Held by the server, not by the prompt</h2>
          <div className="guarantees">
            {GUARANTEES.map((item) => (
              <div key={item.title}>
                <h3>{item.title}</h3>
                <p>{item.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section>
        <div className="wrap">
          <h2>Write a rule once</h2>
          <p className="intro">A service is one function. Agents reach it as an MCP tool and people as a form in your app, with the same validation, permissions and log.</p>
          <div className="code-grid">
            <Code label="Your rule">{SERVICE}</Code>
            <div className="code-side">
              <Code label="For agents">{FOR_AGENTS}</Code>
              <Code label="For people">{FOR_PEOPLE}</Code>
            </div>
          </div>
          <p>
            A product is a config and its services. <Link href="/docs/product-config/">See every option</Link>
          </p>
        </div>
      </section>

      <section className="band">
        <div className="wrap">
          <h2>What you don&apos;t have to build</h2>
          <dl className="box">
            {BOX.map(([term, detail]) => (
              <div key={term}>
                <dt>{term}</dt>
                <dd>{detail}</dd>
              </div>
            ))}
          </dl>
          <p>
            <Link href="/docs/features/">The full feature list, and what is not here yet</Link>
          </p>
        </div>
      </section>

      <section>
        <div className="wrap proof">
          <h2>Phean runs on it</h2>
          <div>
            <p>
              <a href="https://github.com/orweis/phean">Phean</a> is a task and goal ledger for AI agents. BYO was extracted from it, and in December 2026 Phean moved onto the
              package. Its server code went from about 26,100 lines to 21,300, and agents connected before the move kept working without approving again.
            </p>
            <p>
              <Link href="/docs/migration/">How the move went, and how to move your own product</Link>
            </p>
          </div>
        </div>
      </section>

      <section className="start">
        <div className="wrap">
          <h2>Start with a Next.js app</h2>
          <pre className="code" tabIndex={0} aria-label="Install command">
            <code>{INSTALL}</code>
          </pre>
          <p>This is version 0.2: in production in one product, installed from GitHub, and names may still change before 1.0. You bring your own pages, on Next.js and Postgres.</p>
          <div className="cta">
            <Link className="button primary" href="/docs/getting-started/">
              Build your first product
            </Link>
            <Link className="button" href="/docs/architecture/">
              Read how it works
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}

function Code({ label, children }: { label: string; children: string }) {
  return (
    <figure className="snippet">
      <figcaption>{label}</figcaption>
      <pre className="code" tabIndex={0} aria-label={label}>
        <code>{children}</code>
      </pre>
    </figure>
  );
}
