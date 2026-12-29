import { MIN_PASSWORD, writeBackup } from "./backup.js";
import { codeFor, phoneLinks, QrError, readQr, secondsLeft } from "./otp.js";
import { currentSite, fill } from "./page.js";
import * as store from "./store.js";
import { form, h, icon, password } from "./ui.js";

let accounts = [];
let site = { host: "" };
let place = "";
let ticks = [];
let timer = 0;

function show(...children) {
  document.body.classList.remove("wide");
  document.body.replaceChildren(...children.flat());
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
const titleBar = (title, back = showList) => h("header", { className: "bar" }, iconButton("back", "뒤로", back), h("h1", {}, title));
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

function siteCard(account, isFirst) {
  const number = h("span");
  const left = h("small");
  const time = h("i");
  const message = h("p", { className: "message", hidden: true, role: "status" });
  liveCode(account, number, (code, seconds) => {
    number.textContent = code;
    left.textContent = account.period === COMMON_PERIOD ? "" : `${seconds}초`;
    time.style.transform = `scaleX(${seconds / account.period})`;
  });
  const say = (text) => { message.textContent = text; message.hidden = false; };
  return h("section", { className: "site" },
    h("div", { className: "host" }, site.host), label(account),
    h("div", { className: "code" }, number, left), h("div", { className: "time" }, time),
    h("div", { className: "actions" },
      h("button", { className: "main", type: "button", id: isFirst ? "enter" : "", onclick: () => fillOrCopy(account, say) }, "채우기", isFirst && h("kbd", {}, "Enter")),
      h("button", { className: "plain", type: "button", onclick: async () => { await copy(account); say("복사됨"); } }, icon("copy"), "복사")),
    message);
}

async function fillOrCopy(account, say) {
  // 연 뒤에 다른 화면에서 지우거나 연결을 끊었을 수 있어 다시 읽는다.
  ({ accounts } = await store.read());
  const current = accounts.find((one) => one.id === account.id && one.hosts.includes(site.host));
  if (!current) return showList("그사이 연결이 바뀌어 채우지 않음");
  let filled;
  try {
    filled = await fill(site, await codeFor(current));
  } catch {
    // 가짜 페이지로 바뀐 것일 수 있어, 붙여 넣지 않게 복사도 하지 않는다.
    return showList("페이지가 바뀌었거나 채울 수 없는 페이지라 채우지 않음");
  }
  if (filled) return window.close();
  await copy(account);
  say("입력 칸을 찾지 못해 복사함");
}

// 도메인의 이름과 계정의 이름이 같은지 본다. github.evil.com의 github처럼 앞에 붙인 이름은 누구나 만들 수 있어 보지 않는다.
// someone.github.io처럼 서비스가 이용자에게 나눠 주는 주소는 .com이 아닌 곳에 많아, 그런 곳은 앞에 붙인 이름이 없을 때만 권한다.
function nameMatches(account) {
  const labels = site.host.split(":")[0].split(".");
  const twoPart = labels.length > 2 && labels.at(-1).length === 2 && /^(co|com|or|org|go|gov|ne|net|ac|edu|re|pe)$/.test(labels.at(-2));
  const own = labels.slice(twoPart ? -3 : -2);
  const isShared = !twoPart && labels.at(-1) !== "com" && labels.length > 2 && labels[0] !== "www";
  const words = account.issuer.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return own.length > 1 && !isShared && [words.join(""), words.join("-")].includes(own[0]);
}

async function link(account) {
  accounts = await store.updateOne(account.id, (one) => [{ ...one, hosts: [...new Set([...one.hosts, site.host])] }]);
  return accounts.find((one) => one.id === account.id);
}

// 가짜 사이트에서 무심코 연결하지 않게, 계정을 미리 골라 두지 않고 Enter로도 연결하지 않는다.
function linkCard(candidates) {
  let chosen = null;
  const button = h("button", { className: "main", type: "button", disabled: true, onclick: async () => {
    const account = await link(chosen);
    await fillOrCopy(account, showList);
  } }, "연결하고 채우기");
  const picks = candidates.map((account) => h("label", { className: "row" }, h("input", { type: "radio", name: "account", onchange: () => { chosen = account; button.disabled = false; } }), label(account)));
  return h("section", { className: "site" },
    h("div", { className: "address" }, site.host), h("p", { className: "message" }, "처음 여는 주소임. 맞는 주소면 쓸 계정을 고름"), picks,
    h("div", { className: "actions" }, button));
}

function showPick() {
  show(titleBar("계정 연결"), h("p", { className: "form address" }, site.host), accounts.map((account) => h("button", { className: "row", type: "button", onclick: async () => {
    if (account.hosts.length) return showOtherSite(account);
    await link(account);
    showList();
  } }, h("div", {}, h("b", {}, account.issuer), h("small", {}, account.hosts.length ? `${account.name} - ${account.hosts.join(", ")}에 연결됨` : account.name)))));
}

function showOtherSite(account) {
  show(titleBar("계정 연결", showPick), h("div", { className: "form" },
    h("p", {}, h("b", {}, account.issuer), ` 계정은 ${account.hosts.join(", ")}에 연결되어 있음. 지금 주소가 진짜인지 확인함.`),
    h("p", { className: "address" }, site.host),
    h("button", { className: "main danger", type: "button", onclick: async () => { await link(account); showList(); } }, "이 주소에도 연결")));
}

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
  const linked = site.host ? accounts.filter((account) => account.hosts.includes(site.host)) : [];
  const similar = site.host && !linked.length ? accounts.filter((account) => !account.hosts.length && nameMatches(account)) : [];
  const others = accounts.filter((account) => !linked.includes(account));
  const rows = others.map((account) => [account, accountRow(account)]);
  const search = h("input", { type: "search", placeholder: "검색", ariaLabel: "검색", autofocus: true });
  const cards = linked.length ? linked.map((account, index) => siteCard(account, index === 0))
    : similar.length ? [linkCard(similar)]
      : site.host && accounts.length ? [h("div", { className: "unlinked" }, h("span", {}, site.host), h("button", { className: "plain", type: "button", onclick: showPick }, "계정 연결"))] : [];
  const none = h("p", { className: "empty", hidden: true }, "찾는 계정이 없음");
  search.addEventListener("input", () => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const [account, row] of rows) {
      const text = `${account.issuer} ${account.name}`.toLowerCase();
      row.hidden = !words.every((word) => text.includes(word));
      shown += row.hidden ? 0 : 1;
    }
    for (const card of cards) card.hidden = words.length > 0 && linked.length === 0;
    none.hidden = shown > 0 || !words.length;
  });
  search.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    const target = search.value.trim() ? rows.find(([, row]) => !row.hidden)?.[1] : document.getElementById("enter");
    target?.click();
  });
  show(
    h("header", { className: "bar" }, h("label", { className: "search" }, icon("search"), search), accounts.length > 0 && clock(),
      iconButton("add", "계정 추가", showAdd), iconButton("settings", "설정", showSettings)),
    ...(store.needsReload ? [h("div", { className: "unlinked" }, h("span", {}, "새로고침하면 프로필끼리 계정을 함께 씀"), h("button", { className: "plain", type: "button", onclick: () => chrome.runtime.reload() }, "새로고침"))] : []),
    ...(note ? [h("p", { className: "unlinked", role: "status" }, note)] : []),
    ...cards, ...rows.map(([, row]) => row), none,
    ...(accounts.length ? [] : [h("p", { className: "empty" }, "저장한 계정이 없음"), h("div", { className: "menu" }, addRows())]),
  );
}

