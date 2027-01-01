import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { codeFor, phoneLinks, readQr, secondsLeft, toBase32 } from "../extension/otp.js";
import { qrModules } from "../extension/qr-draw.js";
import { launch, pause, testExtension } from "./browser.mjs";

// 크롬의 QR 읽기는 맥에만 있다. 윈도우에서는 계정을 바로 넣고 나머지를 시험한다.
const qr = { skip: process.platform !== "darwin" };
const folder = mkdtempSync(join(tmpdir(), "otp-extension-test-"));
const make = (issuer, more = {}) => ({ id: crypto.randomUUID(), issuer, name: "tester@example.com", secret: toBase32(crypto.getRandomValues(new Uint8Array(20))), algorithm: "SHA-1", digits: 6, period: 30, ...more });
const fromPhone = [make("GitHub"), make("Example", { name: "한글 이름", digits: 8 }), make("Other", { algorithm: "SHA-256" })];
const onPage = make("Shop");
const many = [make("하나"), make("둘")];
const VAULT_PASSWORD = "made up vault password";

let server, browser, id, port, extension;

function qrImage(text, scale = 4) {
  const modules = qrModules(text);
  const side = (modules.length + 8) * scale;
  const pixels = [];
  modules.forEach((row, y) => row.forEach((on, x) => on && pixels.push(`<rect x="${x + 4}" y="${y + 4}" width="1" height="1"/>`)));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="0 0 ${modules.length + 8} ${modules.length + 8}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/>${pixels.join("")}</svg>`;
}

function fakeCamera(text) {
  const [width, height, scale] = [1280, 720, 6];
  const modules = qrModules(text);
  const light = Buffer.alloc(width * height, 235);
  const [left, top] = [(width - modules.length * scale) >> 1, (height - modules.length * scale) >> 1];
  modules.forEach((row, y) => row.forEach((on, x) => { if (on) for (let line = 0; line < scale; line++) light.fill(16, (top + y * scale + line) * width + left + x * scale, (top + y * scale + line) * width + left + (x + 1) * scale); }));
  const frame = Buffer.concat([Buffer.from("FRAME\n"), light, Buffer.alloc((width * height) / 2, 128)]);
  const path = join(folder, "camera.y4m");
  writeFileSync(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420jpeg\n`), frame, frame]));
  return path;
}

before(async () => {
  execFileSync(process.env.OPENSSL || "openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=test", "-keyout", join(folder, "key.pem"), "-out", join(folder, "cert.pem")], { stdio: "ignore" });
  server = createServer({ key: readFileSync(join(folder, "key.pem")), cert: readFileSync(join(folder, "cert.pem")) }, (request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(request.url === "/qr" ? qrImage(phoneLinks([onPage])[0].link) : request.url === "/many" ? qrImage(phoneLinks(many)[0].link) : "<p>빈 페이지</p>");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  port = server.address().port;
  browser = await launch(["--host-resolver-rules=MAP *.test 127.0.0.1", "--ignore-certificate-errors", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${fakeCamera(phoneLinks(fromPhone)[0].link)}`]);
  extension = testExtension(folder);
  ({ id } = await browser.send("Extensions.loadUnpacked", { path: extension }));
  const popup = await extensionPage("popup.html");
  assert.doesNotMatch(await text(popup), /^false$/m);
  await click(popup, "계정 추가");
  if (!qr.skip) {
    await click(popup, "이 페이지의 QR 읽기");
    await enterPasswords(popup, VAULT_PASSWORD, "another test password");
    await popup.until(() => document.querySelector("form [role=alert]")?.textContent.includes("두 비밀번호"));
    await enterPasswords(popup, VAULT_PASSWORD, VAULT_PASSWORD);
    await popup.until(() => document.querySelector(".menu b"));
  } else {
    const fixture = await extensionPage("fixture.html");
    await fixture.run(async (value) => (await import("./store.js")).unlock(value, true), VAULT_PASSWORD);
  }
  await browser.send("Target.closeTarget", { targetId: popup.targetId });
  if (!qr.skip) return;
  const page = await extensionPage("import.html");
  await page.run(async (accounts) => { await (await import("./store.js")).add(accounts); }, [...fromPhone, onPage]);
});

