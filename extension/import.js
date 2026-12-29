import { readBackup } from "./backup.js";
import { QrError, readQr } from "./otp.js";
import { readCodes, readImage } from "./qr.js";
import * as store from "./store.js";
import { form, h, password } from "./ui.js";

const at = (selector) => document.querySelector(selector);
const results = at(".results");
const camera = at("#camera");
const video = at("video");
const status = at("#camera .message");
const seen = new Set();
const batches = new Map();

const report = (text, bad = false) => results.prepend(h("li", { className: bad ? "message bad" : "" }, text));

async function save(accounts, skipped = []) {
  const { count } = await store.add(accounts);
  const same = accounts.length - count;
  report([count && `${count}개 추가됨`, same && `${same}개는 이미 있음`, skipped.length && `지원하지 않는 방식이라 뺀 계정: ${skipped.join(", ")}`].filter(Boolean).join(", ") || "가져올 계정이 없음", skipped.length > 0);
}

async function readText(text) {
  if (seen.has(text)) return false;
  const { accounts, skipped, batch } = readQr(text);
  seen.add(text);
  await save(accounts, skipped);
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
    if (error instanceof QrError) status.textContent = error.message;
  }
  if (finished) stopCamera();
  else video.requestVideoFrameCallback(scan);
}

async function startCamera() {
  at("#start").hidden = true;
  camera.hidden = false;
  status.textContent = "폰 화면의 QR을 카메라에 비춤. 잘 읽히지 않으면 계정을 서너 개씩 나눠 내보냄";
  try {
    video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 } } });
    await video.play();
    video.requestVideoFrameCallback(scan);
  } catch {
    stopCamera();
    report("카메라를 켤 수 없음. 브라우저의 카메라 권한을 확인하거나 이미지로 가져옴", true);
  }
}

function askPassword(file, text) {
  const input = password("파일의 비밀번호", { autofocus: true });
  const body = form([h("b", {}, file.name), input, h("button", { className: "main" }, "가져오기")], async () => {
    await save(await readBackup(text, input.value));
    body.remove();
  });
  at("#password").replaceChildren(body);
  input.focus();
}

async function readFile(file) {
  if (!file.type.startsWith("image/")) return askPassword(file, await file.text());
  const url = URL.createObjectURL(file);
  try {
    const texts = await readImage(url);
    if (!texts.length) report(`${file.name}: QR을 찾지 못함`, true);
    for (const text of texts) {
      if (seen.has(text)) report(`${file.name}: 이미 읽은 QR임`);
      else await readText(text);
    }
  } catch (error) {
    report(`${file.name}: ${error instanceof QrError ? error.message : "이미지를 열 수 없음"}`, true);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function readFiles(files) {
  for (const file of files) await readFile(file);
}

const drop = at(".drop");
at("input[type=file]").addEventListener("change", async ({ target }) => { await readFiles([...target.files]); target.value = ""; });
addEventListener("paste", (event) => readFiles([...event.clipboardData.files]));
addEventListener("dragover", (event) => { event.preventDefault(); drop.classList.add("over"); });
addEventListener("dragleave", () => drop.classList.remove("over"));
addEventListener("drop", (event) => { event.preventDefault(); drop.classList.remove("over"); readFiles([...event.dataTransfer.files]); });
at("#start").addEventListener("click", startCamera);

if (location.hash === "#camera") startCamera();
else at("#start").hidden = false;
