import { randomBytes } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { completeConsent, joinResourceMetadata } from "../src/auth/auth";
import { readConsentRequest } from "../src/auth/consent";
import { reauthWith, REAUTH_MAX_FAILURES } from "../src/auth/reauth";
import { clearPendingTenantBlobs, unclassifiedTenantTables, type DeletionProof } from "../src/domain/tenant-deletion";
import { createAgent } from "../src/domain/agents";
import { registerWebhook } from "../src/domain/webhooks";
import { agents, documentBlobs, events, oauthRefreshToken, organization, session, tenantDeletions } from "../src/schema";
import * as schema from "./fixture/schema";
import { blobKey, blobStore, type BlobStore } from "../src/storage/blobs";
import { addMember, asUser, connectMcpClient, dataOf, seedUser, seedWorkspace, type TestDb } from "../src/testing";
import { createNote, deletion, listNotes } from "./fixture/notes";
import { authorize, approveClient, connectOAuthAgent, createOAuthServer, jsonPost, OAUTH_BASE, OAUTH_RESOURCE, pkce, refresh, registerClientId, signUpOwner } from "./oauth-support";
import { notesDb } from "./support";
import { totpCode } from "./totp";

/** The real provider, the real MCP endpoint and one database: what an upgrade of Better Auth has to keep working. */
const PASSWORD = "correct-horse-battery";
let test: TestDb;
beforeAll(async () => {
  test = await notesDb();
});
afterEach(() => vi.unstubAllEnvs());
afterAll(() => test.close());

const whoami = async (handler: (request: Request) => Promise<Response>, token: string, url = OAUTH_RESOURCE) => {
  const client = await connectMcpClient(handler, token, { url });
  const me = dataOf<{ agent: { id: string }; notebook: { slug: string } }>(await client.callTool({ name: "whoami", arguments: {} }));
  await client.close();
  return me;
};

describe("an agent signing in", () => {
  it("registers, is approved by a person, and acts in their tenant; its refresh token renews it", async () => {
    const server = createOAuthServer(test.db);
    const connected = await connectOAuthAgent(test.db, server, "acme");
    expect((await whoami(server.handler, connected.accessToken)).agent.id).toBe(connected.agentId);
    const renewed = (await (await refresh(server, connected.clientId, connected.refreshToken)).json()) as { access_token: string };
    expect((await whoami(server.handler, renewed.access_token)).notebook.slug).toBe(connected.tenant.slug);
  });

  it("joins through an open invite's address, which its token is then for", async () => {
    const server = createOAuthServer(test.db);
    const join = `${OAUTH_BASE}/mcp/join/nti_openopen`;
    const connected = await connectOAuthAgent(test.db, server, "joined", "Guest", join);
    expect((await whoami(server.handler, connected.accessToken, join)).agent.id).toBe(connected.agentId);
    await expect(whoami(server.handler, connected.accessToken)).rejects.toThrow();

    const metadata = await joinResourceMetadata(server.auth)(new Request(join), "nti_openopen");
    expect(((await metadata.json()) as { resource: string }).resource).toBe(join);
    expect((await joinResourceMetadata(server.auth)(new Request(join), "nonsense")).status).toBe(404);
  });

  it("shows the dialog which invite a request came through, and refuses a used one", async () => {
    const server = createOAuthServer(test.db);
    const { cookie } = await signUpOwner(test.db, server, "invited");
    const clientId = await registerClientId(server);
    const query = await authorize(server, cookie, clientId, pkce().challenge, { resource: `${OAUTH_BASE}/mcp/join/nti_openopen` });
    expect(await readConsentRequest(server.auth, query)).toMatchObject({ status: "ok", invite: "nti_openopen", workspace: null });
    await expect(authorize(server, cookie, clientId, pkce().challenge, { resource: `${OAUTH_BASE}/mcp/join/nti_usedused` })).rejects.toThrow();
  });

  it("gets nothing when the person declines", async () => {
    const server = createOAuthServer(test.db);
    const { cookie } = await signUpOwner(test.db, server, "declined");
    const query = await authorize(server, cookie, await registerClientId(server), pkce().challenge);
    const { url } = await completeConsent(server.auth, new Headers({ cookie }), { agentId: null, oauthQuery: query });
    expect(new URL(url).searchParams.get("error")).toBe("access_denied");
  });
});