after(async () => {
  await browser?.close();
  server?.close();
  rmSync(folder, { recursive: true, force: true });
});

async function visit(path) {
  const url = `https://site.test:${port}${path}`;
  const page = await browser.open(url);
  await page.until(() => document.readyState === "complete" && location.protocol === "https:");
  const tab = (await browser.targets("tab")).find((one) => one.url === url);
  return { ...page, async popup() {
    // 앞에서 연 확장 창이 아직 닫히는 중이면 그 창을 잡게 된다.
    const popups = async () => (await browser.targets("page")).filter((one) => one.url.endsWith("/popup.html"));
    for (const { targetId } of await popups()) await browser.send("Target.closeTarget", { targetId }).catch(() => {});
    for (let left = 60; left > 0 && (await popups()).length; left--) await pause(50);
    await browser.send("Target.activateTarget", { targetId: page.targetId });
    await browser.send("Extensions.triggerAction", { id, targetId: tab.targetId });
    for (let left = 60; left > 0; left--) {
      const [target] = await popups();
      if (target) {
        const popup = await browser.attach(target.targetId);
        await popup.until(() => document.body?.childElementCount > 1);
        return popup;
      }
      await pause(50);
    }
    throw new Error("확장 창이 열리지 않음");
  }, close: () => browser.send("Target.closeTarget", { targetId: page.targetId }) };
}

const extensionPage = async (path) => {
  const page = await browser.open(`chrome-extension://${id}/${path}`);
  await page.until((name) => document.readyState === "complete" && (name.startsWith("import")
    ? !document.querySelector("#import").hidden
    : document.querySelector("header, main, [role=alert]")), path);
  return page;
};
const click = (popup, text) => popup.run((label) => { const found = [...document.querySelectorAll("button")].find((one) => one.textContent.includes(label) || one.title === label); if (!found) throw new Error(`단추 없음: ${label} / ${document.body.innerText}`); found.click(); }, text);
const text = (popup) => popup.run(() => document.body.innerText);
const readAccounts = async () => (await (await import("./store.js")).read()).accounts;
const setAccounts = async (accounts) => (await import("./store.js")).update(() => accounts);
const stored = async () => {
  const page = await extensionPage("fixture.html");
  const accounts = await page.run(readAccounts);
  await browser.send("Target.closeTarget", { targetId: page.targetId });
  return accounts;
};
// 시험하는 사이 30초가 넘어가면 바로 앞 코드도 맞다.
async function assertCode(shown, account) {
  const codes = await Promise.all([0, 30000].map((ago) => codeFor(account, Date.now() - ago)));
  assert.ok(codes.some((code) => shown.replace(/\s/g, "").includes(code)), `${shown} / ${codes}`);
}
const enterPasswords = (page, ...values) => page.run((given) => {
  const fields = document.querySelectorAll("form input[type=password]");
  for (const [index, value] of given.entries()) fields[index].value = value;
  document.querySelector("form").requestSubmit();
}, values);

async function assertRefused(popup, label) {
  const owner = (value) => popup.run((typed) => { document.querySelector('input[aria-label="보관함 비밀번호"]').value = typed; }, value);
  await owner("wrong vault password");
  await click(popup, label);
  await popup.until(() => document.querySelector("form [role=alert]")?.innerText.includes("맞지 않거나"));
  await owner(VAULT_PASSWORD);
}
const plain = (list) => list.map(({ issuer, name, secret, algorithm, digits, period }) => ({ issuer, name, secret, algorithm, digits, period }));

test("그린 QR을 크롬이 모든 크기에서 읽는다", qr, async () => {
  const page = await extensionPage("import.html");
  const lengths = [1, 20, 60, 100, 150, 230, 231, 330, 450, 620, 800, 1000, 1250, 1500, 1800, 2100, 2500, 2953];
  const wrong = await page.run(async (sizes) => {
    const { drawQr } = await import("./qr-draw.js");
    const { readCodes } = await import("./qr.js");
    const failed = [];
    for (const size of sizes) {
      const content = Array.from({ length: size }, (_, at) => String.fromCharCode(33 + ((at * 7 + size) % 90))).join("");
      const small = document.createElement("canvas");
      drawQr(small, content);
      const large = Object.assign(document.createElement("canvas"), { width: small.width * 6, height: small.width * 6 });
      const context = large.getContext("2d");
      context.imageSmoothingEnabled = false;
      context.drawImage(small, 0, 0, large.width, large.height);
      if ((await readCodes(large))[0] !== content) failed.push(size);
    }
    return failed;
  }, lengths);
  assert.deepEqual(wrong, []);
});

