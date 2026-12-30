const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (b: Uint8Array) => btoa(Array.from(b, (x) => String.fromCharCode(x)).join(""));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const randomToken = () => b64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
export async function sha256(s: string) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));
  return Array.from(h, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** AES-256-GCM. The record id is bound in, so an encrypted value can't be moved to another record. */
export class Vault {
  private constructor(private key: CryptoKey) {}
  static async open(base64Key: string) {
    const raw = unb64(base64Key);
    if (raw.length !== 32) throw new Error("DATA_KEY must be 32 bytes, base64 encoded");
    return new Vault(await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]));
  }
  async seal(data: Uint8Array, bind: string): Promise<Uint8Array> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(bind) }, this.key, data as BufferSource));
    const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12); return out;
  }
  async open(data: Uint8Array, bind: string): Promise<Uint8Array> {
    const d = new Uint8Array(data);
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: d.slice(0, 12), additionalData: enc.encode(bind) }, this.key, d.slice(12)));
  }
  async sealText(s: string, bind: string) { return b64(await this.seal(enc.encode(s), bind)); }
  async openText(s: string, bind: string) { return dec.decode(await this.open(unb64(s), bind)); }
}
