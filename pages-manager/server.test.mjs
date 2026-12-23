import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { configFromEnvironment, createPagesManager } from "./server.mjs";

const config = configFromEnvironment({
  RSVP_PAGES_SITE_URL: "https://site.example.test/marriage/admin/hosted-backends.html",
  RSVP_PAGES_MANAGEMENT_URL: "https://manager.example.test",
  RSVP_PAGES_GITHUB_REPOSITORY: "example/site",
  RSVP_PAGES_GITHUB_REPOSITORY_ID: "42",
  RSVP_PAGES_GITHUB_CLIENT_ID: "example_ID",
  RSVP_PAGES_GITHUB_CLIENT_SECRET: "synthetic_test_only_value",
  RSVP_PAGES_GITHUB_OWNER_IDS: "1",
});
const verifier = "test-Handoff_Proof.for.Ownership~".repeat(2);
const digest = (data) => createHash("sha256").update(data);
const profile = { name: "New backend", url: "https://backend.example.test", key: "sb_publishable_example" };
const fallback = { id: "deployed", name: "Deployed configuration", url: "https://old.example.test", key: "sb_publishable_old" };
const syntheticToken = "ghu_synthetic_user_token";

async function fixture(t) {
  const variables = new Map([
    ["RSVP_SUPABASE_URL", fallback.url],
    ["RSVP_PUBLISHABLE_KEY", fallback.key],
  ]);
  const requests = [];
  const github = { admin: true, accountId: 1 };
  let time = Date.now();
  const advance = (ms) => { time += ms; };
  async function fetcher(url, options) {
    if (url === "https://github.com/login/oauth/access_token") {
      const form = options.body;
      assert.equal(options.method, "POST");
      assert.equal(form.get("redirect_uri"), config.callbackUrl);
      assert.equal(form.get("repository_id"), config.repositoryId);
      assert.equal(form.get("client_secret"), config.clientSecret);
      assert.notEqual(form.get("code_verifier"), verifier);
      github.codeVerifier = form.get("code_verifier");
      return Response.json({ access_token: syntheticToken, refresh_token: "synthetic_refresh_token" });
    }
    const path = new URL(url).pathname;
    assert.equal(new URL(url).origin, "https://api.github.com");
    assert.equal(options.headers.authorization, `Bearer ${syntheticToken}`);
    assert.equal(options.redirect, "error");
    if (path === "/user") return Response.json({ id: github.accountId, login: "operator" });
    if (path === `/repos/${config.repository}`) return Response.json({ id: Number(config.repositoryId), default_branch: config.ref });
    assert.ok(path.startsWith(`/repos/${config.repository}/`));
    if (path.endsWith("/collaborators/operator/permission")) {
      return Response.json({ permission: github.admin ? "admin" : "write", user: { id: github.accountId } });
    }
    const begin = `/repos/${config.repository}/actions/variables`;
    if (path.startsWith(begin)) {
      const name = path.slice(begin.length + 1);
      if (options.method === "GET") {
        return variables.has(name) ? Response.json({ name, value: variables.get(name) }) : new Response(null, { status: 404 });
      }
      const input = JSON.parse(options.body);
      assert.equal(input.name, "RSVP_BACKEND_PROFILES");
      assert.equal(variables.has(input.name) ? options.method : "POST", options.method);
      if (options.method === "PATCH") assert.equal(input.name, name);
      variables.set(input.name, input.value);
      return new Response(null, { status: options.method === "POST" ? 201 : 204 });
    }
    if (path.endsWith("/actions/workflows/deploy.yml/dispatches")) {
      const dispatch = JSON.parse(options.body);
      assert.equal(dispatch.return_run_details, true);
      requests.push(dispatch);
      return requests.length === 1 ? Response.json({ workflow_run_id: 1234 }) : new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected mock GitHub call ${path}`);
  }
  const server = createPagesManager(config, { fetcher, now: () => time });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const root = `http://127.0.0.1:${server.address().port}`;

  function request(path, { method = "GET", token, body, origin = config.siteOrigin, headers } = {}) {
    return fetch(root + path, {
      method, redirect: "manual",
      headers: {
        origin, ...headers,
        ...(body && { "content-type": "application/json" }),
        ...(token && { authorization: `Bearer ${token}` }),
      },
      body: body && JSON.stringify(body),
    });
  }

  async function beginLogin() {
    const start = await request(`/auth/github?challenge=${digest(verifier).digest("base64url")}&redirect=evil`);
    assert.equal(start.status, 303);
    const cookie = start.headers.get("set-cookie");
    assert.match(cookie, /Secure; HttpOnly; SameSite=Lax/);
    const githubUrl = new URL(start.headers.get("location"));
    assert.equal(githubUrl.origin, "https://github.com");
    assert.equal(githubUrl.searchParams.get("redirect_uri"), config.callbackUrl);
    assert.equal(githubUrl.searchParams.get("code_challenge_method"), "S256");
    assert.equal(githubUrl.searchParams.get("scope"), "offline_access");
    return {
      cookie: cookie.split(";")[0],
      challenge: githubUrl.searchParams.get("code_challenge"),
      path: `/auth/github/callback?state=${githubUrl.searchParams.get("state")}&code=syntheticCode&return_to=evil`,
    };
  }

  async function handleCallback(start, withCookie = true) {
    const arrival = await request(start.path, withCookie ? { headers: { cookie: start.cookie } } : {});
    const landing = new URL(arrival.headers.get("location"));
    assert.equal(landing.href.split("#")[0], config.siteUrl);
    return new URLSearchParams(landing.hash.slice(1));
  }

  function exchange(code, proof = verifier) {
    return request("/auth/session", { method: "POST", body: { code, verifier: proof } });
  }

  async function signIn() {
    const start = await beginLogin();
    const landing = await handleCallback(start);
    assert.equal(digest(github.codeVerifier).digest("base64url"), start.challenge);
    const session = await exchange(landing.get("code"));
    assert.equal(session.status, 200);
    return (await session.json()).token;
  }
  return { request, variables, requests, github, advance, beginLogin, handleCallback, exchange, signIn };
}

test("OAuth needs the initiating browser, owner access and a one-time proof", async (t) => {
  const f = await fixture(t);
  const flow = await f.beginLogin();
  assert.equal((await f.handleCallback(flow, false)).get("error"), "sign_in_failed");
  const landing = await f.handleCallback(flow);
  assert.equal((await f.handleCallback(flow)).get("error"), "sign_in_failed");
  const code = landing.get("code");
  assert.notEqual(code, syntheticToken);
  assert.equal((await f.exchange(code, "x".repeat(43))).status, 401);
  const exchange = await f.exchange(code);
  assert.equal(exchange.headers.get("cache-control"), "no-store");
  assert.equal(exchange.status, 200);
  const session = await exchange.json();
  assert.deepEqual(session.account, { login: "operator" });
  assert.match(session.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal((await f.exchange(code)).status, 401);
  f.github.accountId = 2;
  assert.equal((await f.handleCallback(await f.beginLogin())).get("error"), "sign_in_failed");
});

test("an expired or revoked owner session and a different site cannot use the API", async (t) => {
  const f = await fixture(t);
  const token = await f.signIn();
  const invalid = await f.request("/api/profiles", { token, origin: "https://untrusted.example.test" });
  assert.equal(invalid.status, 403);
  assert.equal(invalid.headers.has("access-control-allow-origin"), false);
  const preflight = await f.request("/api/profiles", {
    method: "OPTIONS", headers: { "access-control-request-method": "GET", "access-control-request-headers": "authorization" },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), config.siteOrigin);
  assert.equal(preflight.headers.has("access-control-allow-credentials"), false);
  assert.equal((await f.request("/api/profiles")).status, 401);
  f.github.admin = false;
  assert.equal((await f.request("/api/profiles", { token })).status, 401);
  f.github.admin = true;
  assert.equal((await f.request("/api/profiles", { token })).status, 401);
  const expiring = await f.signIn();
  f.advance(30 * 60_000);
  assert.equal((await f.request("/api/profiles", { token: expiring })).status, 401);
  const signedOut = await f.signIn();
  assert.equal((await f.request("/auth/logout", { token: signedOut, method: "POST" })).status, 204);
  assert.equal((await f.request("/api/profiles", { token: signedOut })).status, 401);
});

test("profile writes retain the live snapshot and reject stale, concurrent and private inputs", async (t) => {
  const f = await fixture(t);
  const token = await f.signIn();
  const base = "/api/profiles";
  const original = await (await f.request(base, { token })).json();
  assert.deepEqual(original.active, fallback);
  assert.deepEqual(original.profiles, []);
  const insert = (value) => f.request(base, { token, method: "POST", body: { profile: value, revision: original.revision } });
  const serviceRole = Buffer.from('{"role":"service_role"}').toString("base64url");
  for (const [key, url] of [["sb_secret_hidden", profile.url], [`head.${serviceRole}.sig`, profile.url], [profile.key, "https://vm.local"]]) {
    assert.equal((await insert({ ...profile, key, url })).status, 400);
  }
  const competing = await Promise.all([insert(profile), insert({ ...profile, name: "Competing", url: "https://competing.example.test" })]);
  assert.deepEqual(competing.map((result) => result.status).sort(), [200, 409]);
  const created = await competing.find((result) => result.ok).json();
  const [{ id, ...saved }] = created.profiles;
  assert.deepEqual(created.active, fallback);
  const renamed = { ...saved, name: "Renamed" };
  const edited = await (await f.request(`${base}/${id}`, { token, method: "PUT", body: { profile: renamed, revision: created.revision } })).json();
  assert.deepEqual(edited.profiles, [{ id, ...renamed }]);
  const removed = await (await f.request(`${base}/${id}`, { token, method: "DELETE", body: { revision: edited.revision } })).json();
  assert.deepEqual(removed.profiles, []);
  assert.deepEqual(removed.active, fallback);
});

test("switch and rollback dispatch only validated snapshots and respect outstanding workflow state", async (t) => {
  const f = await fixture(t);
  const token = await f.signIn();
  const saved = { id: "new-profile", ...profile };
  f.variables.set("RSVP_BACKEND_PROFILES", JSON.stringify({ version: 1, profiles: [saved] }));
  const base = "/api/profiles";
  const original = await (await f.request(base, { token })).json();
  const deploy = (body) => f.request("/api/deploy", { token, method: "POST", body });
  const queued = await deploy({ profileId: saved.id, revision: original.revision });
  assert.equal(queued.status, 202);
  assert.equal((await queued.json()).runUrl, "https://github.com/example/site/actions/runs/1234");
  assert.equal(f.requests[0].ref, "main");
  assert.equal(f.requests[0].inputs.expected_profile, digest(JSON.stringify([saved.id, saved.name, saved.url, saved.key])).digest("hex"));
  assert.equal(f.requests[0].inputs.expected_active, digest(JSON.stringify([fallback.id, fallback.name, fallback.url, fallback.key])).digest("hex"));
  assert.equal(f.requests[0].inputs.operation, "switch");
  assert.equal(f.requests[0].inputs.profile_id, saved.id);
  assert.deepEqual((await (await f.request(base, { token })).json()).active, fallback);
  f.variables.set("RSVP_BACKEND_ACTIVATION", JSON.stringify({
    version: 1, active: fallback, previous: null, pending: { marker: "a".repeat(32), profile: saved, releaseTag: "v1.0.1" },
  }));
  const pending = await (await f.request(base, { token })).json();
  assert.deepEqual(pending.pending, { profile: saved, releaseTag: "v1.0.1" });
  assert.equal((await (await deploy({ profileId: saved.id, revision: pending.revision })).json()).error, "deployment_pending");
  f.variables.set("RSVP_BACKEND_ACTIVATION", JSON.stringify({ version: 1, active: saved, previous: fallback }));
  const applied = await (await f.request(base, { token })).json();
  assert.deepEqual(applied.active, saved);
  assert.equal((await (await deploy({ rollback: true, revision: pending.revision })).json()).error, "stale_state");
  const restored = await deploy({ rollback: true, revision: applied.revision });
  assert.equal(restored.status, 202);
  assert.equal((await restored.json()).runUrl, "https://github.com/example/site/actions/workflows/deploy.yml");
  assert.equal(f.requests[1].inputs.operation, "rollback");
  assert.equal(f.requests[1].inputs.expected_profile, digest(JSON.stringify([fallback.id, fallback.name, fallback.url, fallback.key])).digest("hex"));
  assert.equal(Object.hasOwn(f.requests[1].inputs, "profile_id"), false);
});