test("카메라에 비춘 QR의 계정을 저장하고 카메라를 끈다", qr, async () => {
  const page = await extensionPage("import.html#camera");
  await page.until(() => document.querySelector(".results").innerText.includes("3개 추가됨"));
  await page.until(() => document.querySelector("video").srcObject === null);
  assert.deepEqual(plain(await stored()), plain(fromPhone));
});

test("카메라가 없으면 까닭을 한 번만 알리고 다시 누를 수 있다", qr, async () => {
  const page = await browser.open("about:blank");
  await page.send("Page.enable");
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('', 'NotFoundError'); }" });
  await page.send("Page.navigate", { url: `chrome-extension://${id}/import.html#camera` });
  const shown = () => page.until(() => !document.querySelector("#problem")?.hidden && !document.querySelector("#start").hidden && document.querySelector("main").innerText);
  await shown();
  await page.run(() => document.querySelector("#start").click());
  assert.equal((await shown()).split("덮개").length, 2);
});

test("QR을 읽지 못하는 브라우저에서는 설정 키와 파일을 등록할 수 있다", async () => {
  const page = await browser.open("about:blank");
  await page.send("Page.enable");
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "delete globalThis.BarcodeDetector" });
  await page.send("Page.navigate", { url: `chrome-extension://${id}/popup.html` });
  await page.until(() => document.querySelector(".bar .icon"));
  await click(page, "계정 추가");
  assert.deepEqual(await page.run(() => [...document.querySelectorAll(".menu b")].map((one) => one.innerText)), ["설정 키 입력", "파일에서 가져오기"]);
  await page.send("Page.navigate", { url: `chrome-extension://${id}/import.html#camera` });
  await page.until(() => !document.querySelector("#import")?.hidden && document.querySelector(".drop span")?.textContent.startsWith("내보낸 파일"));
  assert.deepEqual(await page.run(() => ["#start", "#camera"].map((one) => document.querySelector(one).hidden)), [true, true]);
  await page.run(() => {
    const files = new DataTransfer();
    files.items.add(new File(["{}"], "backup.json", { type: "application/json" }));
    document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true }));
  });
  await page.until(() => document.querySelector("#password input"));
});

test("암호화된 파일을 여러 개 넣으면 하나씩 묻는다", async () => {
  const page = await extensionPage("import.html#file");
  await page.run(async () => {
    const { writeBackup } = await import("./backup.js");
    const files = new DataTransfer();
    for (const name of ["하나.json", "둘.json"]) files.items.add(new File([await writeBackup([], "made up test phrase")], name, { type: "application/json" }));
    document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true }));
  });
  await page.until(() => document.querySelector("#password").innerText.includes("하나.json"));
  await page.run(() => [...document.querySelectorAll("#password button")].find((one) => one.textContent === "취소").click());
  await page.until(() => document.querySelector("#password").innerText.includes("둘.json"));
});

test("캡처한 이미지를 다시 넣어도 두 번 저장하지 않는다", qr, async () => {
  const page = await extensionPage("import.html");
  await page.run(async (svg) => {
    const image = new Image();
    image.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
    canvas.getContext("2d").drawImage(image, 0, 0);
    const files = new DataTransfer();
    files.items.add(new File([await new Promise((done) => canvas.toBlob(done))], "qr.png", { type: "image/png" }));
    document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true }));
  }, qrImage(phoneLinks(fromPhone)[0].link));
  await page.until(() => document.querySelector(".results").innerText.includes("3개는 이미 있음"));
  assert.equal((await stored()).length, 3);
});

test("페이지의 QR을 읽어 더한다", qr, async () => {
  const page = await visit("/qr");
  const popup = await page.popup();
  await click(popup, "계정 추가");
  await click(popup, "이 페이지의 QR 읽기");
  await popup.until(() => document.body.innerText.includes("Shop 추가됨"));
  assert.deepEqual(plain(await stored()).at(-1), plain([onPage])[0]);
  await page.close();
});

