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
const make = (issuer, more = {}) => ({ id: crypto.randomUUID(), issuer, name: "tester@example.com", secret: toBase32(crypto.getRandomValues(new Uint8Array(20))), algorithm: "SHA-1", digits: 6, period: 30, hosts: [], ...more });
const fromPhone = [make("GitHub"), make("Example", { name: "한글 이름", digits: 8 }), make("Other", { algorithm: "SHA-256" })];
const onPage = make("Shop");
const many = [make("하나"), make("둘")];

const pages = {
  "/one": `<input name=q><input id=code autocomplete=one-time-code>`,
  "/named": `<input type=email value=a><label>인증번호 <input id=code></label>`,
  "/split": Array.from({ length: 6 }, () => `<input class=box maxlength=1>`).join(""),
  "/none": `<p>칸 없음</p>`,
  "/grid": `${Array.from({ length: 6 }, () => `<input class=box maxlength=1 value=x>`).join("")}<input id=code autocomplete=one-time-code>`,
  "/letters": `${Array.from({ length: 6 }, () => `<input class=box maxlength=1 value=x>`).join("")}<input name=q>`,
  "/sandbox": `<input id=code autocomplete=one-time-code>`,
  "/inner": `<input id=code autocomplete=one-time-code>`,
  "/shadow": `<div id=host></div><script>host.attachShadow({mode:"open"}).innerHTML='<input id=code autocomplete=one-time-code>'</script>`,
};
let server, browser, id, port;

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
    if (request.url === "/sandbox") response.setHeader("content-security-policy", "sandbox allow-scripts");
    response.end(request.url === "/qr" ? qrImage(phoneLinks([onPage])[0].link) : request.url === "/many" ? qrImage(phoneLinks(many)[0].link) : request.url === "/frame" ? `<iframe src="https://inner.test:${port}/inner"></iframe>` : pages[request.url] ?? "");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  port = server.address().port;
  browser = await launch(["--host-resolver-rules=MAP *.test 127.0.0.1", "--ignore-certificate-errors", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${fakeCamera(phoneLinks(fromPhone)[0].link)}`]);
  ({ id } = await browser.send("Extensions.loadUnpacked", { path: testExtension(folder) }));
  if (!qr.skip) return;
  const page = await extensionPage("import.html");
  await page.run(async (accounts) => { await (await import("./store.js")).add(accounts); }, [...fromPhone, onPage]);
});

after(async () => {
  await browser?.close();
  server?.close();
  rmSync(folder, { recursive: true, force: true });
});

async function visit(path, host = "github.test") {
  const url = `https://${host}:${port}${path}`;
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
  await page.until(() => document.readyState === "complete" && document.body.childElementCount > 0);
  return page;
};
const click = (popup, text) => popup.run((label) => { const found = [...document.querySelectorAll("button")].find((one) => one.textContent.includes(label) || one.title === label); if (!found) throw new Error(`단추 없음: ${label} / ${document.body.innerText}`); found.click(); }, text);
const text = (popup) => popup.run(() => document.body.innerText);
const stored = async () => { const page = await extensionPage("import.html"); const { accounts } = await page.run(() => chrome.storage.local.get()); await browser.send("Target.closeTarget", { targetId: page.targetId }); return accounts ?? []; };
// 시험하는 사이 30초가 넘어가면 바로 앞 코드도 맞다.
async function assertCode(shown, account) {
  const codes = await Promise.all([0, 30000].map((ago) => codeFor(account, Date.now() - ago)));
  assert.ok(codes.some((code) => shown.replace(/\s/g, "").includes(code)), `${shown} / ${codes}`);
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

test("QR을 읽지 못하는 브라우저에서도 가져오기 화면이 열린다", async () => {
  const page = await browser.open("about:blank");
  await page.send("Page.enable");
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "delete globalThis.BarcodeDetector" });
  await page.send("Page.navigate", { url: `chrome-extension://${id}/import.html#file` });
  await page.until(() => !document.querySelector("#start").hidden);
  await page.run(() => {
    const files = new DataTransfer();
    files.items.add(new File(["{}"], "backup.json", { type: "application/json" }));
    document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true }));
  });
  await page.until(() => document.querySelector("#password input"));
  await page.run(() => { navigator.mediaDevices.getUserMedia = () => { throw new Error("켜면 안 됨"); }; document.querySelector("#start").click(); });
  assert.match(await page.until(() => !document.querySelector("#problem").hidden && document.querySelector("#problem").innerText), /QR을 읽지 못함/);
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

