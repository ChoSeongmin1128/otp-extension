import { decode, deriveMaterial, encode, importKey, ITERATIONS, MIN_PASSWORD, random } from "./seal.js";

const { session } = chrome.storage;
const KIND = "codetap-vault";

export class VaultLocked extends Error {
  constructor(setup = false, canReset = false) {
    super(setup ? "보관함 비밀번호를 먼저 만듦" : "보관함을 먼저 열어야 함");
    this.setup = setup;
    this.canReset = canReset;
  }
}

function database() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("codetap", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("storage");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function record(write) {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = write
        ? db.transaction("storage", "readwrite", { durability: "strict" })
        : db.transaction("storage", "readonly");
      const storage = transaction.objectStore("storage");
      const request = write ? storage.put(write, "accounts") : storage.get("accounts");
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? request.error);
    });
  } finally {
    db.close();
  }
}

export const readRecord = () => record();
export const markShared = () => record({ kind: "shared" });
export const markTransfer = (sealed) => record({ ...sealed, kind: sealed?.kind ?? "legacy", transferring: true });

function cipher({ kind, version, salt, iterations, iv }) {
  const additionalData = new TextEncoder().encode(JSON.stringify([kind, version, salt, iterations]));
  return { name: "AES-GCM", iv: decode(iv), additionalData };
}

async function decrypt(sealed, key) {
  try {
    const bytes = await crypto.subtle.decrypt(cipher(sealed), key, decode(sealed.data));
    const accounts = JSON.parse(new TextDecoder().decode(bytes));
    if (!Array.isArray(accounts)) throw new Error();
    return accounts;
  } catch {
    throw new Error("보관함 비밀번호가 맞지 않거나 보관함을 읽을 수 없음");
  }
}

export async function writeAccounts(accounts, { salt }, key) {
  const settings = { kind: KIND, version: 1, salt, iterations: ITERATIONS, iv: random(12) };
  const data = await crypto.subtle.encrypt(cipher(settings), key, new TextEncoder().encode(JSON.stringify(accounts)));
  await record({ ...settings, data: encode(data) });
}

export async function readAccounts(sealed, password, unlock = false) {
  if (sealed.kind !== KIND || sealed.version !== 1 || sealed.iterations !== ITERATIONS
    || decode(sealed.salt).length !== 16 || decode(sealed.iv).length !== 12) throw new Error("보관함을 읽을 수 없음");

  if (password !== undefined) {
    const material = await deriveMaterial(password, sealed.salt, sealed.iterations);
    try {
      const key = await importKey(material);
      const accounts = await decrypt(sealed, key);
      if (unlock) await remember(sealed.salt, material);
      return { key, accounts };
    } finally {
      material.fill(0);
    }
  }

  const { vaultKey } = await session.get("vaultKey");
  if (vaultKey?.salt !== sealed.salt) return null;
  const key = await importKey(decode(vaultKey.material));
  return { key, accounts: await decrypt(sealed, key) };
}

const remember = (salt, material) => session.set({ vaultKey: { salt, material: encode(material) } });
export const forget = () => session.remove("vaultKey");

export async function create(accounts, password) {
  if ([...password].length < MIN_PASSWORD) throw new Error(`비밀번호는 ${MIN_PASSWORD}자 이상이어야 함`);
  const salt = random(16);
  const material = await deriveMaterial(password, salt, ITERATIONS);
  try {
    const key = await importKey(material);
    await writeAccounts(accounts, { salt }, key);
    const stored = await decrypt(await readRecord(), key);
    if (JSON.stringify(stored) !== JSON.stringify(accounts)) throw new Error("옮긴 계정이 맞지 않음");
    await remember(salt, material);
  } finally {
    material.fill(0);
  }
}

export async function reset(sealed, password) {
  const { vaultKey } = await session.get("vaultKey");
  if (sealed?.kind !== KIND || sealed.transferring || vaultKey?.salt === sealed.salt) {
    throw new Error("보관함 상태가 바뀜. 확장을 다시 열어 확인함");
  }
  await create([], password);
}
