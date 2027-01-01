import { readBackup } from "./backup.js";
import { QrError, readLines, readQr } from "./otp.js";
import { canRead, readCodes, readImage } from "./qr.js";
import * as store from "./store.js";
import { form, h, password, vaultScreen } from "./ui.js";

const at = (selector) => document.querySelector(selector);
const results = at(".results");
const camera = at("#camera");
const video = at("video");
const status = at("#camera .message");
const problem = at("#problem");
const seen = new Set();
const batches = new Map();

const CAMERA_PROBLEMS = {
  NotFoundError: "쓸 수 있는 카메라가 없음. 맥북 덮개가 닫혀 있으면 연 뒤 다시 누름",
  NotAllowedError: "카메라 권한이 꺼져 있음. 주소창의 카메라 아이콘이나 맥의 시스템 설정에서 허용한 뒤 다시 누름",
  NotReadableError: "카메라를 읽을 수 없음. 맥북 덮개를 열거나, 카메라를 쓰는 다른 앱을 닫은 뒤 다시 누름",
};

const report = (text, bad = false) => results.prepend(h("li", { className: bad ? "message bad" : "" }, text));

async function save(accounts, skipped = [], broken = 0) {
  const { count } = await store.add(accounts);
  const same = accounts.length - count;
  report([count && `${count}개 추가됨`, same && `${same}개는 이미 있음`, skipped.length && `지원하지 않는 방식이라 뺀 계정: ${skipped.join(", ")}`, broken && `읽지 못한 줄 ${broken}개`].filter(Boolean).join(", ") || "가져올 계정이 없음", skipped.length + broken > 0);
}

async function readText(text) {
  if (seen.has(text)) return false;
  const { accounts, skipped, batch } = readQr(text);
  await save(accounts, skipped);
  seen.add(text);
  if (!batch || batch.size <= 1) return true;
  const read = batches.get(batch.id) ?? new Set();
  batches.set(batch.id, read.add(batch.index));
  status.textContent = `QR ${batch.size}장 가운데 ${read.size}장 읽음`;
  return read.size >= batch.size;
}

function stopCamera() {
  for (const track of video.srcObject?.getTracks() ?? []) track.stop();
  video.srcObject = null;
  camera.hidden = true;
  at("#start").hidden = false;
}

async function scan() {
  if (!video.srcObject) return;
  let finished = false;
  try {
    for (const text of await readCodes(video)) finished = (await readText(text)) || finished;
  } catch (error) {
    if (!(error instanceof QrError)) return cameraProblem(error.message);
    status.textContent = error.message;
  }
  if (finished) stopCamera();
  else video.requestVideoFrameCallback(scan);
}

function cameraProblem(text) {
  stopCamera();
  problem.textContent = text;
  problem.hidden = false;
}

async function startCamera() {
  at("#start").hidden = true;
  problem.hidden = true;
  camera.hidden = false;
  status.textContent = "폰 화면의 QR을 카메라에 비춤. 잘 읽히지 않으면 계정을 서너 개씩 나눠 내보냄";
  try {
    video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 } } });
    await video.play();
    video.requestVideoFrameCallback(scan);
  } catch (error) {
    cameraProblem(CAMERA_PROBLEMS[error.name] ?? `카메라를 켤 수 없음(${error.name})`);
  }
}

// 여러 파일이면 앞 파일을 가져오거나 취소한 뒤 다음 파일을 묻는다.
const askPassword = (file, text) => new Promise((done) => {
  const close = () => { body.remove(); done(); };
  const input = password("파일의 비밀번호", { autofocus: true });
  const body = form([h("b", {}, file.name), input, h("button", { className: "main" }, "가져오기"), h("button", { className: "plain", type: "button", onclick: () => close() }, "취소")], async () => {
    await save(await readBackup(text, input.value));
    close();
  });
  at("#password").replaceChildren(body);
  input.focus();
});

async function readFile(file) {
  if (!file.type.startsWith("image/")) {
    const text = await file.text();
    if (!/^otpauth/m.test(text)) return askPassword(file, text);
    const { accounts, skipped, broken } = readLines(text);
    return save(accounts, skipped, broken).catch((error) => report(`${file.name}: ${error.message}`, true));
  }
  const url = URL.createObjectURL(file);
  try {
    const texts = await readImage(url);
    if (!texts.length) report(`${file.name}: QR을 찾지 못함`, true);
    for (const text of texts) {
      if (seen.has(text)) report(`${file.name}: 이미 읽은 QR임`);
      else await readText(text);
    }
  } catch (error) {
    report(`${file.name}: ${error instanceof QrError || error instanceof store.StoreError ? error.message : "이미지를 열 수 없음"}`, true);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function readFiles(files) {
  for (const file of files) await readFile(file);
}

const drop = at(".drop");
at("input[type=file]").addEventListener("change", async ({ target }) => { await readFiles([...target.files]); target.value = ""; });
const importer = at("#import");
addEventListener("paste", (event) => { if (!importer.hidden) readFiles([...event.clipboardData.files]); });
addEventListener("dragover", (event) => { event.preventDefault(); if (!importer.hidden) drop.classList.add("over"); });
addEventListener("dragleave", () => drop.classList.remove("over"));
addEventListener("drop", (event) => { event.preventDefault(); drop.classList.remove("over"); if (!importer.hidden) readFiles([...event.dataTransfer.files]); });
at("#start").addEventListener("click", startCamera);

function showImporter() {
  importer.hidden = false;
  if (!canRead) at(".drop span").textContent = "맥에서 내보낸 파일을 끌어다 놓거나, 붙여넣음";
  else if (location.hash === "#camera") startCamera();
  else at("#start").hidden = false;
}

function showUnlock(setup, canReset = false) {
  const unlock = at("#unlock");
  const finish = async () => {
    await store.read();
    unlock.replaceChildren();
    unlock.hidden = true;
    showImporter();
  };
  unlock.hidden = false;
  vaultScreen(setup, canReset, {
    unlock: async (value) => { await store.unlock(value, setup); await finish(); },
    reset: async (value) => { await store.resetVault(value); await finish(); },
    mount: (title, body, previous) => {
      const back = previous && h("button", { className: "plain", type: "button", onclick: previous }, "뒤로");
      unlock.replaceChildren(h("h2", {}, title), body, ...(back ? [back] : []));
      (unlock.querySelector("input, button") ?? unlock.querySelector("h2")).focus();
    },
  });
}

try {
  const { setup } = await store.read();
  if (setup) showUnlock(true);
  else showImporter();
} catch (error) {
  if (error instanceof store.VaultLocked) showUnlock(error.setup, error.canReset);
  else {
    const message = at("#storage-problem");
    message.textContent = error.message;
    message.hidden = false;
  }
}