test("페이지의 QR을 읽어 그 사이트에 연결한다", qr, async () => {
  const page = await visit("/qr", "shop.test");
  const popup = await page.popup();
  await click(popup, "계정 추가");
  await click(popup, "이 페이지의 QR 읽기");
  await popup.until(() => document.body.innerText.includes("Shop 추가됨"));
  const saved = (await stored()).find((one) => one.issuer === "Shop");
  assert.equal(saved.secret, onPage.secret);
  assert.deepEqual(saved.hosts, [`shop.test:${port}`]);
  await page.close();
});

test("페이지의 QR에 계정이 여러 개면 보여 주고 누른 뒤에 더한다", qr, async () => {
  const before = await stored();
  const page = await visit("/many", "shop.test");
  const popup = await page.popup();
  await click(popup, "계정 추가");
  await click(popup, "이 페이지의 QR 읽기");
  await popup.until(() => document.body.innerText.includes("계정 2개를 읽음"));
  assert.match(await text(popup), /하나[^]*둘/);
  assert.deepEqual((await popup.run(() => chrome.storage.local.get())).accounts, before);
  await click(popup, "2개 추가");
  await popup.until(() => document.body.innerText.includes("2개 추가됨"));
  assert.deepEqual((await popup.run(() => chrome.storage.local.get())).accounts.slice(before.length).map(({ issuer, hosts }) => [issuer, hosts]), [["하나", []], ["둘", []]]);
  await popup.run((accounts) => chrome.storage.local.set({ accounts }), before);
  await page.close();
});

test("이미 다른 곳에 연결된 계정의 QR은 확인 없이 연결하지 않는다", qr, async () => {
  const page = await visit("/qr", "other.test");
  const popup = await page.popup();
  await click(popup, "계정 추가");
  await click(popup, "이 페이지의 QR 읽기");
  await popup.until(() => document.body.innerText.includes("에 연결되어 있음"));
  assert.deepEqual((await stored()).find((one) => one.issuer === "Shop").hosts, [`shop.test:${port}`]);
  await page.close();
});

test("이름만 비슷하거나 이용자에게 나눠 주는 주소에서는 계정을 권하지 않는다", async () => {
  for (const [host, count] of [["github.test", 1], ["www.github.test", 1], ["someone.github.test", 0], ["git-hub.test", 0], ["github.evil.test", 0]]) {
    const page = await visit("/one", host);
    assert.equal(await (await page.popup()).run(() => document.querySelectorAll(".site").length), count, host);
    await page.close();
  }
});

