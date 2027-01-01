import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { toBase32 } from "../extension/otp.js";
import { CHROME, launch, pause, testExtension } from "./browser.mjs";

const folder = mkdtempSync(join(tmpdir(), "otp-extension-store-"));
const host = (name) => fileURLToPath(new URL(`../host/${name}`, import.meta.url));
const describe = (path, id) => JSON.stringify({ name: "otp_extension_test", description: "test", path, type: "stdio", allowed_origins: [`chrome-extension://${id}/`] });

// 사용자의 키체인은 쓰지 않고, 시험용 키체인 파일을 새로 만들어 쓴다.
const keychain = join(folder, "test.keychain-db");
const mac = {
  program: join(folder, "store"),
  build() {
    execFileSync("security", ["create-keychain", "-p", "test", keychain]);
    execFileSync(host("mac/build.sh"), [this.program, keychain]);
  },
  register(browser, id, path) {
    mkdirSync(join(browser.profile, "NativeMessagingHosts"), { recursive: true });
    writeFileSync(join(browser.profile, "NativeMessagingHosts/otp_extension_test.json"), describe(path, id));
  },
  unregister() {},
  clear: () => spawnSync("security", ["delete-generic-password", "-s", "otp-extension", keychain]),
  cleanup: () => spawnSync("security", ["delete-keychain", keychain]),
};

// 계정 파일은 프로그램 옆에 생겨 시험 폴더에만 남는다.
const registry = "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\otp_extension_test";
const windows = {
  program: join(folder, "store.exe"),
  build() {
    execFileSync("cmd", ["/c", host("windows/build.cmd"), this.program, "test"]);
  },
  register(browser, id, path) {
    const file = join(folder, "otp_extension.json");
    writeFileSync(file, describe(path, id));
    execFileSync("reg", ["add", registry, "/ve", "/d", file, "/f"]);
  },
  unregister: () => spawnSync("reg", ["delete", registry, "/f"]),
  clear: () => rmSync(join(folder, "accounts.dat"), { force: true }),
  cleanup: () => windows.unregister(),
};
const onWindows = process.platform === "win32";
const computer = onWindows ? windows : mac;
const { program } = computer;
const clear = () => computer.clear();
const make = (issuer, more = {}) => ({ id: crypto.randomUUID(), issuer, name: "tester", secret: toBase32(new TextEncoder().encode(`made up ${issuer}`)), algorithm: "SHA-1", digits: 6, period: 30, ...more });
const PASSWORD = "made up vault phrase";
const open = [];

const source = testExtension(folder);

async function profile({ withProgram = true, path: extension = source } = {}) {
  const browser = await launch();
  open.push(browser);
  const install = (path = program) => computer.register(browser, id, path);
  const { id } = await browser.send("Extensions.loadUnpacked", { path: extension });
  if (withProgram) install();
  else computer.unregister();
  const page = await browser.open(`chrome-extension://${id}/fixture.html`);
  await page.until(() => document.readyState === "complete" && document.title === "Test fixture");
  return {
    install, page, browser, id,
    add: (accounts) => page.run(async (list) => (await (await import("./store.js")).add(list)).count, accounts),
    read: () => page.run(async () => (await import("./store.js")).read().catch((error) => ({ error: error.message }))),
    unlock: (setup = false, password = PASSWORD) => page.run(async (value, create) => (await import("./store.js")).unlock(value, create), password, setup),
    seedLegacy: (accounts) => page.run((list) => chrome.storage.local.set({ accounts: list }), accounts),
    raw: () => page.run(() => chrome.storage.local.get()),
  };
}
const names = ({ accounts }) => accounts.map((account) => account.issuer);

