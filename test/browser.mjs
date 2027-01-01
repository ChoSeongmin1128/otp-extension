// 화면에 뜨지 않는 시험용 크롬. 프로필은 매번 새로 만들고 끝나면 지운다.
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const CHROME = process.env.CHROME || (process.platform === "win32" ? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" : "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
export const pause = (ms) => new Promise((done) => setTimeout(done, ms));

// 저장 프로그램의 이름을 바꾼 사본. 시험이 사용자가 쓰는 계정에 닿지 않게 한다.
export function testExtension(folder) {
  const copy = join(folder, "extension");
  cpSync(fileURLToPath(new URL("../extension", import.meta.url)), copy, { recursive: true });
  const store = join(copy, "store.js");
  const source = readFileSync(store, "utf8");
  const renamed = source.replace('HOST = "otp_extension"', 'HOST = "otp_extension_test"');
  if (renamed === source) throw new Error("저장 프로그램의 이름을 바꾸지 못함");
  writeFileSync(store, renamed);
  writeFileSync(join(copy, "fixture.html"), "<!doctype html><title>Test fixture</title><main></main>");
  return copy;
}

export async function launch(flags = [], profile = mkdtempSync(join(tmpdir(), "otp-extension-"))) {
  const child = spawn(CHROME, [
    "--headless=new", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--no-first-run",
    "--no-default-browser-check", "--use-mock-keychain", "--disable-background-networking", `--user-data-dir=${profile}`,
    "--window-size=1440,900", "--force-device-scale-factor=2", ...flags, "about:blank",
  ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const ended = new Promise((done) => child.once("exit", done));
  const waiting = new Map();
  let last = 0;
  let buffer = "";
  child.stdio[4].on("data", (data) => {
    buffer += data;
    for (let end; (end = buffer.indexOf("\0")) >= 0; buffer = buffer.slice(end + 1)) {
      const message = JSON.parse(buffer.slice(0, end));
      const call = waiting.get(message.id);
      if (!call) continue;
      waiting.delete(message.id);
      clearTimeout(call.timer);
      if (message.error) call.reject(new Error(`${call.method}: ${message.error.message}`));
      else call.resolve(message.result);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++last;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`${method}: 시간 초과`)); }, 15000);
    waiting.set(id, { resolve, reject, method, timer });
    child.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
  });
  const attach = async (targetId) => {
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    return {
      targetId,
      send: (method, params) => send(method, params, sessionId),
      async run(fn, ...args) {
        const answer = await send("Runtime.evaluate", {
          expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true,
        }, sessionId);
        if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
        return answer.result.value;
      },
      async until(fn, ...args) {
        for (let left = 100; left > 0; left--) {
          const value = await this.run(fn, ...args).catch(() => null);
          if (value) return value;
          await pause(50);
        }
        throw new Error(`기다려도 되지 않음: ${fn}`);
      },
    };
  };
  return {
    profile, send, attach,
    open: async (url) => attach((await send("Target.createTarget", { url })).targetId),
    targets: async (type) => (await send("Target.getTargets", { filter: [{ type }] })).targetInfos,
    async close({ keepProfile = false } = {}) {
      await send("Browser.close").catch(() => {});
      await ended;
      if (!keepProfile) rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}
