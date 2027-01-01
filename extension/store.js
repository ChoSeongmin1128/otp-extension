import * as vault from "./vault.js";

export { VaultLocked } from "./vault.js";

const HOST = "otp_extension";
const { local } = chrome.storage;
// 크롬은 저장 프로그램의 답을 1MB까지만 받는다. 넘게 저장하면 다시 읽지 못한다. 따옴표가 두 배로 늘 수 있어 반만 쓴다.
const LIMIT = 512 * 1024;

export class StoreError extends Error {}

// 프로필끼리 함께 쓰는 저장 프로그램이 있는 운영체제와, 그 프로그램이 저장하는 곳.
const SHARED = { Mac: "맥의 키체인", Win: "암호화된 파일" }[navigator.platform.slice(0, 3)];
// 확장 폴더가 바뀌어도 권한은 확장을 새로고침해야 늘어난다.
export const needsReload = !chrome.runtime.sendNativeMessage;

function parse(data) {
  try {
    const accounts = data === "" ? [] : JSON.parse(data);
    if (typeof data === "string" && Array.isArray(accounts)) return accounts;
  } catch {}
  throw new StoreError("저장 프로그램이 계정 목록을 반환하지 않음");
}
const missing = (error) => needsReload || [
  "Specified native messaging host not found.",
  "Native messaging host host name is not registered.",
].includes(error.message);

async function send(message) {
  if (needsReload) throw new Error("확장을 새로고침해야 함");
  return chrome.runtime.sendNativeMessage(HOST, message);
}

async function ask(message) {
  const answer = await send(message);
  if (!answer || typeof answer !== "object") throw new StoreError("저장 프로그램의 응답을 읽을 수 없음");
  if (answer.error) throw new StoreError(`${SHARED}에서 계정을 읽거나 저장하지 못함: ${answer.error}`);
  return answer;
}

async function open() {
  const asked = ask({}).catch((error) => ({ failure: error }));
  const { accounts: legacy, shared } = await local.get(["accounts", "shared"]);
  if (shared) return sharedStore(await asked);

  const [record, host] = await Promise.all([vault.readRecord(), asked]);
  if (record?.kind === "shared") {
    const store = sharedStore(host);
    await finishShared();
    return store;
  }
  checkLegacy(legacy);
  const sealed = record?.kind === "legacy" ? undefined : record;
  if (!host.failure) {
    parse(host.data);
    const accounts = sealed ? (await openVault(sealed, legacy)).accounts : legacy ?? [];
    return sharedStore({ data: await moveToShared(host.data, accounts, sealed) });
  }
  if (record?.transferring) throw connectionError(host.failure);

  const unavailable = missing(host.failure) ? null : connectionError(host.failure);
  if (!sealed) {
    if (unavailable) throw unavailable;
    if (legacy?.length) throw new vault.VaultLocked(true);
    return { accounts: [], browserOnly: true, setup: true, save: () => { throw new vault.VaultLocked(true); } };
  }
  const { accounts, key } = await openVault(sealed, legacy);
  return {
    accounts, browserOnly: true, place: ["이 프로필에만 암호화해 저장함", unavailable?.message].filter(Boolean).join(". "),
    save: async (change) => {
      if (unavailable) throw unavailable;
      const next = change(accounts);
      await vault.writeAccounts(next, sealed, key);
      return next;
    },
    confirm: async (_reason, password) => {
      if (!password) throw new StoreError("본인 확인을 하지 못해 내보내지 않음. 보관함 비밀번호가 필요함");
      return (await vault.readAccounts(sealed, password)).accounts;
    },
  };
}

function connectionError(error) {
  return error instanceof StoreError ? error : new StoreError(`저장 프로그램과 연결하지 못함: ${error.message}`);
}

function sharedStore({ data, failure }) {
  if (failure) throw connectionError(failure);
  return {
    accounts: parse(data), place: `프로필끼리 함께 씀(${SHARED})`,
    save: async (change) => parse(await changeShared(data, change)),
    confirm: async (reason) => {
      const { confirmed, error } = (await send({ confirm: reason }).catch(({ message }) => ({ error: message }))) ?? {};
      if (error || (confirmed !== true && confirmed !== "1")) throw new StoreError(`본인 확인을 하지 못해 내보내지 않음${error ? `: ${error}` : ""}`);
      return parse((await ask({})).data);
    },
  };
}