const openTab = (path) => { chrome.tabs.create({ url: path }); window.close(); };
const addRows = () => [
  menuRow("qr", "이 페이지의 QR 읽기", "지금 탭에 보이는 QR", readPage),
  menuRow("camera", "Google Authenticator에서 가져오기", "폰에서 내보낸 QR", () => openTab("import.html#camera")),
];

function showAdd() {
  show(titleBar("계정 추가"), h("div", { className: "menu" }, addRows()));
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
    const { readImage } = await import("./qr.js");
    const found = (await readImage(await chrome.tabs.captureVisibleTab({ format: "png" }))).map(readQr);
    if (!found.length) throw new QrError("QR을 찾지 못함. QR이 화면에 모두 보이게 한 뒤 다시 누름");
    const skipped = found.flatMap((one) => one.skipped);
    if (skipped.length) throw new QrError(`지원하지 않는 방식의 계정: ${skipped.join(", ")}`);
    const read = found.flatMap((one) => one.accounts);
    if (read.length !== 1) return showFound(read);
    const [account] = read;
    const known = accounts.find((one) => store.isSame(one, account));
    if (known?.hosts.length && !known.hosts.includes(site.host)) return showOtherSite(known);
    await addFound([site.host ? { ...account, hosts: [site.host] } : account]);
  } catch (error) {
    show(titleBar("계정 추가"), h("p", { className: "form message bad", role: "alert" }, error instanceof QrError || error instanceof store.StoreError ? error.message : "이 페이지는 읽을 수 없음"), h("div", { className: "menu" }, addRows()));
  }
}