test("페이지의 QR에 계정이 여러 개면 보여 주고 누른 뒤에 더한다", qr, async () => {
  const before = await stored();
  const page = await visit("/many");
  const popup = await page.popup();
  await click(popup, "계정 추가");
  await click(popup, "이 페이지의 QR 읽기");
  await popup.until(() => document.body.innerText.includes("계정 2개를 읽음"));
  assert.match(await text(popup), /하나[^]*둘/);
  assert.deepEqual(await popup.run(readAccounts), before);
  await click(popup, "2개 추가");
  await popup.until(() => document.body.innerText.includes("2개 추가됨"));
  assert.deepEqual((await popup.run(readAccounts)).slice(before.length).map(({ issuer }) => issuer), ["하나", "둘"]);
  await popup.run(setAccounts, before);
  await page.close();
});

test("이름만 보이고, 누르거나 검색해 Enter를 누르면 코드를 보이고 복사한다", async () => {
  const page = await visit("/none");
  const popup = await page.popup();
  assert.doesNotMatch((await text(popup)).replaceAll(" ", ""), new RegExp(await codeFor(fromPhone[2])));
  assert.equal(Math.abs(Number(await popup.run(() => document.querySelector(".clock").innerText)) - secondsLeft({ period: 30 })) % 29 <= 1, true);
  await popup.run(() => { window.copied = []; navigator.clipboard.writeText = async (code) => { window.copied.push(code); }; });
  await click(popup, "Other");
  const shown = await popup.until(() => [...document.querySelectorAll(".row .code:not([hidden])")].map((one) => one.innerText).join(""));
  await assertCode(shown, fromPhone[2]);
  await assertCode(await popup.until(() => window.copied[0]), fromPhone[2]);
  await popup.run(() => { const search = document.querySelector("input[type=search]"); const enter = () => search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); enter(); search.value = "git"; search.dispatchEvent(new Event("input")); enter(); });
  await assertCode(await popup.until(() => window.copied[1]), fromPhone[0]);
  assert.equal(await popup.run(() => window.copied.length), 2);
  await page.close();
});

test("뒤로 가면 알림 없는 첫 화면이 보인다", async () => {
  const popup = await extensionPage("popup.html");
  await popup.until(() => document.querySelector("input[type=search]"));
  const first = await text(popup);
  for (const name of ["계정 추가", "설정"]) {
    await click(popup, name);
    await click(popup, "뒤로");
    assert.equal(await popup.run(() => document.querySelector(".notice")?.innerText ?? ""), "", name);
  }
  assert.equal((await text(popup)).replace(/\d+/, ""), first.replace(/\d+/, ""));
});

test("내보낸 파일은 비밀번호로만 열린다", async () => {
  const page = await extensionPage("import.html");
  const secret = fromPhone[0].secret;
  const result = await page.run(async () => {
    const { readBackup, writeBackup } = await import("./backup.js");
    const { read } = await import("./store.js");
    const { accounts } = await read();
    const file = await writeBackup(accounts, "made up test phrase");
    const error = (work) => work.then(() => "열림", ({ message }) => message);
    const odd = await writeBackup([{ secret: "X" }], "made up test phrase");
    // 사이트 연결이 있던 0.1.15까지는 계정마다 주소가 함께 적혀 있다.
    const older = await readBackup(await writeBackup([{ ...accounts[0], hosts: ["site.test"] }], "made up test phrase"), "made up test phrase");
    return { older, odd: await error(readBackup(odd, "made up test phrase")), file, accounts, opened: await readBackup(file, "made up test phrase"), wrong: await error(readBackup(file, "made up test phrasf")), broken: await error(readBackup("{}", "x")), weaker: await error(readBackup(JSON.stringify({ ...JSON.parse(file), iterations: 1 }), "made up test phrase")), heavier: await error(readBackup(JSON.stringify({ ...JSON.parse(file), iterations: 4_000_000_000 }), "made up test phrase")), short: await error(writeBackup(accounts, "fourteen chars")) };
  });
  assert.deepEqual(plain(result.opened), plain(result.accounts));
  assert.deepEqual(plain(result.older), plain(result.accounts.slice(0, 1)));
  assert.match(result.odd, /깨져/);
  assert.equal(result.file.includes(secret), false);
  assert.match(result.wrong, /맞지 않거나/);
  assert.match(result.weaker, /아님/);
  assert.match(result.heavier, /아님/);
  assert.match(result.broken, /아님/);
  assert.match(result.short, /15자/);
});

