import { createRemoteJWKSet, jwtVerify, SignJWT } from "jose";
import { randomToken } from "./crypto";

export interface OidcConfig { issuer: string; clientId: string; clientSecret: string; redirectUri: string; cookieKey: Uint8Array; requireMfa: boolean }
const b64url = (b: ArrayBuffer) => Buffer.from(b).toString("base64url");

/** OpenID Connect sign-in (authorization code with PKCE), for Microsoft Entra ID or any standard provider. */
export async function openId(o: OidcConfig) {
  const r = await fetch(o.issuer.replace(/\/$/, "") + "/.well-known/openid-configuration");
  if (!r.ok) throw new Error("Could not read the identity provider's configuration");
  const meta: any = await r.json();
  const keys = createRemoteJWKSet(new URL(meta.jwks_uri));
  return {
    async start() {
      const state = randomToken(), nonce = randomToken(), verifier = randomToken();
      const u = new URL(meta.authorization_endpoint);
      u.search = new URLSearchParams({ client_id: o.clientId, response_type: "code", redirect_uri: o.redirectUri, scope: "openid email profile", state, nonce, code_challenge_method: "S256",
        code_challenge: b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))) }).toString();
      return { url: u.toString(), state: await new SignJWT({ state, nonce, verifier }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("10m").sign(o.cookieKey) };
    },
    async finish(url: URL, cookie: string) {
      const { payload: s } = await jwtVerify(cookie, o.cookieKey, { algorithms: ["HS256"] });
      const code = url.searchParams.get("code");
      if (!code || url.searchParams.get("state") !== s.state) throw new Error("state mismatch");
      const t = await fetch(meta.token_endpoint, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: o.redirectUri, client_id: o.clientId, client_secret: o.clientSecret, code_verifier: s.verifier as string }) });
      if (!t.ok) throw new Error("token exchange refused");
      const { payload: p } = await jwtVerify(((await t.json()) as any).id_token, keys, { issuer: meta.issuer, audience: o.clientId });
      if (p.nonce !== s.nonce) throw new Error("nonce mismatch");
      if (p.email_verified === false) throw new Error("email not verified");
      if (o.requireMfa && !(Array.isArray(p.amr) && p.amr.includes("mfa"))) throw new Error("no second factor");
      if (typeof p.email !== "string") throw new Error("no email in token");
      return p.email;
    },
  };
}
