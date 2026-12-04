import { createHash, randomUUID } from "node:crypto";

const registryName = "RSVP_BACKEND_PROFILES";
const activationName = "RSVP_BACKEND_ACTIVATION";
const maxRegistrySize = 45_000;
const maxProfiles = 32;
const fallbackId = "deployed";
const fallbackName = "Deployed configuration";

export class RouteError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

const invalidInput = () => new RouteError(400, "invalid_request");
const unavailable = () => new RouteError(503, "github_unavailable");

export const validProfileId = (value) => typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export const hasFields = (value, fields) => isObject(value) && Object.keys(value).sort().join(",") === fields;

export function hash(value) {
  return createHash("sha256").update(value).digest("base64url");
}

function hashProfile({ id, name, url, key }) {
  return createHash("sha256").update(JSON.stringify([id, name, url, key])).digest("hex");
}

function publicBrowserKey(key) {
  if (typeof key !== "string" || key.length > 4096) return false;
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return true;
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key)) return false;
  try { return JSON.parse(Buffer.from(key.split(".")[1], "base64url"))?.role === "anon"; }
  catch { return false; }
}

function profileFields({ name, url, key }, allowEmpty = false) {
  const label = typeof name === "string" ? name.trim().normalize() : "";
  if (!label || label.length > 80 || /[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(label)) throw invalidInput();
  if (allowEmpty && url === "" && key === "") return { name: label, url, key };
  if (typeof url !== "string" || url.length > 512 || !/^https:\/\/[^/?#\\\s@]+\/?$/.test(url) || !publicBrowserKey(key)) {
    throw invalidInput();
  }
  let endpoint;
  try { endpoint = new URL(url); }
  catch { throw invalidInput(); }
  // A Pages profile must name a public HTTPS endpoint suitable for external visitors.
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/i.test(endpoint.hostname) ||
      /(?:^|\.)(?:local|localhost|internal)$/i.test(endpoint.hostname)) throw invalidInput();
  return { name: label, url: endpoint.origin, key };
}

function storedProfile(profile, allowFallback = false) {
  if (!hasFields(profile, "id,key,name,url") || !validProfileId(profile.id) || (profile.id === fallbackId && !allowFallback)) {
    throw invalidInput();
  }
  return { id: profile.id, ...profileFields(profile, allowFallback && profile.id === fallbackId) };
}

function duplicates(profiles, profile, id) {
  return profiles.some((item) => item.id !== id && (item.url === profile.url || item.name.toLowerCase() === profile.name.toLowerCase()));
}

function readRegistry(value) {
  if (value === null) return [];
  if (Buffer.byteLength(value) > maxRegistrySize) throw unavailable();
  const state = JSON.parse(value);
  if (!hasFields(state, "profiles,version") || state.version !== 1 || !Array.isArray(state.profiles) || state.profiles.length > maxProfiles) {
    throw unavailable();
  }
  const profiles = [];
  for (const entry of state.profiles) {
    const profile = storedProfile(entry);
    if (profiles.some((current) => current.id === profile.id) || duplicates(profiles, profile)) throw unavailable();
    profiles.push(profile);
  }
  return profiles;
}

function readActivation(value) {
  const state = value === null ? { version: 1, active: null, previous: null } : JSON.parse(value);
  if ((!hasFields(state, "active,previous,version") && !hasFields(state, "active,pending,previous,version")) || state.version !== 1) {
    throw unavailable();
  }
  const { active, previous, pending = null } = state;
  const saved = {
    active: active === null ? null : storedProfile(active, true),
    previous: previous === null ? null : storedProfile(previous, true),
    pending: null,
  };
  if (pending !== null) {
    if (!hasFields(pending, "marker,profile,releaseTag") || typeof pending.marker !== "string" || !/^[a-f0-9]{32}$/.test(pending.marker) ||
        typeof pending.releaseTag !== "string" || !/^v\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/.test(pending.releaseTag)) {
      throw unavailable();
    }
    saved.pending = { profile: storedProfile(pending.profile, true), releaseTag: pending.releaseTag };
  }
  return saved;
}

export function manageProfiles(github) {
  // GitHub Actions owns activation. Serialize registry edits in this service instance.
  let lastWrite = Promise.resolve();
  function serialize(work) {
    const next = lastWrite.then(work);
    lastWrite = next.catch(() => {});
    return next;
  }

  async function read({ token, account }) {
    const [registry, activation] = await Promise.all([github.variable(registryName, token), github.variable(activationName, token)]);
    let profiles, state;
    try {
      profiles = readRegistry(registry);
      state = readActivation(activation);
      if (!state.active) {
        const [url, key] = await Promise.all([
          github.variable("RSVP_SUPABASE_URL", token), github.variable("RSVP_PUBLISHABLE_KEY", token),
        ]);
        if (url || key) state.active = storedProfile({ id: fallbackId, name: fallbackName, url, key }, true);
      }
    } catch { throw unavailable(); }
    const revision = hash(JSON.stringify([registry, activation, state.active]));
    return { registryExists: registry !== null, view: { profiles, ...state, revision, account: { login: account.login } } };
  }

  function requireCurrent(revision, view) {
    if (typeof revision !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(revision)) throw invalidInput();
    if (revision !== view.revision) throw new RouteError(409, "stale_state");
  }

  return {
    async list(session) { return (await read(session)).view; },
    write(session, method, id, input) {
      return serialize(async () => {
        const remove = method === "DELETE";
        if (!hasFields(input, remove ? "revision" : "profile,revision") ||
            (!remove && !hasFields(input.profile, "key,name,url"))) throw invalidInput();
        const { registryExists, view } = await read(session);
        requireCurrent(input.revision, view);
        const profiles = view.profiles;
        const index = profiles.findIndex((profile) => profile.id === id);
        if (method !== "POST" && index < 0) throw new RouteError(404, "profile_not_found");
        if (remove) profiles.splice(index, 1);
        else {
          const profile = profileFields(input.profile);
          if (duplicates(profiles, profile, id)) throw new RouteError(409, "duplicate_profile");
          if (index < 0) profiles.push({ id: randomUUID(), ...profile });
          else profiles[index] = { id, ...profile };
        }
        const contents = JSON.stringify({ version: 1, profiles });
        if (profiles.length > maxProfiles || Buffer.byteLength(contents) > maxRegistrySize) throw new RouteError(409, "registry_full");
        if (!(await github.writeVariable(registryName, contents, registryExists, session.token))) throw new RouteError(409, "stale_state");
        return (await read(session)).view;
      });
    },
    deploy(session, input) {
      return serialize(async () => {
        const rollback = hasFields(input, "revision,rollback") && input.rollback === true;
        if (!rollback && (!hasFields(input, "profileId,revision") || !validProfileId(input.profileId))) throw invalidInput();
        const { view } = await read(session);
        requireCurrent(input.revision, view);
        if (view.pending) throw new RouteError(409, "deployment_pending");
        const profile = rollback ? view.previous : view.profiles.find((item) => item.id === input.profileId);
        if (!profile) throw new RouteError(404, rollback ? "no_previous" : "profile_not_found");
        const fingerprint = hashProfile(profile);
        if (view.active && hashProfile(view.active) === fingerprint) throw new RouteError(409, "already_active");
        const effectiveActive = view.active || { id: fallbackId, name: fallbackName, url: "", key: "" };
        const inputs = {
          operation: rollback ? "rollback" : "switch",
          expected_profile: fingerprint,
          expected_active: hashProfile(effectiveActive),
        };
        if (!rollback) inputs.profile_id = profile.id;
        return { runUrl: await github.deploy(inputs, session.token) };
      });
    },
  };
}
