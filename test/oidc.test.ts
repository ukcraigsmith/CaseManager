import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, expect, it } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { openId } from "../src/server/oidc";

// A stand-in identity provider, so the real sign-in code runs end to end.
let server: Server, issuer: string, claims: Record<string, unknown>, lastForm: URLSearchParams;
const { publicKey, privateKey } = await generateKeyPair("RS256");
beforeAll(async () => {
  server = createServer(async (req, res) => {
    const json = (x: unknown) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(x)); };
    if (req.url!.includes("openid-configuration")) return json({ issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token", jwks_uri: issuer + "/keys" });
    if (req.url === "/keys") return json({ keys: [{ ...(await exportJWK(publicKey)), kid: "1", alg: "RS256" }] });
    let b = ""; for await (const c of req) b += c; lastForm = new URLSearchParams(b);
    json({ id_token: await new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "1" }).setIssuer(issuer).setAudience("app").setExpirationTime("5m").sign(privateKey) });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  issuer = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => { server.close(); });
const go = async (over: Record<string, unknown> = {}, tamper = false) => {
  const o = await openId({ issuer, clientId: "app", clientSecret: "s", redirectUri: "http://app/auth/callback", cookieKey: new Uint8Array(32).fill(1), requireMfa: true });
  const s = await o.start(), u = new URL(s.url).searchParams;
  claims = { email: "dana@opae.example", nonce: u.get("nonce"), amr: ["pwd", "mfa"], ...over };
  return o.finish(new URL(`http://app/auth/callback?code=c&state=${tamper ? "other" : u.get("state")}`), s.state);
};
it("signs in with PKCE", async () => { expect(await go()).toBe("dana@opae.example"); expect(lastForm.get("code_verifier")).toBeTruthy(); });
it("refuses a sign-in without a second factor", () => expect(go({ amr: ["pwd"] })).rejects.toThrow(/second factor/));
it("refuses a replayed or swapped sign-in", async () => { await expect(go({ nonce: "old" })).rejects.toThrow(/nonce/); await expect(go({}, true)).rejects.toThrow(/state/); });
