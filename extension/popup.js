import { MIN_PASSWORD, randomPassword, writeBackup } from "./backup.js";
import { codeFor, phoneLinks, QrError, readQr, readSetupKey, secondsLeft } from "./otp.js";
import { canRead, readImage } from "./qr.js";
import * as store from "./store.js";
import { form, h, icon, password, vaultScreen } from "./ui.js";

let accounts = [];
let place = "";
let browserOnly = false;
let setup = false;
let ticks = [];
let timer = 0;

function show(...children) {
  document.body.classList.remove("wide");
  document.body.replaceChildren(...children.flat().filter((child) => child !== false));
  document.body.querySelector("[autofocus], input")?.focus();
  tick();
}

function tick() {
  clearTimeout(timer);
  ticks = ticks.filter(({ element }) => element.isConnected);
  for (const { refresh } of ticks) refresh();
  if (ticks.length) timer = setTimeout(tick, 1000 - (Date.now() % 1000));
}

const iconButton = (name, label, onclick) => h("button", { className: "icon", type: "button", title: label, ariaLabel: label, onclick }, icon(name));
const titleBar = (title, back = showList) => h("header", { className: "bar" }, iconButton("back", "뒤로", () => back()), h("h1", {}, title));
const menuRow = (name, title, note, onclick) => h("button", { className: "row", type: "button", onclick }, icon(name), h("div", {}, h("b", {}, title), note && h("small", {}, note)));
const label = (account) => h("div", {}, h("b", {}, account.issuer), h("small", {}, account.name));
const spaced = (code) => (code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code);

function liveCode(account, element, draw) {
  let step = null;
  let code = "";
  const refresh = async () => {
    const now = Math.floor(Date.now() / 1000 / account.period);
    if (now !== step) {
      step = now;
      code = await codeFor(account);
    }
    draw(spaced(code), secondsLeft(account));
  };
  ticks.push({ element, refresh });
}

// 거의 모든 계정이 30초마다 함께 바뀌므로 하나만 둔다. 주기가 다른 계정은 코드 옆에 따로 적는다.
const COMMON_PERIOD = 30;
const HURRY = 5;

function clock() {
  const number = h("span");
  const ring = h("div", { className: "clock", role: "timer", title: "새 코드까지 남은 시간" }, number);
  ticks.push({ element: ring, refresh: () => {
    const seconds = secondsLeft({ period: COMMON_PERIOD });
    number.textContent = seconds;
    ring.style.setProperty("--left", `${(seconds / COMMON_PERIOD) * 100}%`);
    ring.classList.toggle("hurry", seconds <= HURRY);
  } });
  return ring;
}

const copy = async (account) => navigator.clipboard.writeText(await codeFor(account));

function accountRow(account) {
  const code = h("div", { className: "code", hidden: true });
  const mark = icon("copy");
  const row = h("button", { className: "row", type: "button", title: "복사", onclick: async () => {
    if (code.hidden) {
      code.hidden = false;
      liveCode(account, code, (text, seconds) => code.replaceChildren(text, " ", h("small", {}, `${seconds}초`)));
      tick();
    }
    await copy(account);
    mark.replaceWith(icon("done"));
    row.title = "복사됨";
  } }, label(account), code, mark);
  return row;
}

function showList(note = "") {
  const rows = accounts.map((account) => [account, accountRow(account)]);
  const search = h("input", { type: "search", placeholder: "검색", ariaLabel: "검색", autofocus: true });
  const none = h("p", { className: "empty", hidden: true }, "찾는 계정이 없음");
  search.addEventListener("input", () => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const [account, row] of rows) {
      const text = `${account.issuer} ${account.name}`.toLowerCase();
      row.hidden = !words.every((word) => text.includes(word));
      shown += row.hidden ? 0 : 1;
    }
    none.hidden = shown > 0 || !words.length;
  });
  search.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing || !search.value.trim()) return;
    rows.find(([, row]) => !row.hidden)?.[1].click();
  });
  show(
    h("header", { className: "bar" }, h("label", { className: "search" }, icon("search"), search), accounts.length > 0 && clock(),
      iconButton("add", "계정 추가", showAdd), iconButton("settings", "설정", showSettings)),
    store.needsReload && reloadNotice(),
    ...(note ? [h("p", { className: "notice", role: "status" }, note)] : []),
    ...rows.map(([, row]) => row), none,
    ...(accounts.length ? [] : [h("p", { className: "empty" }, "저장한 계정이 없음"), h("div", { className: "menu" }, addRows())]),
  );
}

