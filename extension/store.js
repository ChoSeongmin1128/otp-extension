const HOST = "otp_extension";
const { local } = chrome.storage;

export class StoreError extends Error {}

const onMac = navigator.platform.startsWith("Mac");
// 확장 폴더가 바뀌어도 권한은 확장을 새로고침해야 늘어난다.
export const needsReload = !chrome.runtime.sendNativeMessage;

const parse = (data) => (data ? JSON.parse(data) : []);

async function ask(message) {
  if (needsReload) throw new Error("확장을 새로고침해야 함");
  const answer = await chrome.runtime.sendNativeMessage(HOST, message);
  if (answer.error) throw new StoreError(`맥의 키체인에서 계정을 읽거나 저장하지 못함: ${answer.error}`);
  return answer;
}

// 맥의 저장 프로그램이 있으면 키체인을, 없으면(윈도우 등) 이 브라우저의 저장소를 쓴다.
// 한 번 키체인으로 옮긴 뒤에는 돌아가지 않는다. 돌아가면 프로필마다 계정이 달라진다.
async function open() {
  const { accounts = [], inKeychain = false } = await local.get(["accounts", "inKeychain"]);
  let data;
  try {
    ({ data } = await ask({}));
    if (!inKeychain) data = await moveToKeychain(data, accounts);
  } catch (error) {
    const problem = error instanceof StoreError ? error.message : `맥의 저장 프로그램과 연결하지 못함: ${error.message}`;
    if (inKeychain) throw new StoreError(problem);
    return { accounts, save: saveInBrowser, shared: false, problem: onMac ? problem : "" };
  }
  return { accounts: parse(data), save: (change) => changeInKeychain(data, change), shared: true };
}

async function moveToKeychain(data, accounts) {
  if (accounts.length) {
    await changeInKeychain(data, (all) => join(all, accounts).accounts);
    ({ data } = await ask({}));
    const moved = new Set(parse(data).map((one) => one.secret));
    if (!accounts.every((one) => moved.has(one.secret))) throw new StoreError("키체인으로 옮긴 계정이 맞지 않음");
  }
  await local.set({ inKeychain: true });
  await local.remove("accounts");
  return data;
}

async function changeInKeychain(previous, change) {
  for (;;) {
    const next = JSON.stringify(change(parse(previous)));
    const { data, changed } = await ask({ previous, next });
    if (!changed) return data;
    ({ data: previous } = await ask({}));
  }
}

async function saveInBrowser(change) {
  // 페이지에 넣은 채우기 코드가 저장한 키를 읽지 못하게 한다.
  await local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  const accounts = change((await local.get({ accounts: [] })).accounts);
  await local.set({ accounts });
  return JSON.stringify(accounts);
}

// 첫 화면과 가져오기 탭이 함께 저장해도 한쪽이 지워지지 않게 차례로 한다.
const inTurn = (work) => navigator.locks.request("accounts", work);

export const read = () => inTurn(async () => {
  const { accounts, shared, problem } = await open();
  return { accounts, shared, problem };
});

export const update = (change) => inTurn(async () => parse(await (await open()).save(change)));

function join(all, added) {
  const accounts = all.map((one) => ({ ...one }));
  let count = 0;
  for (const one of added) {
    const same = accounts.find((other) => other.secret === one.secret && other.issuer === one.issuer && other.name === one.name);
    if (same) same.hosts = [...new Set([...same.hosts, ...one.hosts])];
    else {
      accounts.push({ ...one, id: crypto.randomUUID() });
      count += 1;
    }
  }
  return { accounts, count };
}

export async function add(added) {
  let result;
  await update((all) => {
    result = join(all, added);
    return result.accounts;
  });
  return result;
}