before(() => computer.build());
after(async () => {
  await Promise.all(open.map((browser) => browser.close()));
  computer.cleanup();
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test("두 프로필이 같은 계정을 보고, 함께 저장해도 빠지지 않는다", async () => {
  clear();
  const [one, two] = await Promise.all([profile(), profile()]);
  assert.equal(await one.add([make("처음")]), 1);
  assert.deepEqual(names(await two.read()), ["처음"]);
  const many = (letter) => Promise.all(Array.from({ length: 10 }, (_, at) => (letter === "a" ? one : two).add([make(`${letter}${at}`)])));
  await Promise.all([many("a"), many("b")]);
  const seen = names(await one.read());
  assert.equal(seen.length, 21);
  assert.deepEqual(names(await two.read()), seen);
  assert.match((await one.read()).place, /함께 씀/);
  assert.deepEqual(await one.raw(), { shared: true });
});

test("브라우저에 저장했던 계정을 키체인으로 옮기고 합친다", async () => {
  clear();
  const [one, two] = await Promise.all([profile({ withProgram: false }), profile({ withProgram: false })]);
  await one.unlock(true);
  await two.unlock(true);
  await one.add([make("개인"), make("둘 다")]);
  await two.add([make("둘 다"), make("회사")]);
  assert.match((await one.read()).place, /이 프로필에만/);
  await one.page.run(() => chrome.storage.session.clear());
  one.install();
  two.install();
  assert.match((await one.read()).error, /보관함을 먼저 열어야 함/);
  assert.deepEqual(await one.raw(), {});
  await one.unlock();
  assert.deepEqual(names(await one.read()), ["개인", "둘 다"]);
  assert.deepEqual(names(await two.read()), ["개인", "둘 다", "회사"]);
  assert.deepEqual(await one.raw(), { shared: true });
  assert.equal(await one.page.run(async () => (await (await import("./vault.js")).readRecord()).kind), "shared");
});

test("옮긴 뒤 브라우저의 자료 파일에 키가 남지 않는다", async () => {
  clear();
  const one = await profile({ withProgram: false });
  const account = make("흔적");
  await one.seedLegacy([account]);
  const files = (path) => readdirSync(path, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(path, entry.name)) : entry.isFile() ? [join(path, entry.name)] : []));
  const left = () => files(one.browser.profile).filter((path) => { try { return readFileSync(path).includes(account.secret); } catch { return false; } }).length;
  for (let wait = 40; wait > 0 && !left(); wait--) await pause(100);
  assert.notEqual(left(), 0);
  one.install();
  assert.deepEqual(names(await one.read()), ["흔적"]);
  for (let wait = 40; wait > 0 && left(); wait--) await pause(100);
  assert.equal(left(), 0);
});

test("브라우저에 평문 저장을 막고, 이관 중 멈춰도 비밀번호를 확인한 뒤 원본을 지운다", async () => {
  const one = await profile({ withProgram: false });
  const account = make("단독 보관함 이관");
  const files = (path) => readdirSync(path, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(path, entry.name)) : entry.isFile() ? [join(path, entry.name)] : []));
  const hasPlaintext = () => files(one.browser.profile).some((path) => { try { return readFileSync(path).includes(account.secret); } catch { return false; } });
  await assert.rejects(one.add([account]), /비밀번호를 먼저 만듦/);
  assert.deepEqual(await one.raw(), {});
  await one.seedLegacy([account]);
  for (let wait = 40; wait > 0 && !hasPlaintext(); wait--) await pause(100);
  assert.ok(hasPlaintext());
  assert.match((await one.read()).error, /비밀번호를 먼저 만듦/);
  await one.page.run(() => {
    const clear = chrome.storage.local.clear;
    chrome.storage.local.clear = async () => {
      chrome.storage.local.clear = clear;
      throw new Error("정리 전에 중단");
    };
  });
  await assert.rejects(one.unlock(true), /정리 전에 중단/);
  assert.deepEqual(await one.raw(), { accounts: [account] });
  await one.page.run(() => chrome.storage.session.clear());
  await assert.rejects(one.unlock(false, "wrong test password"), /맞지 않거나/);
  await assert.rejects(one.page.run(async (password) => (await import("./store.js")).resetVault(password), PASSWORD), /여기에서 지울 수 없음/);
  assert.deepEqual(await one.raw(), { accounts: [account] });
  await one.unlock();
  assert.deepEqual((await one.read()).accounts, [account]);
  assert.deepEqual(await one.raw(), {});
  const record = await one.page.run(async () => (await import("./vault.js")).readRecord());
  assert.equal(record.kind, "codetap-vault");
  assert.doesNotMatch(JSON.stringify(record), new RegExp([account.secret, account.issuer, PASSWORD].join("|")));
  for (let wait = 40; wait > 0 && hasPlaintext(); wait--) await pause(100);
  assert.equal(hasPlaintext(), false);
});

test("키가 같아도 코드가 다르게 나오는 계정은 합치지 않는다", async () => {
  clear();
  const [one, two] = await Promise.all([profile({ withProgram: false }), profile({ withProgram: false })]);
  const plain = make("같은 키");
  await one.seedLegacy([plain]);
  await two.seedLegacy([{ ...plain, algorithm: "SHA-256", digits: 8, period: 60 }]);
  one.install();
  two.install();
  await one.read();
  const { accounts } = await two.read();
  assert.deepEqual(accounts.map(({ digits, period }) => [digits, period]), [[6, 30], [8, 60]]);
});

