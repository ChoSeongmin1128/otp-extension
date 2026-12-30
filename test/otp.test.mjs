import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN_PASSWORD, randomPassword } from "../extension/backup.js";
import { checkAccount, codeFor, fromBase32, QrError, phoneLinks, readLines, readQr, secondsLeft, toBase32 } from "../extension/otp.js";

const setup = (query, label = "Example:tester") => `${"otpauth"}://totp/${encodeURIComponent(label)}?${query}`;
const seed = (length) => toBase32(new TextEncoder().encode("1234567890".repeat(7).slice(0, length)));

test("RFC 6238 부록 B의 값과 같다", async () => {
  const expected = { "SHA-1": [20, "94287082", "07081804", "65353130"], "SHA-256": [32, "46119246", "68084774", "77737706"], "SHA-512": [64, "90693936", "25091201", "47863826"] };
  for (const [algorithm, [length, ...codes]] of Object.entries(expected)) {
    const account = { secret: seed(length), algorithm, digits: 8, period: 30 };
    assert.deepEqual(await Promise.all([59, 1111111109, 20000000000].map((at) => codeFor(account, at * 1000))), codes);
  }
});

test("랜덤 비밀번호는 헷갈리는 글자 없이 32글자를 고르게 쓴다", () => {
  const made = Array.from({ length: 4000 }, randomPassword);
  assert.ok(made.every((one) => /^[a-km-np-z2-9]{4}(-[a-km-np-z2-9]{4}){3}$/.test(one) && one.length >= MIN_PASSWORD));
  assert.equal(new Set(made).size, made.length);
  const counts = Map.groupBy(made.join("").replaceAll("-", ""), (letter) => letter);
  assert.equal(counts.size, 32);
  // 글자마다 2,000번이 기댓값이고 표준편차는 44다.
  for (const [letter, found] of counts) assert.ok(Math.abs(found.length - 2000) < 300, `${letter}: ${found.length}`);
});

test("base32는 되돌려도 같다", () => {
  for (let length = 1; length < 40; length++) {
    const bytes = crypto.getRandomValues(new Uint8Array(length));
    assert.deepEqual(fromBase32(toBase32(bytes)), bytes);
  }
});

test("사이트의 QR을 읽는다", () => {
  const { accounts: [one] } = readQr(setup("secret=jbsw y3dp-ehpk3pxp&issuer=Example&digits=8&period=60&algorithm=SHA256"));
  assert.deepEqual({ ...one, id: 0 }, { id: 0, issuer: "Example", name: "tester", secret: "JBSWY3DPEHPK3PXP", algorithm: "SHA-256", digits: 8, period: 60 });
  assert.equal(readQr(setup("secret=JBSWY3DPEHPK3PXP", "이름만")).accounts[0].issuer, "이름만");
});

test("다르게 적은 같은 키는 하나로 맞추고, 이름은 그대로 옮긴다", () => {
  const read = (secret) => readQr(setup(`secret=${secret}&issuer=A`)).accounts[0].secret;
  assert.equal(read("JBSWY3DPEHPK3PXPA"), read("JBSWY3DPEHPK3PXP"));
  const account = readQr(setup("secret=JBSWY3DPEHPK3PXP&issuer=A", "A:me")).accounts[0];
  const [blank, other] = [{ ...account, name: "" }, { ...account, issuer: "B", secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ" }];
  assert.deepEqual(phoneLinks([blank, other]).flatMap(({ link }) => readQr(link).accounts).map(({ issuer, name }) => [issuer, name]), [["A", ""], ["B", "me"]]);
  assert.equal(checkAccount({ ...account, name: "A:team" }).name, "A:team");
});

test("잘못된 QR을 거절한다", () => {
  for (const text of ["", "https://example.com", setup("issuer=A"), setup("secret=1890"), setup("secret=JBSWY3DPEHPK3PXP").replace("Example", "%E0%A4%A"), setup("secret=JBSWY3DPEHPK3PXP&digits=99"), setup("secret=JBSWY3DPEHPK3PXP&period=0"),
    `${"otpauth"}-migration://offline?data=${encodeURIComponent(btoa("\x0a\x7f\x01"))}`, `${"otpauth"}-migration://offline`]) assert.throws(() => readQr(text), QrError, text);
});

test("인증 도구가 내보낸 글을 읽는다", () => {
  const line = (label, query, type = "totp") => `${"otpauth"}://${type}/${label}?${query}`;
  const { accounts, skipped, broken } = readLines([
    line("Example:한글 이름", "secret=JBSWY3DPEHPK3PXP&issuer=Example"),
    line("Site::site.test:me@example.com", "secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Site::site.test&digits=8"),
    line("이름만", "secret=JBSWY3DPEHPK3PXP"), line("Old:me", "secret=JBSWY3DPEHPK3PXP&counter=3", "hotp"), "읽지 못할 줄", "",
  ].join("\r\n"));
  assert.deepEqual(accounts.map(({ issuer, name, digits }) => [issuer, name, digits]), [["Example", "한글 이름", 6], ["Site", "me@example.com", 8], ["이름만", "", 6]]);
  assert.deepEqual([skipped, broken], [["Old:me"], 1]);
});

test("횟수로 바뀌는 코드는 건너뛰고 이름을 알린다", () => {
  assert.deepEqual(readQr(setup("secret=JBSWY3DPEHPK3PXP&counter=1").replace("totp", "hotp")), { accounts: [], skipped: ["Example:tester"] });
});

test("폰으로 옮기는 QR을 다시 읽으면 같은 계정이 나온다", () => {
  const make = (index, more = {}) => ({ id: "", issuer: `서비스 ${index}`, name: `tester+${index}@example.com`, secret: toBase32(crypto.getRandomValues(new Uint8Array(20))), algorithm: "SHA-1", digits: 6, period: 30, ...more });
  const accounts = [...Array.from({ length: 23 }, (_, index) => make(index)), make(30, { digits: 8, algorithm: "SHA-512" }), make(31, { period: 60 }), make(32, { digits: 7 })];
  const links = phoneLinks(accounts);
  assert.deepEqual(links.map((one) => one.accounts.length), [1, 1, 10, 10, 4]);
  const plain = (list) => list.map((one) => ({ ...one, id: "" })).sort((a, b) => a.issuer.localeCompare(b.issuer));
  assert.deepEqual(plain(links.flatMap(({ link }) => readQr(link).accounts)), plain(accounts));
  assert.match(phoneLinks([accounts[0]])[0].link, /^otpauth:\/\/totp/);
});

test("남은 시간을 센다", () => {
  assert.equal(secondsLeft({ period: 30 }, 0), 30);
  assert.equal(secondsLeft({ period: 30 }, 29_999), 1);
});