const reloadNotice = () => h("div", { className: "notice" }, h("span", {}, "새로고침하면 프로필끼리 계정을 함께 씀"), h("button", { className: "plain", type: "button", onclick: () => chrome.runtime.reload() }, "새로고침"));

async function loadAccounts() {
  ({ accounts, place, browserOnly, setup } = await store.read());
}

function showVault(create, after = showList, back, canReset = false) {
  const finish = async () => {
    await loadAccounts();
    await after();
  };
  vaultScreen(create, canReset, {
    unlock: async (value) => { await store.unlock(value, create); await finish(); },
    reset: async (value) => { await store.resetVault(value); await finish(); },
    mount: (title, body, previous = back) => show(previous ? titleBar(title, previous) : h("header", { className: "bar" }, h("h1", {}, title)), body, store.needsReload && reloadNotice()),
  });
}

const openTab = (path) => { chrome.tabs.create({ url: path }); window.close(); };
const fileRow = (note) => menuRow("open", "파일에서 가져오기", note, () => openTab("import.html#file"));
function addRows() {
  const key = menuRow("key", "설정 키 입력", "사이트에서 QR 대신 보이는 글자", () => setup ? showVault(true, showSetupKey, showAdd) : showSetupKey());
  return canRead ? [
    menuRow("qr", "이 페이지의 QR 읽기", "지금 탭에 보이는 QR", () => setup ? showVault(true, readPage, showAdd) : readPage()),
    menuRow("camera", "Google Authenticator에서 가져오기", "폰에서 내보낸 QR", () => openTab("import.html#camera")),
    key,
  ] : [key, fileRow("내보낸 파일")];
}

function showAdd() {
  show(titleBar("계정 추가"), h("div", { className: "menu" }, addRows()));
}

function showSetupKey() {
  const issuer = h("input", { className: "field", placeholder: "이름(예: GitHub)", ariaLabel: "계정 이름", autocomplete: "off", required: true, autofocus: true });
  const key = h("input", { className: "field", placeholder: "설정 키", ariaLabel: "설정 키", autocomplete: "off", spellcheck: false, required: true });
  show(titleBar("설정 키 입력", showAdd), form([issuer, key, h("button", { className: "main" }, "추가")], async () => {
    await addFound([readSetupKey(issuer.value, key.value)]);
  }));
}

async function addFound(found) {
  const { accounts: all, count } = await store.add(found);
  accounts = all;
  showList(count ? `${found.length === 1 ? found[0].issuer : `${count}개`} 추가됨` : "이미 있는 계정임");
}

// 웹페이지가 QR 하나에 계정을 수백 개까지 담을 수 있어, 여러 개면 보여 주고 더한다.
function showFound(found) {
  show(titleBar("계정 추가", showAdd), h("div", { className: "form" },
    h("p", {}, `이 페이지에서 계정 ${found.length}개를 읽음. 모르는 계정이 있으면 추가하지 않음.`),
    h("button", { className: "main", type: "button", onclick: () => addFound(found) }, `${found.length}개 추가`)),
    found.map((account) => h("div", { className: "row" }, label(account))));
}

async function readPage() {
  try {
    const found = (await readImage(await chrome.tabs.captureVisibleTab({ format: "png" }))).map(readQr);
    if (!found.length) throw new QrError("QR을 찾지 못함. QR이 화면에 모두 보이게 한 뒤 다시 누름");
    const skipped = found.flatMap((one) => one.skipped);
    if (skipped.length) throw new QrError(`지원하지 않는 방식의 계정: ${skipped.join(", ")}`);
    const read = found.flatMap((one) => one.accounts);
    if (read.length > 1) return showFound(read);
    await addFound(read);
  } catch (error) {
    show(titleBar("계정 추가"), h("p", { className: "form message bad", role: "alert" }, error instanceof QrError || error instanceof store.StoreError ? error.message : "이 페이지는 읽을 수 없음"), h("div", { className: "menu" }, addRows()));
  }
}

