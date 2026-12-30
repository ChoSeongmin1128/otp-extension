const HOST = "otp_extension";
const { local } = chrome.storage;
// 크롬은 저장 프로그램의 답을 1MB까지만 받는다. 넘게 저장하면 다시 읽지 못한다. 따옴표가 두 배로 늘 수 있어 반만 쓴다.
const LIMIT = 512 * 1024;

export class StoreError extends Error {}

// 프로필끼리 함께 쓰는 저장 프로그램이 있는 운영체제와, 그 프로그램이 저장하는 곳.
const SHARED = { Mac: "맥의 키체인", Win: "암호화된 파일" }[navigator.platform.slice(0, 3)];
// 확장 폴더가 바뀌어도 권한은 확장을 새로고침해야 늘어난다.
export const needsReload = !chrome.runtime.sendNativeMessage;

const parse = (data) => (data ? JSON.parse(data) : []);

async function send(message) {
  if (needsReload) throw new Error("확장을 새로고침해야 함");
  return chrome.runtime.sendNativeMessage(HOST, message);
}

async function ask(message) {
  const answer = await send(message);
  if (answer.error) throw new StoreError(`${SHARED}에서 계정을 읽거나 저장하지 못함: ${answer.error}`);
  return answer;
}

// 저장 프로그램이 있으면 프로필끼리 함께 쓰는 곳을, 없으면 이 브라우저의 저장소를 쓴다.
// 한 번 함께 쓰는 곳으로 옮긴 뒤에는 돌아가지 않는다. 돌아가면 프로필마다 계정이 달라진다.
async function open() {
  // 저장 프로그램이 켜지는 동안 기다리지 않게 함께 부른다.
  const asked = ask({}).then((answer) => () => answer.data, (error) => () => { throw error; });
  const { accounts = [], shared = false } = await local.get(["accounts", "shared"]);
  let data;
  try {
    data = (await asked)();
    if (!shared) data = await moveToShared(data, accounts);
  } catch (error) {
    const failed = error instanceof StoreError;
    const problem = failed ? error.message : `저장 프로그램과 연결하지 못함: ${error.message}`;
    if (shared) throw new StoreError(problem);
    // 프로그램이 있는데 실패했으면 보여 주기만 한다. 여기에 저장하면 키가 암호화되지 않고, 다음에 옮길 때 바꾼 것이 어긋난다.
    const save = failed ? () => { throw new StoreError(problem); } : saveInBrowser;
    return { accounts, save, place: ["이 프로필에만 저장됨", SHARED && problem].filter(Boolean).join(". ") };
  }
  return { accounts: parse(data), save: (change) => changeShared(data, change), place: `프로필끼리 함께 씀(${SHARED})` };
}

async function moveToShared(data, accounts) {
  if (accounts.length) {
    await changeShared(data, (all) => join(all, accounts).accounts);
    ({ data } = await ask({}));
    const stored = parse(data);
    if (!accounts.every((one) => stored.some((other) => isSame(one, other)))) throw new StoreError("옮긴 계정이 맞지 않음");
  }
  // 항목만 지우면 크롬의 자료 파일에 키가 그대로 남는다. 모두 비우면 파일이 함께 지워진다.
  await local.clear();
  await local.set({ shared: true });
  return data;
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

async function saveInBrowser(change) {
  const accounts = change((await local.get({ accounts: [] })).accounts);
  await local.set({ accounts });
  return JSON.stringify(accounts);
}

// 첫 화면과 가져오기 탭이 함께 저장해도 한쪽이 지워지지 않게 차례로 한다.
const inTurn = (work) => navigator.locks.request("accounts", work);

export const read = () => inTurn(async () => {
  const { accounts, place } = await open();
  return { accounts, place };
});

export const update = (change) => inTurn(async () => parse(await (await open()).save(change)));

// 다른 화면이나 프로필에서 이미 지운 계정이면 됐다고 하지 않는다.
export const remove = (id) => update((all) => {
  if (!all.some((one) => one.id === id)) throw new StoreError("그사이 바뀐 계정임. 확장을 다시 열어 확인함");
  return all.filter((one) => one.id !== id);
});

// 확인받았다는 답이 있을 때만 넘어간다. 이 물음을 모르는 이전 저장 프로그램은 오류 없이 계정을 답한다.
export async function confirmOwner(reason) {
  const { confirmed, error } = await send({ confirm: reason }).catch(({ message }) => ({ error: message }));
  if (!confirmed) throw new StoreError(`본인 확인을 하지 못해 내보내지 않음${error ? `: ${error}` : ""}`);
}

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
