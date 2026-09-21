/**
 * Local vault encryption.
 *
 * Uses the platform Web Crypto API: PBKDF2 (SHA-256, 210k iterations) to derive a
 * key from a passphrase the user types, and AES-GCM to encrypt fact values. No key
 * is ever hard-coded and no key material leaves the device: the derived key lives
 * only in the service worker's memory for the session.
 */

const PBKDF2_ITERATIONS = 210_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;

export interface EncryptedPayload {
  /** Base64 IV. */
  iv: string;
  /** Base64 ciphertext (includes the GCM tag). */
  data: string;
  /** Algorithm marker so the format can evolve. */
  alg: "AES-GCM/256-PBKDF2-SHA256";
  /** PBKDF2 iteration count used. */
  iterations: number;
}

const ALG = "AES-GCM/256-PBKDF2-SHA256" as const;

function subtle(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle) throw new Error("Web Crypto is not available in this context");
  return c.subtle;
}

export function generateSalt(): Uint8Array {
  const salt = new Uint8Array(SALT_BYTES);
  globalThis.crypto.getRandomValues(salt);
  return salt;
}

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  if (typeof btoa === "function") return btoa(bin);
  return Buffer.from(bytes).toString("base64");
}

export function fromBase64(b64: string): Uint8Array {
  if (typeof atob === "function") {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const buffer = Buffer.from(b64, "base64");
  const out = new Uint8Array(buffer.byteLength);
  out.set(buffer);
  return out;
}

/** Copy bytes into a standalone ArrayBuffer (Web Crypto rejects SharedArrayBuffer views). */
function bufferSource(bytes: Uint8Array): BufferSource {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

/** Derive an AES-GCM key from a passphrase + salt (PBKDF2-SHA256). */
export async function deriveKey(passphrase: string, saltB64: string): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const baseKey = await subtle().importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "PBKDF2", salt: bufferSource(fromBase64(saltB64)), iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptString(plaintext: string, key: CryptoKey): Promise<EncryptedPayload> {
  const iv = new Uint8Array(IV_BYTES);
  globalThis.crypto.getRandomValues(iv);
  const cipher = await subtle().encrypt({ name: "AES-GCM", iv: bufferSource(iv) }, key, new TextEncoder().encode(plaintext));
  return {
    iv: toBase64(iv),
    data: toBase64(new Uint8Array(cipher)),
    alg: ALG,
    iterations: PBKDF2_ITERATIONS,
  };
}

export async function decryptString(payload: EncryptedPayload, key: CryptoKey): Promise<string> {
  const plain = await subtle().decrypt(
    { name: "AES-GCM", iv: bufferSource(fromBase64(payload.iv)) },
    key,
    bufferSource(fromBase64(payload.data)),
  );
  return new TextDecoder().decode(plain);
}

export function serializePayload(payload: EncryptedPayload): string {
  return JSON.stringify(payload);
}

export function parsePayload(serialized: string): EncryptedPayload {
  const parsed = JSON.parse(serialized) as EncryptedPayload;
  if (!parsed || typeof parsed.data !== "string" || typeof parsed.iv !== "string") {
    throw new Error("Stored value is not a valid encrypted payload");
  }
  return parsed;
}

/** Quick strength estimate for the passphrase UI (deterministic). */
export function passphraseStrength(passphrase: string): { score: 0 | 1 | 2 | 3 | 4; label: string; advice: string } {
  let score = 0;
  if (passphrase.length >= 10) score++;
  if (passphrase.length >= 16) score++;
  if (/[A-Z]/.test(passphrase) && /[a-z]/.test(passphrase)) score++;
  if (/\d/.test(passphrase) && /[^A-Za-z0-9]/.test(passphrase)) score++;
  const labels = ["Very weak", "Weak", "Fair", "Strong", "Very strong"] as const;
  const advice =
    score >= 3
      ? "Good. Store it in a password manager — AI Guard cannot recover it."
      : "Use at least 16 characters with mixed case, digits and symbols.";
  return { score: Math.min(4, score) as 0 | 1 | 2 | 3 | 4, label: labels[Math.min(4, score)], advice };
}
