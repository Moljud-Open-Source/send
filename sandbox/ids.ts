// Random ids and tokens, and the hash used to name things without keeping them.
// Sessions and API tokens live in Chancela: nothing here is a stored secret.

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(length));
}

const hex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** A short id for a message, a template or a binding: the prefix and 20 hex characters. */
export function randomId(prefix: string): string {
  return prefix + hex(randomBytes(10));
}

/** 32 random bytes as base64url: 43 characters. */
export function randomToken(): string {
  let text = "";
  for (const byte of randomBytes(32)) text += String.fromCharCode(byte);
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Compares in time that depends only on the lengths, never on where the texts differ. */
export function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return diff === 0;
}

/** SHA-256 of a text or of bytes, in hex. */
export async function sha256(data: string | Uint8Array<ArrayBuffer>): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", typeof data === "string" ? new TextEncoder().encode(data) : data)));
}