test("옮겨도 계정의 ID가 그대로라, 열려 있던 화면에서 지울 수 있다", async () => {
  clear();
  const one = await profile({ withProgram: false });
  const account = make("지울 계정");
  await one.seedLegacy([account]);
  one.install();
  assert.equal((await one.read()).accounts[0].id, account.id);
  const change = (id) => one.page.run(async (target) => (await import("./store.js")).remove(target).then((left) => left.length, (error) => error.message), id);
  assert.equal(await change(account.id), 0);
  assert.match(await change(account.id), /그사이 바뀐/);
});

test("키체인이 거절하면 옮기지 않고 브라우저의 계정을 그대로 쓴다", { skip: onWindows }, async () => {
  clear();
  const one = await profile({ withProgram: false });
  await one.unlock(true);
  await one.add([make("처음")]);
  const refusing = join(folder, "refusing");
  writeFileSync(refusing, `#!/bin/sh\nprintf '\\022\\000\\000\\000{"error":"거절"}'\n`, { mode: 0o755 });
  one.install(refusing);
  const found = await one.read();
  assert.deepEqual(names(found), ["처음"]);
  assert.match(found.place, /이 프로필에만.*거절/);
  assert.deepEqual(await one.raw(), {});
  await assert.rejects(one.add([make("새 계정")]), /거절/);
  assert.deepEqual(names(await one.read()), ["처음"]);
});

test("공용 저장 뒤 응답을 잃으면 이관을 끝낼 때까지 브라우저에서 수정할 수 없다", async () => {
  clear();
  const one = await profile({ withProgram: false });
  const account = make("답을 받지 못한 이관");
  await one.unlock(true);
  await one.add([account]);
  one.install();
  await one.page.run(() => {
    const send = chrome.runtime.sendNativeMessage.bind(chrome.runtime);
    chrome.runtime.sendNativeMessage = async (host, message) => {
      const answer = await send(host, message);
      if (message.next && answer.data) {
        chrome.runtime.sendNativeMessage = () => Promise.reject(new Error("Specified native messaging host not found."));
        globalThis.restoreNative = () => { chrome.runtime.sendNativeMessage = send; };
        throw new Error("저장 응답을 받지 못함");
      }
      return answer;
    };
  });
  assert.match((await one.read()).error, /저장 응답을 받지 못함/);
  await assert.rejects(one.add([make("뒤이어 추가")]), /연결하지 못함/);
  await one.page.run(() => globalThis.restoreNative());
  assert.deepEqual((await one.read()).accounts, [account]);
  assert.deepEqual(await one.raw(), { shared: true });
});

test("기존 계정이나 저장 프로그램의 응답을 읽지 못하면 원본을 지우지 않는다", async () => {
  clear();
  const one = await profile();
  await one.page.run(() => chrome.storage.local.set({ accounts: { unreadable: true } }));
  assert.match((await one.read()).error, /원본을 남김/);
  assert.deepEqual(await one.raw(), { accounts: { unreadable: true } });
  const account = make("원본 계정");
  await one.seedLegacy([account]);
  await one.page.run(() => { chrome.runtime.sendNativeMessage = async () => ({}); });
  assert.match((await one.read()).error, /목록을 반환하지 않음/);
  assert.deepEqual(await one.raw(), { accounts: [account] });
});

test("권한이 늘기 전에는 새로고침을 알리고, 누르면 함께 쓴다", async () => {
  clear();
  const copy = join(folder, "older");
  cpSync(source, copy, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(copy, "manifest.json"), "utf8"));
  const older = { ...manifest, permissions: manifest.permissions.filter((name) => name !== "nativeMessaging") };
  writeFileSync(join(copy, "manifest.json"), JSON.stringify(older));
  const one = await profile({ path: copy });
  await one.seedLegacy([make("처음")]);
  writeFileSync(join(copy, "manifest.json"), JSON.stringify(manifest));
  const settings = await one.browser.open("chrome://extensions");
  await settings.until(() => globalThis.chrome?.developerPrivate);
  await settings.run(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
  const show = async () => {
    const popup = await one.browser.open(`chrome-extension://${one.id}/popup.html`);
    await popup.until(() => document.body.childElementCount > 1);
    return popup;
  };
  const popup = await show();
  assert.match(await popup.run(() => document.body.innerText), /새로고침하면/);
  await popup.run(() => { [...document.querySelectorAll("button")].find((button) => button.textContent === "새로고침").click(); });
  let text = "";
  for (let left = 20; left > 0 && !text.includes("처음"); left--) {
    await pause(200);
    text = await show().then((fresh) => fresh.run(() => document.body.innerText)).catch(() => "");
  }
  assert.doesNotMatch(text, /새로고침하면/);
  const page = await one.browser.open(`chrome-extension://${one.id}/import.html`);
  await page.until(() => document.readyState === "complete");
  assert.deepEqual(await page.run(() => chrome.storage.local.get()), { shared: true });
});

