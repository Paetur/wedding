import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { GitHubError, githubClient } from "./github.mjs";
import { RouteError, hasFields, hash, manageProfiles } from "./profiles.mjs";

const oauthCookie = "__Host-rsvp-pages-oauth";
const stateLifetime = 5 * 60_000;
const handoffLifetime = 60_000;
const sessionLifetime = 30 * 60_000;
const maxBodyBytes = 8_192;
const opaquePattern = /^[A-Za-z0-9_-]{43}$/;
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;
const cookieOptions = "Path=/; Secure; HttpOnly; SameSite=Lax";
const opaque = () => randomBytes(32).toString("base64url");
const invalidRequest = () => new RouteError(400, "invalid_request");
const unauthorized = () => new RouteError(401, "unauthorized");

function httpsURL(value, originOnly = false) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || (originOnly && url.pathname !== "/")) {
    throw new Error("The website and service URLs must be HTTPS URLs.");
  }
  return url;
}

export function configFromEnvironment(env) {
  const setting = (name, pattern, fallback = "") => {
    const value = env[`RSVP_PAGES_${name}`] || fallback;
    if (!pattern.test(value)) throw new Error(`Missing or invalid RSVP_PAGES_${name}.`);
    return value;
  };
  const site = httpsURL(setting("SITE_URL", /^https:\/\/\S+$/));
  const service = httpsURL(setting("MANAGEMENT_URL", /^https:\/\/\S+$/), true);
  return {
    siteUrl: site.href,
    siteOrigin: site.origin,
    serviceOrigin: service.origin,
    callbackUrl: new URL("/auth/github/callback", service).href,
    repository: setting("GITHUB_REPOSITORY", /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/),
    repositoryId: setting("GITHUB_REPOSITORY_ID", /^[1-9][0-9]{0,15}$/),
    clientId: setting("GITHUB_CLIENT_ID", /^[A-Za-z0-9_]{4,120}$/),
    clientSecret: setting("GITHUB_CLIENT_SECRET", /^[A-Za-z0-9_-]{16,256}$/),
    allowedUserIds: new Set(setting("GITHUB_OWNER_IDS", /^[1-9][0-9]{0,15}(?:,[1-9][0-9]{0,15}){0,31}$/).split(",")),
    workflow: setting("GITHUB_WORKFLOW", /^(?:[A-Za-z0-9_-]{1,80}\.ya?ml|[1-9][0-9]{0,15})$/, "deploy.yml"),
    ref: setting("GITHUB_REF", /^[A-Za-z0-9][A-Za-z0-9_/.-]{0,119}$/, "main"),
    port: Number(setting("PORT", /^[1-9][0-9]{0,4}$/, "8788")),
    host: setting("HOST", /^(?:localhost|[0-9]{1,3}(?:\.[0-9]{1,3}){3}|::|::1)$/, "127.0.0.1"),
  };
}

function temporaryRecords(now, lifetime, limit) {
  const entries = new Map();
  return {
    get(key) {
      const record = entries.get(key);
      if (record && record.expires > now()) return record;
      entries.delete(key);
      return null;
    },
    delete(key) { entries.delete(key); },
    add(key, value) {
      const time = now();
      for (const [entryKey, record] of entries) if (record.expires <= time) entries.delete(entryKey);
      if (entries.size >= limit) throw new RouteError(503, "github_unavailable");
      const expires = time + lifetime;
      entries.set(key, { ...value, expires });
      return expires;
    },
  };
}

function redirect(response, location) {
  response.writeHead(303, { location });
  response.end();
}

function json(response, status, data) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(data));
}

async function body(request) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") throw invalidRequest();
  if (Number(request.headers["content-length"]) > maxBodyBytes) throw invalidRequest();
  const parts = [];
  let size = 0;
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    size += part.length;
    if (size > maxBodyBytes) throw invalidRequest();
    parts.push(part);
  }
  try { return JSON.parse(Buffer.concat(parts).toString("utf8")); }
  catch { throw invalidRequest(); }
}

function applyOrigin(request, response, { siteOrigin, serviceOrigin }) {
  const origin = request.headers.origin;
  if (origin !== siteOrigin && !(origin === undefined && siteOrigin === serviceOrigin && request.method === "GET")) {
    throw new RouteError(403, "forbidden");
  }
  response.setHeader("vary", "Origin, Access-Control-Request-Method, Access-Control-Request-Headers");
  response.setHeader("access-control-allow-origin", siteOrigin);
  if (request.method === "OPTIONS") {
    const method = request.headers["access-control-request-method"];
    const headers = request.headers["access-control-request-headers"]?.toLowerCase().split(",").map((name) => name.trim()) || [];
    if (!["GET", "POST", "PUT", "DELETE"].includes(method) || headers.some((name) => !["authorization", "content-type"].includes(name))) {
      throw new RouteError(403, "forbidden");
    }
    response.setHeader("access-control-allow-methods", "GET, POST, PUT, DELETE");
    response.setHeader("access-control-allow-headers", "Authorization, Content-Type");
    response.setHeader("access-control-max-age", "600");
    response.writeHead(204).end();
  }
}