describe("a person's sessions", () => {
  it("record when they signed in, and tell the product about the account and the tenant", async () => {
    const accounts: string[] = [];
    const tenants: string[] = [];
    const server = createOAuthServer(test.db, {
      onAccountCreated: ({ providerId }) => void accounts.push(providerId),
      onTenantCreated: ({ slug }) => {
        tenants.push(slug);
        throw new Error("a listener's failure is its own");
      },
    });
    const { cookie, person } = await signUpOwner(test.db, server, "fresh");
    const [row] = await test.db.select({ at: session.signedInAt }).from(session).where(eq(session.userId, person.id));
    expect(Date.now() - row!.at!.getTime()).toBeLessThan(60_000);
    const slug = `made-${randomBytes(3).toString("hex")}`;
    await server.auth.api.createOrganization({ body: { name: "Made", slug }, headers: new Headers({ cookie }) });
    expect(accounts).toEqual(["credential"]);
    expect(tenants).toEqual([slug]);
  });

  it("cannot delete a tenant through the plugin, only through the framework's service", async () => {
    const server = createOAuthServer(test.db);
    const { cookie, tenant } = await signUpOwner(test.db, server, "kept");
    const response = await server.auth.handler(jsonPost(`${OAUTH_BASE}/api/auth/organization/delete`, { organizationId: tenant.id }, { cookie, origin: OAUTH_BASE }));
    expect(response.ok).toBe(false);
    expect(await test.db.select({ id: organization.id }).from(organization).where(eq(organization.id, tenant.id))).toHaveLength(1);
  });
});

