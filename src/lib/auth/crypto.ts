import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, keylen: number, opts: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;

/** scrypt parameters (N=2^15, r=8, p=1): about 32 MB and tens of milliseconds per hash. */
const N = 2 ** 15;
const PARAMS = { N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEYLEN = 64;

/** Password hash as `scrypt$N$salt$hash` (base64), so parameters can be raised later without breaking old hashes. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password.normalize("NFKC"), salt, KEYLEN, PARAMS);
  return `scrypt$${N}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored) {
    // Spend comparable time when there is no password, so timing does not reveal which accounts exist.
    await scrypt(password, randomBytes(16), KEYLEN, PARAMS);
    return false;
  }
  const [scheme, n, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const actual = await scrypt(password.normalize("NFKC"), Buffer.from(salt, "base64"), expected.length, { ...PARAMS, N: Number(n) });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** A random, URL-safe token. Only its SHA-256 is ever stored. */
export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newId = (prefix: string) => `${prefix}_${randomBytes(12).toString("base64url")}`;

// ---------- secrets at rest (agent API keys) ----------

function secretKey(): Buffer {
  const raw = process.env.SOLACE_SECRET_KEY?.trim();
  if (raw) return createHash("sha256").update(raw).digest();
  if (process.env.NODE_ENV === "production") {
    throw new Error("SOLACE_SECRET_KEY is not set, so agent credentials cannot be stored securely.");
  }
  // Development and tests only: a fixed key, never used when SOLACE_SECRET_KEY is configured.
  return createHash("sha256").update("solace-development-only-secret").digest();
}

/** AES-256-GCM, stored as `v1.iv.tag.ciphertext` (base64url). */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", secretKey(), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), enc.toString("base64url")].join(".");
}

export function decryptSecret(stored: string): string {
  const [v, iv, tag, enc] = stored.split(".");
  if (v !== "v1" || !iv || !tag || !enc) throw new Error("Unrecognised secret format.");
  const d = createDecipheriv("aes-256-gcm", secretKey(), Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(enc, "base64url")), d.final()]).toString("utf8");
}