test("계정 관리에서 끌거나 화살표로 순서를 바꾼다", async () => {
  const names = async () => (await stored()).map((account) => account.issuer);
  const before = await names();
  // 화면 없는 크롬은 확장 창에 마우스를 보내지 못해 탭으로 연다.
  const popup = await extensionPage("popup.html");
  await popup.until(() => document.body.childElementCount > 1);
  await click(popup, "설정");
  await click(popup, "계정 관리");
  const spots = await popup.run(() => [...document.querySelectorAll(".grip")].map((grip) => { const { x, y, width, height } = grip.getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2 }; }));
  const mouse = (type, { x, y }) => popup.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  await mouse("mousePressed", spots[3]);
  for (const spot of [spots[2], spots[1], spots[0]]) await mouse("mouseMoved", spot);
  await mouse("mouseReleased", spots[0]);
  await popup.until(() => !document.querySelector(".dragging"));
  await pause(150);
  const dragged = [before[3], ...before.slice(0, 3)];
  assert.deepEqual(await names(), dragged);
  await popup.run(() => { const [first] = document.querySelectorAll(".grip"); for (let step = 0; step < 3; step++) first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
  await pause(200);
  assert.deepEqual(await names(), before);
});

test("다른 확장이 내보낸 글에서 없는 계정만 더한다", async () => {
  const before = await stored();
  const page = await extensionPage("import.html");
  await page.run((content) => {
    const files = new DataTransfer();
    files.items.add(new File([content], "authenticator.txt", { type: "text/plain" }));
    document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true }));
  }, [make("다른 이름", { secret: fromPhone[0].secret }), make("새 계정")].map((account) => phoneLinks([account])[0].link).join("\n"));
  await page.until(() => document.querySelector(".results").innerText.includes("1개 추가됨, 1개는 이미 있음"));
  assert.deepEqual((await stored()).map((account) => account.issuer), [...before.map((account) => account.issuer), "새 계정"]);
  await page.run(setAccounts, before);
});

test("화면에서 내보낸 파일로 지운 계정을 되살린다", async () => {
  await browser.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: folder });
  const before = await stored();
  const page = await visit("/none");
  const popup = await page.popup();
  await click(popup, "설정");
  await click(popup, "암호화된 파일로 내보내기");
  const look = () => popup.run(() => { const [first, again, made] = document.querySelectorAll("input"); return { fields: [first.value, again.value], made: made?.value, type: made?.type, copied: window.copied }; });
  await popup.run(() => { window.copied = []; navigator.clipboard.writeText = async (value) => { window.copied.push(value); }; });
  await click(popup, "랜덤 비밀번호 생성");
  const made = await look();
  assert.deepEqual([made.fields, made.type, made.copied], [["", ""], "password", []]);
  await click(popup, "비밀번호 보기");
  assert.equal((await look()).type, "text");
  await click(popup, "비밀번호 가리기");
  await click(popup, "복사하고 적용");
  assert.deepEqual(await look(), { ...made, fields: [made.made, made.made], copied: [made.made] });
  // 복사가 끝나기 전에 재생성하면 이전 비밀번호를 적용하지 않는다.
  await popup.run(() => { const write = navigator.clipboard.writeText; navigator.clipboard.writeText = async () => { navigator.clipboard.writeText = write; await new Promise((done) => { window.finish = done; }); }; });
  await click(popup, "복사하고 적용함");
  await click(popup, "재생성");
  await popup.run(async () => { window.finish(); await new Promise((done) => setTimeout(done, 20)); });
  const renewed = await look();
  assert.notEqual(renewed.made, made.made);
  assert.deepEqual([renewed.fields, renewed.type], [["", ""], "password"]);
  await click(popup, "복사하고 적용");
  assert.deepEqual((await look()).copied, [made.made, renewed.made]);
  const saved = () => readdirSync(folder).find((name) => name.endsWith(".json"));
  await assertRefused(popup, "내보내기");
  assert.equal(saved(), undefined);
  await click(popup, "내보내기");
  await popup.until(() => document.body.innerText.includes("다운로드를 시작함"));
  for (let left = 60; !saved() && left > 0; left--) await pause(50);
  await page.close();

  const importer = await extensionPage("import.html#file");
  await importer.run(async (content) => {
    await (await import("./store.js")).update(() => []);
    const files = new DataTransfer();
    files.items.add(new File([content], "backup.json", { type: "application/json" }));
    document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true }));
  }, readFileSync(join(folder, saved()), "utf8"));
  const enter = async (value) => { await importer.until(() => document.querySelector("#password input")); await importer.run((typed) => { document.querySelector("#password input").value = typed; document.querySelector("#password form").requestSubmit(); }, value); };
  await enter(made.made);
  await importer.until(() => document.querySelector("#password").innerText.includes("맞지 않거나"));
  await enter(renewed.made);
  await importer.until(() => document.querySelector(".results").innerText.includes("추가됨"));
  const withoutId = (list) => list.map((account) => ({ ...account, id: "" }));
  assert.deepEqual(withoutId(await stored()), withoutId(before));
});