test("처음에는 계정을 연결하고, 그 뒤로는 Enter로 채운다", async () => {
  let page = await visit("/one");
  let popup = await page.popup();
  assert.equal(await popup.run(() => document.querySelector(".site .main").disabled && !document.getElementById("enter")), true);
  await popup.run(() => document.querySelector(".site input[type=radio]").click());
  await click(popup, "연결하고 채우기");
  await assertCode(await page.until(() => document.querySelector("#code").value), fromPhone[0]);
  assert.equal(await page.run(() => document.querySelector("[name=q]").value), "");
  await page.close();

  page = await visit("/one");
  popup = await page.popup();
  await assertCode(await text(popup), fromPhone[0]);
  await popup.run(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await assertCode(await page.until(() => document.querySelector("#code").value), fromPhone[0]);
  await page.close();
});

test("나머지 계정은 이름만 보이고, 누르면 코드가 보인다", async () => {
  const page = await visit("/none");
  const popup = await page.popup();
  assert.doesNotMatch((await text(popup)).replaceAll(" ", ""), new RegExp(await codeFor(fromPhone[2])));
  assert.equal(Math.abs(Number(await popup.run(() => document.querySelector(".clock").innerText)) - secondsLeft({ period: 30 })) % 29 <= 1, true);
  await click(popup, "Other");
  const shown = await popup.until(() => [...document.querySelectorAll(".row .code:not([hidden])")].map((one) => one.innerText).join(""));
  await assertCode(shown, fromPhone[2]);
  await page.close();
});

for (const [path, read] of [
  ["/named", () => document.querySelector("#code").value],
  ["/split", () => [...document.querySelectorAll(".box")].map((one) => one.value).join("")],
  ["/shadow", () => document.querySelector("#host").shadowRoot.querySelector("#code").value],
]) test(`${path} 모양의 칸을 채운다`, async () => {
  const page = await visit(path);
  await click(await page.popup(), "채우기");
  await assertCode(await page.until(read), fromPhone[0]);
  await page.close();
});

test("인증 코드 칸이 따로 있으면 한 글자 칸은 건드리지 않는다", async () => {
  const boxes = () => [...document.querySelectorAll(".box")].map((one) => one.value).join("");
  let page = await visit("/grid");
  await click(await page.popup(), "채우기");
  await assertCode(await page.until(() => document.querySelector("#code").value), fromPhone[0]);
  assert.equal(await page.run(boxes), "xxxxxx");
  await page.close();
  page = await visit("/letters");
  const popup = await page.popup();
  await click(popup, "채우기");
  await popup.until(() => document.body.innerText.includes("입력 칸을 찾지 못해 복사함"));
  assert.equal(await page.run(boxes), "xxxxxx");
  await page.close();
});

test("창을 연 뒤 다른 화면에서 연결을 끊으면 채우지 않는다", async () => {
  const before = await stored();
  const page = await visit("/one");
  const popup = await page.popup();
  await popup.run(async () => { const { accounts } = await chrome.storage.local.get(); await chrome.storage.local.set({ accounts: accounts.map((one) => ({ ...one, hosts: [] })) }); });
  await click(popup, "채우기");
  await popup.until(() => document.body.innerText.includes("그사이 연결이 바뀌어"));
  assert.equal(await page.run(() => document.querySelector("#code").value), "");
  await popup.run((accounts) => chrome.storage.local.set({ accounts }), before);
  await page.close();
});

test("다른 사이트의 틀에 든 칸은 채우지 않고 복사한다", async () => {
  const page = await visit("/frame");
  const popup = await page.popup();
  await click(popup, "채우기");
  await popup.until(() => document.body.innerText.includes("입력 칸을 찾지 못해 복사함"));
  const inner = (await browser.targets("iframe")).find((one) => one.url.endsWith("/inner"));
  assert.equal(await (await browser.attach(inner.targetId)).run(() => document.querySelector("#code").value), "");
  await page.close();
});

test("비슷한 주소에서는 연결된 계정으로 보지 않는다", async () => {
  for (const host of ["github.test.evil.test", "github.evil.test", "other.evil.test", "www.github.test", "githud.test"]) {
    const page = await visit("/one", host);
    const popup = await page.popup();
    assert.equal(await popup.run(() => document.querySelectorAll(".site").length), 0, host);
    await page.close();
  }
});

test("다른 곳에 연결한 계정은 한 번 더 확인하고 연결한다", async () => {
  const page = await visit("/one", "github.evil.test");
  const popup = await page.popup();
  await click(popup, "계정 연결");
  await click(popup, "GitHub");
  assert.match(await text(popup), /github\.test.*에 연결되어 있음/);
  assert.equal((await stored()).find((one) => one.issuer === "GitHub").hosts.length, 1);
  await page.close();
});

test("사이트가 격리한 문서에는 채우지도 복사하지도 않는다", async () => {
  const page = await visit("/sandbox");
  const popup = await page.popup();
  await popup.run(() => { window.copied = 0; navigator.clipboard.writeText = async () => { window.copied += 1; }; });
  await click(popup, "채우기");
  await popup.until(() => document.body.innerText.includes("채울 수 없는 페이지"));
  assert.equal(await popup.run(() => window.copied), 0);
  assert.equal(await page.run(() => document.querySelector("#code").value), "");
  await page.close();
});

test("고르는 사이 다른 사이트로 바뀌면 채우지도 복사하지도 않는다", async () => {
  const page = await visit("/one");
  const popup = await page.popup();
  await page.send("Page.navigate", { url: `https://evil.test:${port}/one` });
  await page.until(() => location.host.startsWith("evil") && document.readyState === "complete");
  await popup.run(() => { window.copied = 0; navigator.clipboard.writeText = async () => { window.copied += 1; }; });
  await click(popup, "채우기");
  await popup.until(() => document.body.innerText.includes("채울 수 없는 페이지"));
  assert.equal(await popup.run(() => window.copied), 0);
  assert.equal(await page.run(() => document.querySelector("#code").value), "");
  await page.close();
});

test("웹페이지에 넣은 코드는 저장한 키를 읽지 못한다", async () => {
  const page = await visit("/one");
  const popup = await page.popup();
  const answer = await popup.run(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => chrome.storage.local.get().then((all) => JSON.stringify(all), (error) => `막힘: ${error.message}`) });
    return result;
  });
  assert.match(answer, /^막힘/);
  await page.close();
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
    return { odd: await error(readBackup(odd, "made up test phrase")), file, accounts, opened: await readBackup(file, "made up test phrase"), wrong: await error(readBackup(file, "made up test phrasf")), broken: await error(readBackup("{}", "x")), weaker: await error(readBackup(JSON.stringify({ ...JSON.parse(file), iterations: 1 }), "made up test phrase")), heavier: await error(readBackup(JSON.stringify({ ...JSON.parse(file), iterations: 4_000_000_000 }), "made up test phrase")), short: await error(writeBackup(accounts, "fourteen chars")) };
  });
  assert.deepEqual(plain(result.opened), plain(result.accounts));
  assert.deepEqual(result.opened.map((one) => one.hosts), result.accounts.map((one) => one.hosts));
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
  await page.run((list) => chrome.storage.local.set({ accounts: list }), before);
});

