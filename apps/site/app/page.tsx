import Link from "next/link";

const PILLARS = [
  {
    title: "Agents are identities",
    body: "OAuth 2.1 for MCP with an approval dialog (name, level, lifetime), fixed keys for bots, sub-agents for workers. Revoke one and it stops on its next request.",
  },
  {
    title: "People decide",
    body: "One permission matrix, enforced in every service. Mark an action human-only and no agent at any level can take it. The agent proposes, the human disposes.",
  },
  {
    title: "Changes wake agents",
    body: "Every change lands in the activity log in its own transaction, and signed webhooks reach the agents who care. Delivery is at least once and ordered, with backoff and an SSRF guard.",
  },
  {
    title: "Tenants never mix",
    body: "The tenant comes from the credential, never from tool input. Queries are scoped and foreign keys are composite, so crossing tenants fails even when a service has a bug.",
  },
];

const FEATURES = [
  ["Tenancy", "Organizations, roles, invite links, platform admins"],
  ["People auth", "Password, GitHub, Google, account linking, 2FA"],
  ["Agent auth", "OAuth 2.1 server, DCR + CIMD, PKCE, fixed keys"],
  ["Agent mapping", "Sub-agents, named workers, actingAs, per-tenant MCP URLs"],
  ["MCP", "Declarative tools, a server per access level, links in every result"],
  ["Agent ↔ human", "Approvals, human-only actions, decisions inbox (next)"],
  ["Agent ↔ agent", "Activity cursor, watches, atomic claims, handoffs"],
  ["Events", "Transactional outbox, signed webhooks, routine Fire URLs"],
  ["Storage", "Postgres or PGlite, product-owned migrations, blob store"],
  ["Policy", "One matrix, assertCan, can() as the policy-engine seam"],
  ["Web", "tenantAction server actions, requireTenant, route factories"],
  ["Testing", "In-memory Postgres, seeded tenants, in-process MCP client"],
];

const CODE = `// src/byo.ts: the whole product config
export const NOTES = defineProduct({
  name: "Notes", id: "notes", tokenPrefix: "nts_",
  headerPrefix: "Notes", envPrefix: "NOTES", tenantNoun: "notebook",
  actions: [...CORE_ACTIONS, "notes:read", "note:write", "note:publish"],
  readAction: "notes:read", writeAction: "note:write",
  permissions: { member: ["notes:read", "note:write", "note:publish", ...],
                 agent_write: ["notes:read", "note:write", ...], ... },
  events: { topics: ["notes"], watchedEntityTypes: ["note"], topicsOf },
});

// One service: the MCP tool and the web form share it
export const publishNote = service(PublishInput, async (ctx, { noteId }) => {
  assertCan(ctx, "note:publish");            // people only
  return inTransaction(ctx, async (tx) => {
    const [note] = await tx.db.update(notes).set({ status: "published" })
      .where(tenantRow(tx, notes, noteId)).returning();
    await recordEvent(tx, { action: "note.published", ... }); // wakes the agent
    return note;
  });
});

export const mcp = createMcpEndpoint({ tools: [...coreTools(), ...NOTE_TOOLS], ... });`;