test("폰으로 옮기는 QR을 다시 읽으면 같은 계정이다", qr, async () => {
  const page = await visit("/none");
  const popup = await page.popup();
  await click(popup, "설정");
  await click(popup, "폰으로 옮기기");
  await popup.run(() => document.querySelectorAll("input[type=checkbox]").forEach((box) => box.click()));
  await assertRefused(popup, "QR 보기");
  assert.equal(await popup.run(() => document.querySelector("canvas")), null);
  await click(popup, "QR 보기");
  await popup.until(() => document.querySelector("canvas"));
  const read = await popup.run(async () => {
    const small = document.querySelector("canvas");
    const large = Object.assign(document.createElement("canvas"), { width: small.width * 6, height: small.width * 6 });
    const context = large.getContext("2d");
    context.imageSmoothingEnabled = false;
    context.drawImage(small, 0, 0, large.width, large.height);
    return (await import("./qr.js")).readCodes(large);
  });
  assert.deepEqual(plain(readQr(read[0]).accounts), plain([...fromPhone, onPage]));
  await page.close();
});

test("바깥으로 요청을 보내지 못한다", async () => {
  const page = await extensionPage("import.html");
  assert.equal(await page.run((at) => fetch(`https://site.test:${at}/`, { mode: "no-cors" }).then(() => "됨", () => "막힘"), port), "막힘");
});