test("옮긴 뒤 프로그램이 없어지면 빈 목록 대신 까닭을 보인다", async () => {
  clear();
  const one = await profile();
  await one.add([make("처음")]);
  one.install(join(folder, "none"));
  assert.match((await one.read()).error, /연결하지 못함/);
  const popup = await one.browser.open(`chrome-extension://${one.id}/popup.html`);
  assert.match(await popup.until(() => document.querySelector("[role=alert]")?.innerText), /연결하지 못함/);
  one.install();
  assert.deepEqual(names(await one.read()), ["처음"]);
});

// 시험용 저장 프로그램은 확인 창을 띄우지 못하게 만들어, 확인받지 못한 경우가 된다.
test("운영체제가 확인해 주지 않으면 내보내지 않는다", async () => {
  const one = await profile();
  const refused = await one.page.run(async () => (await import("./store.js")).confirmOwner("시험").then(() => "확인됨", (error) => error.message));
  assert.match(refused, /본인 확인을 하지 못해 내보내지 않음: ./);
  assert.doesNotMatch(refused, /허용하지 않은|연결|host/);
  await one.page.run(async () => {
    const { confirmOwner } = await import("./store.js");
    const send = chrome.runtime.sendNativeMessage.bind(chrome.runtime);
    for (const answer of [{ confirmed: "0" }, { confirmed: true, error: "거절" }, { data: "[]" }]) {
      chrome.runtime.sendNativeMessage = (host, message) => message.confirm ? Promise.resolve(answer) : send(host, message);
      if (await confirmOwner("시험").then(() => true, () => false)) throw new Error("확인 실패 응답으로 내보냄");
    }
    chrome.runtime.sendNativeMessage = (host, message) => message.confirm ? Promise.resolve({ confirmed: "1" }) : send(host, message);
    await confirmOwner("시험");
  });
});

test("브라우저가 아닌 프로그램은 키를 읽지 못한다", { skip: onWindows }, async () => {
  clear();
  const one = await profile();
  await one.add([make("처음")]);
  const message = Buffer.from("{}");
  const head = Buffer.alloc(4);
  head.writeUInt32LE(message.length);
  assert.match(execFileSync(program, { input: Buffer.concat([head, message]) }).subarray(4).toString(), /허용하지 않은/);
  const other = join(folder, "other");
  execFileSync("sh", ["-c", `sed 's/calledByBrowser())/calledByBrowser() \\&\\& 0)/' '${host("mac/main.m")}' > '${folder}/other.m' && xcrun clang -fobjc-arc '-DTEST_KEYCHAIN="${keychain}"' -framework Foundation -framework Security -framework LocalAuthentication '${folder}/other.m' -o '${other}'`]);
  const stolen = execFileSync(other, { input: Buffer.concat([head, message]) }).subarray(4).toString();
  assert.match(stolen, /error/);
  assert.equal(stolen.includes(make("처음").secret), false);
});

test("부른 뒤에 크롬으로 바뀐 프로그램은 키를 읽지 못한다", { skip: onWindows }, async () => {
  clear();
  const one = await profile();
  await one.add([make("처음")]);
  const [question, answer] = [join(folder, "question"), join(folder, "answer")];
  execFileSync("mkfifo", [question]);
  writeFileSync(answer, "");
  const disguised = spawn("/bin/bash", ["-c", `"$1" < "$2" > "$3" & exec "$4" --headless --use-mock-keychain --no-first-run --disable-background-networking --user-data-dir="$5" about:blank`, "bash", program, question, answer, CHROME, join(folder, "disguised")], { stdio: "ignore" });
  try {
    for (let left = 60; !execFileSync("ps", ["-o", "command=", "-p", disguised.pid]).includes("--headless") && left > 0; left--) await pause(50);
    writeFileSync(question, Buffer.concat([Buffer.from([2, 0, 0, 0]), Buffer.from("{}")]));
    for (let left = 60; !readFileSync(answer).length && left > 0; left--) await pause(50);
    assert.match(readFileSync(answer).subarray(4).toString(), /허용하지 않은/);
  } finally {
    disguised.kill();
  }
});

test("윈도우의 저장 파일에는 계정이 그대로 보이지 않는다", { skip: !onWindows }, async () => {
  clear();
  const one = await profile();
  const tricky = make("따옴표 \" 역빗금 \\ 줄\n바꿈 😀");
  await one.add([tricky]);
  assert.deepEqual(names(await one.read()), [tricky.issuer]);
  const file = readFileSync(join(folder, "accounts.dat"));
  assert.equal(file.includes(tricky.secret) || file.includes(Buffer.from(tricky.secret, "utf16le")), false);
});