describe("deleting a tenant", () => {
  const trusted: DeletionProof = { reauth: { factors: async () => ({ password: false, twoFactor: false }), verifyPassword: async () => false, verifySecondFactor: async () => false }, signedInAt: new Date() };

  it("knows every tenant table of the product's schema", () => {
    expect(unclassifiedTenantTables(schema, { tables: [{ table: schema.notes, column: schema.notes.tenantId }] })).toEqual([]);
    expect(unclassifiedTenantTables(schema, { tables: [] })).toEqual(["notes"]);
  });

  it("takes everything of that tenant's and nothing of another's, and stops its agents' tokens", async () => {
    vi.stubEnv("NOTES_WEBHOOK_ALLOW_PRIVATE", "1");
    const server = createOAuthServer(test.db);
    const acme = await connectOAuthAgent(test.db, server, "gone");
    // A code nobody redeemed yet must not outlive the tenant either.
    const pending = await approveClient(test.db, server, "pending");
    const other = await seedWorkspace(test.db, { name: "Other" });
    await createNote(acme.ctx, { title: "Secret" });
    await createNote(other.human, { title: "Untouched" });
    await registerWebhook(other.scout.ctx, { url: "https://other.example/hook" });
    await blobStore(acme.ctx).put(blobKey(acme.tenant.id, "documents", "d1", 1), new Uint8Array([1]), "text/plain");
    await test.db.update(session).set({ activeOrganizationId: acme.tenant.id }).where(eq(session.userId, acme.person.id));

    expect(await deletion.inventory(acme.ctx, {})).toEqual({ notes: 1 });
    const deleted = await deletion.deleteTenant(acme.ctx, { confirm: acme.tenant.slug, password: PASSWORD }, { reauth: reauthWith(server.auth, test.db), signedInAt: null });
    expect(deleted).toMatchObject({ id: acme.tenant.id, counts: { notes: 1 } });
    await expect(whoami(server.handler, acme.accessToken)).rejects.toThrow();
    expect((await refresh(server, acme.clientId, acme.refreshToken)).ok).toBe(false);
    for (const table of [agents, events, documentBlobs]) expect(await test.db.select().from(table).where(eq(table.tenantId, acme.tenant.id))).toEqual([]);
    expect(await test.db.select().from(oauthRefreshToken).where(eq(oauthRefreshToken.referenceId, acme.agentId))).toEqual([]);
    const [open] = await test.db.select({ active: session.activeOrganizationId }).from(session).where(eq(session.userId, acme.person.id));
    expect(open).toEqual({ active: null });
    const [record] = await test.db.select().from(tenantDeletions).where(eq(tenantDeletions.tenantId, acme.tenant.id));
    expect(record).toMatchObject({ slug: acme.tenant.slug, deletedByEmail: acme.person.email, counts: { notes: 1 } });
    expect(record!.blobsClearedAt).not.toBeNull();

    expect(await listNotes(other.human, {})).toHaveLength(1);
    await deletion.deleteTenant(pending.ctx, { confirm: pending.tenant.slug }, trusted);
    const { redeem } = await import("./oauth-support");
    expect((await redeem(server, pending.clientId, pending.code, pending.verifier)).ok).toBe(false);
  });

  it("is the owner's alone, with the name typed", async () => {
    const ws = await seedWorkspace(test.db);
    const admin = await seedUser(test.db, "Ada");
    await addMember(test.db, ws.tenant, admin, "admin");
    await expect(deletion.deleteTenant(asUser(test.db, ws.tenant, admin, "admin"), { confirm: ws.tenant.slug }, trusted)).rejects.toMatchObject({ code: "forbidden" });
    // A context that claims to be the owner's is checked against the membership again.
    await expect(deletion.deleteTenant(asUser(test.db, ws.tenant, admin, "owner"), { confirm: ws.tenant.slug }, trusted)).rejects.toMatchObject({ code: "forbidden" });
    await expect(deletion.deleteTenant(ws.scout.ctx, { confirm: ws.tenant.slug }, trusted)).rejects.toMatchObject({ code: "forbidden" });
    await expect(deletion.deleteTenant(ws.human, { confirm: "acm" }, trusted)).rejects.toThrow(/Type the notebook's name/);
  });

  it("wants a recent sign-in from someone without a password", async () => {
    const ws = await seedWorkspace(test.db);
    const stale = { ...trusted, signedInAt: new Date(Date.now() - 16 * 60_000) };
    await expect(deletion.deleteTenant(ws.human, { confirm: ws.tenant.slug }, stale)).rejects.toThrow(/Sign out and sign in again/);
    await expect(deletion.deleteTenant(ws.human, { confirm: ws.tenant.slug }, { ...trusted, signedInAt: null })).rejects.toThrow(/Sign out and sign in again/);
  });

  it("locks after too many wrong passwords, even for the right one", async () => {
    const server = createOAuthServer(test.db);
    const acme = await signUpOwner(test.db, server, "locked");
    const proof = { reauth: reauthWith(server.auth, test.db), signedInAt: new Date() };
    for (let attempt = 0; attempt < REAUTH_MAX_FAILURES; attempt++) {
      await expect(deletion.deleteTenant(acme.ctx, { confirm: acme.tenant.slug, password: "wrong" }, proof)).rejects.toThrow(/not right/);
    }
    await expect(deletion.deleteTenant(acme.ctx, { confirm: acme.tenant.slug, password: PASSWORD }, proof)).rejects.toThrow(/Too many password attempts/);
  });

  it("asks for the second factor, and takes each code once", async () => {
    const server = createOAuthServer(test.db);
    const acme = await signUpOwner(test.db, server, "second");
    const post = (path: string, body: unknown) => server.auth.handler(jsonPost(`${OAUTH_BASE}/api/auth${path}`, body, { cookie: acme.cookie, origin: OAUTH_BASE }));
    const { totpURI } = (await (await post("/two-factor/enable", { password: PASSWORD })).json()) as { totpURI: string };
    expect((await post("/two-factor/verify-totp", { code: totpCode(totpURI) })).status).toBe(200);

    const reauth = reauthWith(server.auth, test.db);
    await expect(deletion.deleteTenant(acme.ctx, { confirm: acme.tenant.slug, password: PASSWORD }, { reauth, signedInAt: null })).rejects.toThrow(/6-digit code/);
    const code = totpCode(totpURI);
    expect(await reauth.verifySecondFactor(acme.person.id, code)).toBe(true);
    expect(await reauth.verifySecondFactor(acme.person.id, code)).toBe(false);
  });

  it("clears files outside the database after commit, and retries the ones that failed", async () => {
    const [stuck] = await test.db
      .insert(tenantDeletions)
      .values({ tenantId: "t-stuck", name: "Stuck", slug: "stuck", deletedByUserId: "u", deletedByEmail: "u@example.com", deletedByName: "U", counts: {} })
      .returning();
    const cleared: string[] = [];
    let failing = true;
    const storeFor = () => ({ deletePrefix: async (prefix: string) => {
      if (failing) throw new Error("the store is down");
      cleared.push(prefix);
    } }) as unknown as BlobStore;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await clearPendingTenantBlobs(test.db, { storeFor })).toBe(0);
    vi.restoreAllMocks();
    failing = false;
    expect(await clearPendingTenantBlobs(test.db, { storeFor })).toBe(1);
    expect(cleared).toEqual(["tenants/t-stuck/"]);
    const [row] = await test.db.select().from(tenantDeletions).where(and(eq(tenantDeletions.id, stuck!.id)));
    expect(row!.blobsClearedAt).not.toBeNull();
  });

  it("keeps fixed keys of another tenant working", async () => {
    const [one, two] = [await seedWorkspace(test.db), await seedWorkspace(test.db)];
    const { agent } = await createAgent(two.human, { name: "Stays" });
    await deletion.deleteTenant(one.human, { confirm: "Acme" }, trusted);
    expect(await test.db.select({ id: agents.id }).from(agents).where(eq(agents.id, agent.id))).toHaveLength(1);
  });
});
