import { checkAccount } from "./otp.js";

// OWASP의 최소는 600,000번. 이 값은 M4 Pro에서 약 140ms로, 200ms 안에 반응하는 선에서 올린 것이다.
const ITERATIONS = 2_000_000;
// NIST SP 800-63B-4가 비밀번호 하나로만 지킬 때 정한 최소 길이.
export const MIN_PASSWORD = 15;

// 손으로 옮겨 적을 수 있게 헷갈리는 0, 1, l, o를 뺐다. 32글자 가운데 16개라 80비트다.
const LETTERS = "abcdefghijkmnpqrstuvwxyz23456789";

export const randomPassword = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => LETTERS[byte % LETTERS.length]).join("").replace(/.{4}(?=.)/g, "$&-");

export class BackupError extends Error {}

const encode = (bytes) => btoa(Array.from(new Uint8Array(bytes), (byte) => String.fromCharCode(byte)).join(""));
const decode = (text) => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));
const random = (size) => encode(crypto.getRandomValues(new Uint8Array(size)));

async function cipher(password, { version, salt, iterations, iv }) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: decode(salt), iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const additionalData = new TextEncoder().encode(JSON.stringify([version, salt, iterations]));
  return [{ name: "AES-GCM", iv: decode(iv), additionalData }, key];
}

export async function writeBackup(accounts, password) {
  if ([...password].length < MIN_PASSWORD) throw new BackupError(`비밀번호는 ${MIN_PASSWORD}자 이상이어야 함`);
  const settings = { version: 1, salt: random(16), iterations: ITERATIONS, iv: random(12) };
  const data = await crypto.subtle.encrypt(...(await cipher(password, settings)), new TextEncoder().encode(JSON.stringify(accounts)));
  return JSON.stringify({ kind: "otp-extension", ...settings, data: encode(data) });
}

export async function readBackup(text, password) {
  let file;
  let sealed;
  try {
    file = JSON.parse(text);
    if (file.kind !== "otp-extension" || file.version !== 1) throw new Error();
    // 푸는 데 드는 계산을 파일이 정하지 못하게, 이 판이 적는 값인지 먼저 본다.
    if (file.iterations !== ITERATIONS || decode(file.salt).length !== 16 || decode(file.iv).length !== 12) throw new Error();
    sealed = decode(file.data);
  } catch {
    throw new BackupError("이 확장에서 내보낸 파일이 아님");
  }
  try {
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(...(await cipher(password, file)), sealed))).map(checkAccount);
  } catch {
    throw new BackupError("비밀번호가 맞지 않거나 파일이 깨져 있음");
  }
}