function showSettings() {
  show(titleBar("설정"), h("div", { className: "menu" },
    menuRow("list", "계정 관리", "", showManage),
    menuRow("phone", "폰으로 옮기기", "Google Authenticator로 읽는 QR", showPhone),
    menuRow("save", "암호화된 파일로 내보내기", "", showBackup),
    menuRow("open", "파일에서 가져오기", "", () => openTab("import.html#file"))),
    h("p", { className: "form message" }, place));
}

function showBackup() {
  const first = password(`비밀번호(${MIN_PASSWORD}자 이상)`, { minLength: MIN_PASSWORD, autofocus: true });
  const again = password("비밀번호 확인");
  show(titleBar("암호화된 파일로 내보내기", showSettings), form([first, again,
    h("p", { className: "message" }, "이 파일을 가져올 때 같은 비밀번호가 필요함. 잊으면 파일을 열 수 없음."),
    h("button", { className: "main" }, "내보내기")], async () => {
    if (first.value !== again.value) throw new Error("두 비밀번호가 다름");
    ({ accounts } = await store.read());
    const url = URL.createObjectURL(new Blob([await writeBackup(accounts, first.value)], { type: "application/json" }));
    h("a", { href: url, download: `인증 코드 ${new Date().toLocaleDateString("sv")}.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showList("다운로드를 시작함. 저장된 파일을 확인함");
  }));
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
  const save = async (change) => {
    accounts = await store.updateOne(account.id, change);
    const left = accounts.find((one) => one.id === account.id);
    if (left) showAccount(left);
    else showManage();
  };
  const confirm = h("div", { className: "form", hidden: true },
    h("p", {}, "이 계정을 확장에서 삭제함. 되돌릴 수 없음."),
    h("button", { className: "main danger", type: "button", onclick: () => save(() => []) }, "삭제"));
  show(titleBar("계정 관리", showManage), h("div", { className: "row" }, label(account), iconButton("remove", "삭제", () => { confirm.hidden = false; })), confirm,
    account.hosts.length ? account.hosts.map((host) => h("div", { className: "row" }, h("div", {}, host), h("button", { className: "plain", type: "button", onclick: () => save((one) => [{ ...one, hosts: one.hosts.filter((other) => other !== host) }]) }, "연결 해제")))
      : h("p", { className: "empty" }, "연결한 사이트가 없음"));
}

function showPhone() {
  const boxes = accounts.map((account) => [account, h("input", { type: "checkbox", checked: accounts.length === 1 })]);
  const body = form(h("button", { className: "main" }, "QR 보기"), async () => {
    ({ accounts } = await store.read());
    const chosen = accounts.filter((account) => boxes.some(([one, box]) => box.checked && one.id === account.id));
    if (!chosen.length) throw new Error("옮길 계정을 고르지 않음");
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
  const [found, tab] = await Promise.all([store.read(), currentSite()]);
  ({ accounts, place } = found);
  site = tab;
  showList();
} catch (error) {
  show(h("p", { className: "form message bad", role: "alert" }, error.message));
}