function showSettings() {
  show(titleBar("설정"), h("div", { className: "menu" },
    menuRow("list", "계정 관리", "", showManage),
    menuRow("phone", "폰으로 옮기기", "Google Authenticator로 읽는 QR", showPhone),
    menuRow("save", "암호화된 파일로 내보내기", "", showBackup),
    fileRow("")),
    h("p", { className: "form message" }, place));
}

function showBackup() {
  const first = password(`비밀번호(${MIN_PASSWORD}자 이상)`, { minLength: MIN_PASSWORD, autofocus: true });
  const again = password("비밀번호 확인");
  const owner = browserOnly && password("보관함 비밀번호");
  const random = h("button", { className: "plain", type: "button", onclick: () => {
    const box = randomBox([first, again]);
    random.replaceWith(box);
    box.querySelector(".plain").focus();
  } }, "랜덤 비밀번호 생성");
  show(titleBar("암호화된 파일로 내보내기", showSettings), form([first, again, random,
    h("p", { className: "message" }, "이 파일을 가져올 때 같은 비밀번호가 필요함. 잊으면 파일을 열 수 없음."),
    owner, h("button", { className: "main" }, "내보내기")], async () => {
    const { value } = first;
    if (value !== again.value) throw new Error("두 비밀번호가 다름");
    const confirmed = await store.confirmOwner("Codetap에서 모든 계정을 파일로 내보내기", owner?.value);
    const url = URL.createObjectURL(new Blob([await writeBackup(confirmed, value)], { type: "application/json" }));
    h("a", { href: url, download: `Codetap ${new Date().toLocaleDateString("sv")}.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    accounts = confirmed;
    showList("다운로드를 시작함. 저장된 파일을 확인함");
  }));
}

function randomBox(fields) {
  const made = password("생성한 랜덤 비밀번호", { readOnly: true, required: false });
  const see = iconButton("see", "비밀번호 보기", () => {
    const hidden = made.type === "password";
    made.type = hidden ? "text" : "password";
    see.title = see.ariaLabel = hidden ? "비밀번호 가리기" : "비밀번호 보기";
    see.replaceChildren(icon(hidden ? "hide" : "see"));
  });
  // 복사를 따로 두면, 복사하지 않고 내보내 파일을 열지 못하게 될 수 있다.
  const apply = h("button", { className: "plain", type: "button", onclick: async () => {
    const { value } = made;
    await navigator.clipboard.writeText(value);
    if (made.value !== value) return;
    for (const field of fields) field.value = value;
    apply.replaceChildren(icon("done"), "복사하고 적용함");
  } });
  const renew = () => {
    // 보이는 것과 다른 비밀번호로 내보내지 않게, 적용한 이전 것은 비운다.
    for (const field of fields) if (field.value === made.value) field.value = "";
    made.value = randomPassword();
    apply.replaceChildren(icon("copy"), "복사하고 적용");
  };
  renew();
  return h("div", { className: "random" }, h("div", {}, made, see, iconButton("renew", "재생성", renew)), apply);
}

function showManage() {
  show(titleBar("계정 관리", showSettings), accounts.length ? h("div", {}, accounts.map(manageRow)) : h("p", { className: "empty" }, "저장한 계정이 없음"));
}

function manageRow(account) {
  const grip = h("button", { className: "grip", type: "button", title: "끌어서 순서 변경", ariaLabel: `${account.issuer} 순서 변경, 위아래 화살표로 이동` }, icon("grip"));
  const row = h("div", { className: "item" }, grip, h("button", { className: "row", type: "button", onclick: () => showAccount(account) }, label(account)));
  row.dataset.id = account.id;

  const save = async () => {
    const order = new Map([...row.parentElement.children].map(({ dataset }, index) => [dataset.id, index]));
    try {
      accounts = await store.update((all) => all.toSorted((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity) || 0));
    } catch (error) {
      showManage();
      throw error;
    }
  };
  // 끌리는 줄을 옮기면 마우스와 초점을 놓치므로, 나머지 줄을 옮긴다.
  const moveTo = (target) => {
    const rows = [...row.parentElement.children];
    const from = rows.indexOf(row);
    if (target < from) row.after(...rows.slice(Math.max(target, 0), from));
    else row.before(...rows.slice(from + 1, target + 1));
  };
  const finish = () => {
    if (!row.classList.contains("dragging")) return;
    row.classList.remove("dragging");
    save();
  };
  grip.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    grip.setPointerCapture(event.pointerId);
    row.classList.add("dragging");
  });
  grip.addEventListener("pointermove", ({ clientY }) => {
    if (!row.classList.contains("dragging")) return;
    const edge = row.offsetHeight;
    if (clientY > innerHeight - edge) document.body.scrollBy(0, edge / 4);
    if (clientY < edge * 2) document.body.scrollBy(0, -edge / 4);
    const over = [...row.parentElement.children].findIndex((other) => { const { top, bottom } = other.getBoundingClientRect(); return clientY >= top && clientY < bottom; });
    if (over >= 0) moveTo(over);
  });
  grip.addEventListener("lostpointercapture", finish);
  grip.addEventListener("keydown", (event) => {
    const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    moveTo([...row.parentElement.children].indexOf(row) + step);
    row.scrollIntoView({ block: "nearest" });
    save();
  });
  return row;
}

function showAccount(account) {
  const remove = async () => {
    accounts = await store.remove(account.id);
    showManage();
  };
  const confirm = h("div", { className: "form", hidden: true },
    h("p", {}, "이 계정을 확장에서 삭제함. 되돌릴 수 없음."),
    h("button", { className: "main danger", type: "button", onclick: remove }, "삭제"));
  show(titleBar("계정 관리", showManage), h("div", { className: "row" }, label(account), iconButton("remove", "삭제", () => { confirm.hidden = false; })), confirm);
}

function showPhone() {
  const boxes = accounts.map((account) => [account, h("input", { type: "checkbox", checked: accounts.length === 1 })]);
  const owner = browserOnly && password("보관함 비밀번호");
  const body = form([owner, h("button", { className: "main" }, "QR 보기")], async () => {
    const ids = boxes.filter(([, box]) => box.checked).map(([account]) => account.id);
    if (!ids.length) throw new Error("옮길 계정을 고르지 않음");
    accounts = await store.confirmOwner("Codetap에서 계정을 QR로 내보내기", owner?.value);
    const chosen = accounts.filter(({ id }) => ids.includes(id));
    if (!chosen.length) throw new Error("그사이 삭제된 계정임");
    await showPhoneQr(phoneLinks(chosen));
  });
  show(titleBar("폰으로 옮기기", showSettings), ...(accounts.length ? [boxes.map(([account, box]) => h("label", { className: "row" }, box, label(account))), body] : [h("p", { className: "empty" }, "저장한 계정이 없음")]));
}

async function showPhoneQr(links, at = 0) {
  const { drawQr } = await import("./qr-draw.js");
  const canvas = h("canvas");
  drawQr(canvas, links[at].link);
  show(titleBar("폰으로 옮기기", showPhone), h("div", { className: "qr" }, canvas,
    h("p", {}, "폰의 Google Authenticator에서 ", h("b", {}, "QR 코드 스캔")),
    h("small", {}, links[at].accounts.map((account) => account.issuer).join(", ")),
    links.length > 1 && h("button", { className: "main", type: "button", autofocus: true, onclick: () => (at + 1 < links.length ? showPhoneQr(links, at + 1) : showList()) }, at + 1 < links.length ? `다음 QR(${at + 1}/${links.length})` : "완료")));
  document.body.classList.add("wide");
}

// 저장이나 복사가 실패하면 어느 화면에서든 까닭을 보인다.
addEventListener("unhandledrejection", ({ reason }) => {
  document.getElementById("failure")?.remove();
  document.body.append(h("p", { id: "failure", className: "failure", role: "alert" }, reason.message));
});

try {
  await loadAccounts();
  showList();
} catch (error) {
  if (error instanceof store.VaultLocked) showVault(error.setup, showList, undefined, error.canReset);
  else show(h("p", { className: "form message bad", role: "alert" }, error.message));
}
