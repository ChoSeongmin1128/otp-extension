// M4 Pro에서 약 140ms. OWASP의 최소 600,000회보다 높게 잡음.
export const ITERATIONS = 2_000_000;
// NIST SP 800-63B-4의 단일 요소 비밀번호 기준.
export const MIN_PASSWORD = 15;

export const encode = (bytes) => btoa(Array.from(new Uint8Array(bytes), (byte) => String.fromCharCode(byte)).join(""));
export const decode = (text) => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));
export const random = (size) => encode(crypto.getRandomValues(new Uint8Array(size)));

export async function deriveMaterial(password, salt, iterations) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: decode(salt), iterations }, base, 256));
}

export const importKey = (material) => crypto.subtle.importKey("raw", material, "AES-GCM", false, ["encrypt", "decrypt"]);
