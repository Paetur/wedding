const authorizeUrl = "https://github.com/login/oauth/authorize";
const exchangeUrl = "https://github.com/login/oauth/access_token";
const apiOrigin = "https://api.github.com";

export class GitHubError extends Error {
  constructor(status) {
    super("GitHub request failed");
    this.status = status;
  }
}

export function githubClient(config, fetcher) {
  const repoPath = `/repos/${config.repository}`;
  const workflow = encodeURIComponent(config.workflow);
  const workflowPath = `${repoPath}/actions/workflows/${workflow}`;
  const actionsUrl = `https://github.com/${config.repository}/actions`;

  async function request(url, headers, method = "GET", body) {
    let response;
    try {
      response = await fetcher(url, {
        method, headers, body, redirect: "error", signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new GitHubError(503);
    }
    if (response.status === 204) return null;
    if (!response.ok) {
      await response.body?.cancel();
      throw new GitHubError(response.status);
    }
    try {
      const body = await response.text();
      return body ? JSON.parse(body) : null;
    }
    catch { throw new GitHubError(502); }
  }

  function api(path, token, method, body) {
    return request(`${apiOrigin}${path}`, {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "RSVP-Manager-Pages",
    }, method, body === undefined ? undefined : JSON.stringify(body));
  }

  async function variable(name, token) {
    try {
      const result = await api(`${repoPath}/actions/variables/${name}`, token);
      if (result?.name !== name || typeof result.value !== "string") throw new GitHubError(502);
      return result.value;
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return null;
      throw error;
    }
  }

  return {
    authorizationLocation(state, challenge) {
      const query = new URLSearchParams({
        client_id: config.clientId, state, redirect_uri: config.callbackUrl,
        code_challenge: challenge, code_challenge_method: "S256", allow_signup: "false", scope: "offline_access",
      });
      return `${authorizeUrl}?${query}`;
    },
    async signIn(code, verifier) {
      const result = await request(exchangeUrl, {
        accept: "application/json", "content-type": "application/x-www-form-urlencoded",
      }, "POST", new URLSearchParams({
        client_id: config.clientId, client_secret: config.clientSecret, code,
        redirect_uri: config.callbackUrl, code_verifier: verifier,
        repository_id: config.repositoryId,
      }));
      const token = result?.access_token;
      if (typeof token !== "string" || !/^ghu_[A-Za-z0-9_]{12,4096}$/.test(token)) throw new GitHubError(401);
      const [user, repository] = await Promise.all([api("/user", token), api(repoPath, token)]);
      if (String(repository?.id) !== config.repositoryId || repository.default_branch !== config.ref) throw new GitHubError(401);
      if (!Number.isSafeInteger(user?.id) || typeof user.login !== "string" || !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(user.login)) {
        throw new GitHubError(401);
      }
      return { token, account: { id: String(user.id), login: user.login } };
    },
    async isRepositoryAdmin(session) {
      try {
        const result = await api(`${repoPath}/collaborators/${session.account.login}/permission`, session.token);
        return result?.permission === "admin" && String(result.user?.id) === session.account.id;
      } catch (error) {
        if (error instanceof GitHubError && [401, 403, 404].includes(error.status)) return false;
        throw error;
      }
    },
    variable,
    async writeVariable(name, value, exists, token) {
      const route = `${repoPath}/actions/variables`;
      try {
        await api(exists ? `${route}/${name}` : route, token, exists ? "PATCH" : "POST", { name, value });
      } catch (error) {
        if (error instanceof GitHubError && !exists && error.status === 409) return false;
        throw error;
      }
      return true;
    },
    async deploy(inputs, token) {
      const result = await api(`${workflowPath}/dispatches`, token, "POST", {
        ref: config.ref, inputs, return_run_details: true,
      });
      const runId = result?.workflow_run_id;
      return Number.isSafeInteger(runId) && runId > 0 ? `${actionsUrl}/runs/${runId}` : `${actionsUrl}/workflows/${workflow}`;
    },
  };
}