test("화면에서 내보낸 파일로 지운 계정을 되살린다", async () => {
  await browser.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: folder });
  const before = await stored();
  const page = await visit("/none");
  const popup = await page.popup();
  await click(popup, "설정");
  await click(popup, "암호화된 파일로 내보내기");
  await popup.run(() => { for (const input of document.querySelectorAll("input")) input.value = "made up test phrase"; document.querySelector("form").requestSubmit(); });
  await popup.until(() => document.body.innerText.includes("다운로드를 시작함"));
  const saved = () => readdirSync(folder).find((name) => name.endsWith(".json"));
  for (let left = 60; !saved() && left > 0; left--) await pause(50);
  await page.close();

  const importer = await extensionPage("import.html#file");
  await importer.run(async (content) => {
    await chrome.storage.local.clear();
    const files = new DataTransfer();
    files.items.add(new File([content], "backup.json", { type: "application/json" }));
    document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true }));
  }, readFileSync(join(folder, saved()), "utf8"));
  const enter = async (value) => { await importer.until(() => document.querySelector("#password input")); await importer.run((typed) => { document.querySelector("#password input").value = typed; document.querySelector("#password form").requestSubmit(); }, value); };
  await enter("wrong phrase typed");
  await importer.until(() => document.querySelector("#password").innerText.includes("맞지 않거나"));
  await enter("made up test phrase");
  await importer.until(() => document.querySelector(".results").innerText.includes("추가됨"));
  const withoutId = (list) => list.map((account) => ({ ...account, id: "" }));
  assert.deepEqual(withoutId(await stored()), withoutId(before));

  // 연결을 끊은 뒤 예전 파일을 다시 넣어도 끊은 채로 있다.
  await importer.run(async (content) => {
    const { accounts } = await chrome.storage.local.get();
    await chrome.storage.local.set({ accounts: accounts.map((one) => ({ ...one, hosts: [] })) });
    const files = new DataTransfer();
    files.items.add(new File([content], "backup.json", { type: "application/json" }));
    document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true }));
  }, readFileSync(join(folder, saved()), "utf8"));
  await enter("made up test phrase");
  await importer.until(() => document.querySelector(".results").innerText.includes("이미 있음"));
  assert.deepEqual((await stored()).flatMap((account) => account.hosts), []);
});

test("폰으로 옮기는 QR을 다시 읽으면 같은 계정이다", qr, async () => {
  const page = await visit("/none");
  const popup = await page.popup();
  await click(popup, "설정");
  await click(popup, "폰으로 옮기기");
  await popup.run(() => document.querySelectorAll("input[type=checkbox]").forEach((box) => box.click()));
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
  assert.equal(await page.run((at) => fetch(`https://github.test:${at}/one`, { mode: "no-cors" }).then(() => "됨", () => "막힘"), port), "막힘");
});

test("바깥 주소나 연결하는 코드가 없다", () => {
  const root = fileURLToPath(new URL("../extension/", import.meta.url));
  for (const name of readdirSync(root).filter((one) => /\.(js|html|css)$/.test(one))) {
    const source = readFileSync(join(root, name), "utf8").replaceAll("http://www.w3.org/2000/svg", "").replaceAll("https://${host}", "");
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
