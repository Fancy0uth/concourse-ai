import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import * as oidc from 'openid-client';
import { project } from '../../scripts/runtime.mjs';
import { check, digest, token, uuid } from './base.mjs';

// Trust the deployment's issuer and immutable subject mapping only.
// Email, preferred_username, groups and user-provided account IDs never grant access.
export function identityProvider(value, { origin, sandbox = false }) {
  const { issuer, clientId, clientSecret, bindings, requireSso = false } = value;
  const url = new URL(issuer);
  const test =
    sandbox &&
    new URL(origin).hostname === '127.0.0.1' &&
    url.hostname === '127.0.0.1' &&
    url.protocol === 'http:';
  check(test || (url.protocol === 'https:' && origin.startsWith('https://')), 400);
  check(
    !url.search && !url.username && !url.password && !url.hash && url.href.replace(/\/$/, '') === issuer,
    400
  );
  check(typeof clientId === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(clientId), 400);
  check(typeof clientSecret === 'string' && clientSecret.length >= 24 && clientSecret.length <= 512, 400);
  check(
    typeof requireSso === 'boolean' &&
      Array.isArray(bindings) &&
      bindings.length > 0 &&
      bindings.length <= 10000,
    400
  );
  const mapping = new Map(),
    actors = new Set();
  for (const link of bindings) {
    const actor = uuid(link.actor);
    const sub = link.subject;
    check(
      typeof sub === 'string' && /^[\x21-\x7e]{1,255}$/.test(sub) && !mapping.has(sub) && !actors.has(actor),
      400
    );
    actors.add(actor);
    mapping.set(sub, actor);
  }
  const scope = digest(
    JSON.stringify([
      issuer,
      clientId,
      requireSso,
      [...mapping.entries()].sort(([a], [b]) => a.localeCompare(b)),
    ])
  );
  const redirect = origin + '/api/workspace/sso/return';
  let provider;
  async function configuration() {
    const config = await oidc.discovery(
      url,
      clientId,
      { client_secret: clientSecret, id_token_signed_response_alg: 'RS256' },
      oidc.ClientSecretBasic(clientSecret),
      { timeout: 7, execute: test ? [oidc.allowInsecureRequests] : [] }
    );
    const meta = config.serverMetadata();
    for (const endpoint of [meta.authorization_endpoint, meta.token_endpoint, meta.jwks_uri]) {
      const target = new URL(endpoint);
      check(target.origin === url.origin && !target.username && !target.password && !target.hash, 503);
    }
    check(meta.issuer === issuer && meta.code_challenge_methods_supported?.includes('S256'), 503);
    oidc.enableNonRepudiationChecks(config);
    return config;
  }
  const pending = new Map();
  function expire() {
    for (const [key, item] of pending) if (item.expiry <= Date.now()) pending.delete(key);
  }
  async function begin(next) {
    expire();
    check(pending.size < 512, 429);
    provider ??= configuration().catch(() => {
      provider = undefined;
      throw Error('Identity provider unavailable');
    });
    const config = await provider;
    const id = token();
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState(),
      nonce = oidc.randomNonce();
    const challenge = await oidc.calculatePKCECodeChallenge(verifier);
    const authorization = oidc.buildAuthorizationUrl(config, {
      scope: 'openid',
      response_type: 'code',
      redirect_uri: redirect,
      state,
      nonce,
      prompt: 'login',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    check(pending.size < 512, 429);
    pending.set(digest(id), { config, expiry: Date.now() + 240000, verifier, state, nonce, next });
    return { id, url: authorization.href };
  }
  async function end(id, requestUrl) {
    const key = digest(id);
    const flow = pending.get(key);
    pending.delete(key);
    check(flow && flow.expiry > Date.now(), 401);
    const current = new URL(origin + requestUrl);
    check(
      current.origin + current.pathname === redirect &&
        !current.hash &&
        current.searchParams.getAll('state').length === 1 &&
        current.searchParams.getAll('code').length === 1,
      401
    );
    const tokens = await oidc.authorizationCodeGrant(flow.config, current, {
      pkceCodeVerifier: flow.verifier,
      expectedState: flow.state,
      expectedNonce: flow.nonce,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    check(claims?.iss === issuer && (!claims.azp || claims.azp === clientId), 401);
    const actor = mapping.get(claims.sub);
    check(actor, 403);
    return { actor, next: flow.next };
  }
  return {
    begin,
    end,
    scope,
    linked: (actor) => actors.has(actor),
    required: (actor) => requireSso && actors.has(actor),
  };
}

export function readOidc(file, env) {
  if (!file) return;
  try {
    check(isAbsolute(file), 400);
    const actual = realpathSync(file);
    const path = relative(realpathSync(project), actual);
    check(
      (path.startsWith('..' + sep) || isAbsolute(path)) &&
        statSync(actual).isFile() &&
        statSync(actual).size <= 2097152
    );
    return identityProvider(JSON.parse(readFileSync(actual, 'utf8').replace(/^\uFEFF/, '')), env);
  } catch {
    throw Error('请检查项目外的 OpenID Connect 配置、回调域名和账号绑定。');
  }
}