async function openVault(sealed, legacy, password) {
  const opened = await vault.readAccounts(sealed, password, password !== undefined);
  if (!opened) throw new vault.VaultLocked(false, !sealed.transferring && legacy === undefined);
  if (legacy !== undefined) {
    if (JSON.stringify(opened.accounts) !== JSON.stringify(legacy)) throw new StoreError("이관한 계정과 기존 계정이 달라 원본을 남김");
    await local.clear();
  }
  return opened;
}

function checkLegacy(accounts) {
  if (accounts !== undefined && !Array.isArray(accounts)) throw new StoreError("기존 계정 목록을 읽지 못해 원본을 남김");
}

async function moveToShared(data, accounts, sealed) {
  if (accounts.length) {
    await vault.markTransfer(sealed);
    await changeShared(data, (all) => join(all, accounts).accounts);
    ({ data } = await ask({}));
    const stored = parse(data);
    if (!accounts.every((one) => stored.some((other) => isSame(one, other)))) throw new StoreError("옮긴 계정이 맞지 않음");
  }
  // 암호화된 대상이 확인된 뒤에만 원본을 지운다. 중단되면 이 표식으로 정리를 이어 간다.
  await vault.markShared();
  await finishShared();
  return data;
}

async function finishShared() {
  await local.clear();
  await vault.forget();
  await local.set({ shared: true });
}

async function changeShared(previous, change) {
  for (;;) {
    const next = JSON.stringify(change(parse(previous)));
    if (new TextEncoder().encode(next).length > LIMIT) throw new StoreError("계정이 너무 많아 저장하지 않음");
    const { data, changed } = await ask({ previous, next });
    if (!changed) return data;
    ({ data: previous } = await ask({}));
  }
}

// 첫 화면과 가져오기 탭이 함께 저장해도 한쪽이 지워지지 않게 차례로 한다.
const inTurn = (work) => navigator.locks.request("accounts", work);

export const read = () => inTurn(async () => {
  const { accounts, place = "", browserOnly = false, setup = false } = await open();
  return { accounts, place, browserOnly, setup };
});

export const update = (change) => inTurn(async () => (await open()).save(change));

export const unlock = (password, setup = false) => inTurn(async () => {
  const { accounts: legacy, shared } = await local.get(["accounts", "shared"]);
  if (shared) return;
  checkLegacy(legacy);
  const sealed = await vault.readRecord();
  if (sealed?.kind === "shared" || sealed?.kind === "legacy") return;
  if (sealed) {
    await openVault(sealed, legacy, password);
  } else {
    if (!setup) throw new vault.VaultLocked(true);
    await vault.create(legacy ?? [], password);
    if (legacy !== undefined) await local.clear();
  }
});

export const resetVault = (password) => inTurn(async () => {
  const { accounts: legacy, shared } = await local.get(["accounts", "shared"]);
  if (legacy !== undefined || shared) throw new StoreError("옮기는 중이거나 OS에 저장한 계정은 여기에서 지울 수 없음");
  await vault.reset(await vault.readRecord(), password);
});

// 다른 화면이나 프로필에서 이미 지운 계정이면 됐다고 하지 않는다.
export const remove = (id) => update((all) => {
  if (!all.some((one) => one.id === id)) throw new StoreError("그사이 바뀐 계정임. 확장을 다시 열어 확인함");
  return all.filter((one) => one.id !== id);
});

export const confirmOwner = (reason, password) => inTurn(async () => {
  const { confirm } = await open();
  if (!confirm) throw new StoreError("본인 확인을 하지 못해 내보내지 않음");
  return confirm(reason, password);
});

// 앱마다 이름을 다르게 적으므로, 같은 코드가 나오면 같은 계정으로 본다.
const isSame = (a, b) => ["secret", "algorithm", "digits", "period"].every((key) => a[key] === b[key]);

function join(all, added) {
  const accounts = [...all];
  for (const one of added) {
    if (accounts.some((other) => isSame(one, other))) continue;
    accounts.push(accounts.some((other) => other.id === one.id) ? { ...one, id: crypto.randomUUID() } : one);
  }
  return { accounts, count: accounts.length - all.length };
}

export async function add(added) {
  let result;
  await update((all) => {
    result = join(all, added);
    return result.accounts;
  });
  return result;
}