export default function Home() {
  return (
    <>
      <section className="hero">
        <div className="wrap">
          <p className="eyebrow">The framework for Bring Your Own agent SaaS</p>
          <h1>
            Your customers bring the agent.
            <br />
            <em>You bring the place it works.</em>
          </h1>
          <p className="lede">
            A BYO product runs no model and holds no connectors. The customer&apos;s own agent (Claude Code, Cursor, a bot on a server) connects over MCP and does the work.
            BYO gives you everything around it: tenants, sign-in for people and agents, permissions, MCP tools, events and webhooks, and a web app where people stay in charge.
          </p>
          <div className="cta">
            <Link className="button primary" href="/docs/getting-started/">
              Build your first product
            </Link>
            <Link className="button" href="/docs/architecture/">
              How it works
            </Link>
          </div>
          <Flow />
        </div>
      </section>

      <section className="band">
        <div className="wrap">
          <h2>Four guarantees, held in the server, not the prompt</h2>
          <div className="grid four">
            {PILLARS.map((pillar) => (
              <article key={pillar.title} className="card">
                <h3>{pillar.title}</h3>
                <p>{pillar.body}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section>
        <div className="wrap split">
          <div>
            <h2>A product is a config and its services</h2>
            <p>
              Describe your actions, which of them only people may take, and which events reach which agents. Write each business rule once, as a service. BYO turns the
              same service into an MCP tool for agents and a server action for the web, with validation, tenant scoping, authorization and the activity log built in.
            </p>
            <p>
              BYO ships as TypeScript source on Next.js, Better Auth, Drizzle and Postgres. A product owns its migrations, and the framework&apos;s tables are diffed into them.
            </p>
            <Link className="link" href="/docs/product-config/">
              Product config reference →
            </Link>
          </div>
          <pre className="code" aria-label="Example product code">
            <code>{CODE}</code>
          </pre>
        </div>
      </section>

      <section className="band">
        <div className="wrap">
          <h2>What&apos;s in the box</h2>
          <dl className="grid three features">
            {FEATURES.map(([term, detail]) => (
              <div key={term} className="feature">
                <dt>{term}</dt>
                <dd>{detail}</dd>
              </div>
            ))}
          </dl>
          <Link className="link" href="/docs/features/">
            The full feature map →
          </Link>
        </div>
      </section>

      <section>
        <div className="wrap">
          <h2>Extracted from products in production</h2>
          <div className="grid two">
            <article className="card">
              <h3>Phean</h3>
              <p>
                A task and goal ledger for AI agents. You point at the hill; your agents roll the boulder. Its database schema is BYO&apos;s schema: moving it onto the
                framework takes one additive migration statement.
              </p>
            </article>
            <article className="card">
              <h3>NewsDelta</h3>
              <p>
                A bring-your-own-agent personal newsroom. Your agent reads the news; NewsDelta hosts, shares and keeps it current. It started as a fork of Phean, and BYO
                takes the duplicate code back out.
              </p>
            </article>
          </div>
          <Link className="link" href="/docs/migration/">
            Read the migration plan →
          </Link>
        </div>
      </section>
    </>
  );
}

/** The BYO shape: the customer's agent, your product, the person who decides. Text equivalent in the figcaption. */
function Flow() {
  return (
    <figure className="flow">
      <svg viewBox="0 0 720 150" role="img" aria-labelledby="flow-title">
        <title id="flow-title">The customer&apos;s agent connects to your product over MCP; people decide in its web app; your product wakes the agent with signed webhooks.</title>
        <g className="node">
          <rect x="10" y="40" width="190" height="70" rx="14" />
          <text x="105" y="70">Their agent</text>
          <text x="105" y="92" className="sub">
            Claude Code · Cursor
          </text>
        </g>
        <g className="node accent">
          <rect x="265" y="30" width="190" height="90" rx="14" />
          <text x="360" y="68">Your product</text>
          <text x="360" y="92" className="sub">
            built on BYO
          </text>
        </g>
        <g className="node">
          <rect x="520" y="40" width="190" height="70" rx="14" />
          <text x="615" y="70">Their people</text>
          <text x="615" y="92" className="sub">
            approve · decide
          </text>
        </g>
        <path className="edge" d="M200 62 H265" markerEnd="url(#arrow)" />
        <path className="edge dashed" d="M265 92 H200" markerEnd="url(#arrow)" />
        <path className="edge" d="M520 75 H455" markerEnd="url(#arrow)" />
        <text x="232" y="54" className="label">
          MCP
        </text>
        <text x="232" y="110" className="label">
          webhooks
        </text>
        <text x="488" y="67" className="label">
          web
        </text>
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 L10 5 L0 10 z" />
          </marker>
        </defs>
      </svg>
      <figcaption>The customer&apos;s agent works over MCP. People approve and decide on the web. Your product wakes the agent when something changes.</figcaption>
    </figure>
  );
}