test("바깥 주소나 연결하는 코드가 없고, 권한이 늘지 않았다", () => {
  const root = fileURLToPath(new URL("../extension/", import.meta.url));
  assert.deepEqual(JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")).permissions, ["activeTab", "storage", "nativeMessaging"]);
  for (const name of readdirSync(root).filter((one) => /\.(js|html|css)$/.test(one))) {
    const source = readFileSync(join(root, name), "utf8").replaceAll("http://www.w3.org/2000/svg", "");
    assert.doesNotMatch(source, /(https?|wss?):\/\/|\bfetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|RTCPeerConnection|window\.open|location\.(href|assign|replace)|innerHTML/, name);
  }
});

test("계정 50개에서 100ms 안에 첫 화면을 그린다", async (context) => {
  const setup = await extensionPage("import.html");
  await setup.run(async (accounts) => { await (await import("./store.js")).add(accounts); }, Array.from({ length: 50 }, (_, at) => make(`Service ${at}`)));
  const times = [];
  for (let round = 0; round < 7; round++) {
    const page = await visit("/none");
    const popup = await page.popup();
    times.push(await popup.until(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime));
    await page.close();
  }
  times.sort((a, b) => a - b);
  context.diagnostic(`가운데 값 ${Math.round(times[3])}ms, 가장 느린 값 ${Math.round(times[6])}ms`);
  assert.ok(times[3] < 100, times.join(", "));
});

test("브라우저를 다시 켜면 팝업과 가져오기 탭이 모두 잠기며 비밀번호는 한 번만 입력한다", async () => {
  const before = await stored();
  const { profile } = browser;
  await browser.close({ keepProfile: true });
  browser = await launch([], profile);
  assert.equal((await browser.send("Extensions.loadUnpacked", { path: extension })).id, id);
  const popup = await extensionPage("popup.html");
  await popup.until(() => document.body.innerText.includes("보관함 열기"));
  assert.equal(await popup.run(() => document.querySelector('input[type="search"]')), null);
  const importer = await browser.open(`chrome-extension://${id}/import.html#file`);
  await importer.until(() => document.querySelector("#unlock input"));
  assert.equal(await importer.run(() => document.querySelector("#import").hidden), true);
  await enterPasswords(popup, "wrong vault password");
  await popup.until(() => [...document.querySelectorAll("button:not([hidden])")].some((button) => button.textContent === "비밀번호를 잊음"));
  await enterPasswords(popup, VAULT_PASSWORD);
  await popup.until(() => document.querySelector('input[type="search"]'));
  const ready = await extensionPage("import.html#file");
  assert.equal(await ready.run(() => document.querySelector("#unlock").hidden), true);
  assert.deepEqual(await stored(), before);
});

test("비밀번호 분실 도움말에서 돌아가면 계정이 보존되고 새 비밀번호를 확정해야 빈 보관함이 열린다", async () => {
  const before = await stored();
  const page = await extensionPage("fixture.html");
  await page.run(() => chrome.storage.session.clear());
  const popup = await extensionPage("popup.html");
  await enterPasswords(popup, "wrong vault password");
  await popup.until(() => document.querySelector("form [role=alert]")?.innerText.includes("맞지 않거나"));
  await click(popup, "비밀번호를 잊음");
  assert.doesNotMatch(await text(popup), /^false$/m);
  await click(popup, "지우고 새로 시작");
  await click(popup, "뒤로");
  await click(popup, "뒤로");
  await enterPasswords(popup, VAULT_PASSWORD);
  await popup.until(() => document.querySelector('input[type="search"]'));
  assert.deepEqual(await stored(), before);

  await page.run(() => chrome.storage.session.clear());
  const locked = await extensionPage("popup.html");
  await enterPasswords(locked, "wrong vault password");
  await locked.until(() => document.querySelector("form [role=alert]")?.innerText.includes("맞지 않거나"));
  await click(locked, "비밀번호를 잊음");
  await click(locked, "지우고 새로 시작");
  const replacement = "replacement test password";
  await enterPasswords(locked, replacement, "another test password");
  await locked.until(() => document.querySelector("form [role=alert]")?.innerText.includes("두 비밀번호가 다름"));
  await enterPasswords(locked, replacement, replacement);
  await locked.until(() => document.querySelector('input[type="search"]'));
  assert.deepEqual(await stored(), []);
  assert.deepEqual(await page.run(() => chrome.storage.local.get()), {});
});

test("새 설치에서 백업 없이 설정 키로 첫 계정을 등록한다", async () => {
  const fresh = await launch();
  try {
    const { id: freshId } = await fresh.send("Extensions.loadUnpacked", { path: extension });
    const popup = await fresh.open(`chrome-extension://${freshId}/popup.html`);
    await popup.until(() => document.querySelector(".menu b"));
    await click(popup, "설정 키 입력");
    await popup.until(() => document.querySelector("h1")?.textContent === "보관함 비밀번호 만들기");
    await enterPasswords(popup, VAULT_PASSWORD, VAULT_PASSWORD);
    await popup.until(() => document.querySelector("h1")?.textContent === "설정 키 입력");
    const fill = (secret) => popup.run((value) => {
      document.querySelector('input[aria-label="계정 이름"]').value = "Manual fixture";
      document.querySelector('input[aria-label="설정 키"]').value = value;
      document.querySelector("form").requestSubmit();
    }, secret);
    await fill("test0");
    await popup.until(() => document.querySelector("form [role=alert]")?.innerText.includes("영문과 숫자 2~7"));
    assert.deepEqual(await popup.run(readAccounts), []);
    const account = make("Manual fixture", { name: "" });
    await fill(account.secret.toLowerCase().replace(/(.{4})(?=.)/g, "$1 - "));
    await popup.until(() => document.querySelector('[role="status"]')?.textContent === "Manual fixture 추가됨");
    assert.deepEqual(plain(await popup.run(readAccounts)), plain([account]));
    assert.deepEqual(await popup.run(() => chrome.storage.local.get()), {});
  } finally {
    await fresh.close();
  }
});