export function createPagesManager(config, { fetcher = fetch, now = Date.now } = {}) {
  const github = githubClient(config, fetcher);
  const profiles = manageProfiles(github);
  const states = temporaryRecords(now, stateLifetime, 256);
  const handoffs = temporaryRecords(now, handoffLifetime, 128);
  const sessions = temporaryRecords(now, sessionLifetime, 128);

  function startSignIn(requestUrl, response) {
    const challenge = requestUrl.searchParams.get("challenge") || "";
    if (!opaquePattern.test(challenge)) throw invalidRequest();
    const state = opaque();
    const verifier = opaque();
    states.add(state, { verifier, challenge });
    response.setHeader("set-cookie", `${oauthCookie}=${state}; Max-Age=${stateLifetime / 1000}; ${cookieOptions}`);
    redirect(response, github.authorizationLocation(state, hash(verifier)));
  }

  async function finishSignIn(request, requestUrl, response) {
    const target = new URL(config.siteUrl);
    const state = requestUrl.searchParams.get("state") || "";
    const githubCode = requestUrl.searchParams.get("code") || "";
    const stateCookie = request.headers.cookie?.split(";").map((part) => part.trim())
      .find((part) => part.startsWith(`${oauthCookie}=`))?.slice(oauthCookie.length + 1);
    try {
      const transaction = opaquePattern.test(state) && stateCookie === state && states.get(state);
      if (!transaction) throw unauthorized();
      states.delete(state);
      response.setHeader("set-cookie", `${oauthCookie}=; Max-Age=0; ${cookieOptions}`);
      if (!/^[A-Za-z0-9_-]{4,256}$/.test(githubCode)) throw unauthorized();
      const auth = await github.signIn(githubCode, transaction.verifier);
      if (!config.allowedUserIds.has(auth.account.id) || !(await github.isRepositoryAdmin(auth))) throw unauthorized();
      const code = opaque();
      handoffs.add(hash(code), { auth, challenge: transaction.challenge });
      target.hash = `code=${code}`;
    } catch { target.hash = "error=sign_in_failed"; }
    redirect(response, target.href);
  }

  async function sessionExchange(request, response) {
    const input = await body(request);
    if (!hasFields(input, "code,verifier") || typeof input.code !== "string" || !opaquePattern.test(input.code) ||
        typeof input.verifier !== "string" || !verifierPattern.test(input.verifier)) throw invalidRequest();
    const key = hash(input.code);
    const handoff = handoffs.get(key);
    if (!handoff || hash(input.verifier) !== handoff.challenge) throw new RouteError(401, "sign_in_expired");
    const token = opaque();
    const expiresAt = new Date(sessions.add(hash(token), { auth: handoff.auth })).toISOString();
    handoffs.delete(key);
    json(response, 200, { token, expiresAt, account: { login: handoff.auth.account.login } });
  }

  async function handle(request, response) {
    response.setHeader("cache-control", "no-store");
    response.setHeader("referrer-policy", "no-referrer");
    response.setHeader("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
    response.setHeader("x-content-type-options", "nosniff");

    const requestUrl = new URL(request.url, config.serviceOrigin);
    const { pathname } = requestUrl;
    const { method } = request;
    if (method === "GET" && pathname === "/auth/github") return startSignIn(requestUrl, response);
    if (method === "GET" && pathname === "/auth/github/callback") return finishSignIn(request, requestUrl, response);

    const profileRoute = pathname.match(/^\/api\/profiles(?:\/([a-z0-9][a-z0-9-]{0,63}))?$/);
    const apiRoute = profileRoute || ["/auth/session", "/auth/logout", "/api/deploy"].includes(pathname);
    if (!apiRoute) throw new RouteError(404, "invalid_request");
    applyOrigin(request, response, config);
    if (method === "OPTIONS") return;
    if (method === "POST" && pathname === "/auth/session") return sessionExchange(request, response);
    const token = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (!token) throw unauthorized();
    const key = hash(token);
    const session = sessions.get(key);
    if (!session) throw unauthorized();
    if (method === "POST" && pathname === "/auth/logout") {
      sessions.delete(key);
      return response.writeHead(204).end();
    }
    if (!(await github.isRepositoryAdmin(session.auth))) {
      sessions.delete(key);
      throw unauthorized();
    }
    if (profileRoute) {
      const id = profileRoute[1];
      if (!id && method === "GET") return json(response, 200, await profiles.list(session.auth));
      if ((!id && method === "POST") || (id && ["PUT", "DELETE"].includes(method))) {
        const input = await body(request);
        return json(response, 200, await profiles.write(session.auth, method, id, input));
      }
    }
    if (method === "POST" && pathname === "/api/deploy") return json(response, 202, await profiles.deploy(session.auth, await body(request)));
    throw new RouteError(405, "invalid_request");
  }

  return createServer({ requestTimeout: 20_000, headersTimeout: 10_000 }, (request, response) => {
    handle(request, response).catch((error) => {
      if (response.headersSent || response.destroyed) return response.end();
      if (error instanceof RouteError) return json(response, error.status, { error: error.message });
      if (!(error instanceof GitHubError)) process.stderr.write("RSVP Pages manager request failed.\n");
      return json(response, 503, { error: "github_unavailable" });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let config;
  try {
    config = configFromEnvironment(process.env);
    if (config.port > 65535) throw new Error("Invalid RSVP_PAGES_PORT.");
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
  createPagesManager(config).listen(config.port, config.host, () => process.stdout.write("RSVP Pages manager is ready.\n"));
}
