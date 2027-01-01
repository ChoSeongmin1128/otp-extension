const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const ALGORITHMS = { SHA1: "SHA-1", SHA256: "SHA-256", SHA512: "SHA-512" };

export class QrError extends Error {}

export function fromBase32(text) {
  const bytes = [];
  let bits = 0;
  let value = 0;
  for (const letter of text) {
    const index = ALPHABET.indexOf(letter);
    if (index < 0) throw new QrError("키에 쓸 수 없는 글자가 있음");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 255);
      value &= (1 << bits) - 1;
    }
  }
  return new Uint8Array(bytes);
}

export function toBase32(bytes) {
  let text = "";
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += ALPHABET[(value >>> bits) & 31];
    }
    value &= (1 << bits) - 1;
  }
  return bits ? text + ALPHABET[(value << (5 - bits)) & 31] : text;
}

function account({ issuer, name, secret, algorithm = "SHA-1", digits = 6, period = 30 }) {
  const bytes = fromBase32(secret);
  if (!bytes.length) throw new QrError("QR에 키가 없음");
  // 끝의 남는 비트는 코드에 쓰이지 않는다. 다르게 적은 같은 키가 두 계정이 되지 않게 맞춘다.
  return { id: crypto.randomUUID(), issuer: issuer || name, name: issuer ? name : "", secret: toBase32(bytes), algorithm, digits, period };
}

// QR에는 이름 앞에 「발급자:」가 붙어 있거나, 이름 자리에 발급자가 적혀 있다.
function fromQr({ issuer, name, ...rest }) {
  issuer = issuer.trim();
  name = name.trim();
  if (issuer && name.startsWith(`${issuer}:`)) name = name.slice(issuer.length + 1).trim();
  return account({ issuer, name: name === issuer ? "" : name, ...rest });
}

// 파일에서 온 계정은 모양을 믿지 않고 다시 만든다. 틀린 것이 섞여 저장되면 첫 화면이 열리지 않는다.
export function checkAccount(given) {
  const { issuer, name, secret, algorithm, digits, period } = given ?? {};
  if (![issuer, name, secret].every((one) => typeof one === "string")) throw new QrError("계정의 내용이 깨져 있음");
  return account({ issuer, name, secret, ...checkKind({ algorithm, digits, period }) });
}

function checkKind({ algorithm, digits, period }) {
  if (!Object.values(ALGORITHMS).includes(algorithm) || ![6, 7, 8].includes(digits) || !Number.isSafeInteger(period) || period < 1) throw new QrError("지원하지 않는 방식의 QR");
  return { algorithm, digits, period };
}

export function readQr(text) {
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new QrError("인증 코드용 QR이 아님");
  }
  if (url.protocol === "otpauth:") return readSetup(url);
  if (url.protocol === "otpauth-migration:") return readMigration(url);
  throw new QrError("인증 코드용 QR이 아님");
}

// 한 줄에 계정 하나씩 적힌 글. 읽지 못한 줄은 수만 알린다.
export function readLines(text) {
  const read = { accounts: [], skipped: [], broken: 0 };
  for (const line of text.split(/\r?\n/).filter((one) => one.trim())) {
    try {
      const { accounts, skipped } = readQr(line.trim());
      read.accounts.push(...accounts);
      read.skipped.push(...skipped);
    } catch {
      read.broken += 1;
    }
  }
  return read;
}

const normalizeSecret = (key) => key.replace(/[\s-]/g, "").toUpperCase();

export function readSetupKey(name, key) {
  const issuer = name.trim();
  const secret = normalizeSecret(key).replace(/=+$/, "");
  if (!issuer) throw new QrError("계정 이름을 입력해야 함");
  if (!secret) throw new QrError("설정 키를 입력해야 함");
  if (!/^[A-Z2-7]+$/.test(secret)) throw new QrError("설정 키에는 영문과 숫자 2~7만 들어감");
  if (secret.length < 2) throw new QrError("설정 키가 너무 짧음");
  return account({ issuer, name: "", secret });
}

function readSetup(url) {
  let label;
  try {
    label = decodeURIComponent(url.pathname.replace(/^\//, ""));
  } catch {
    throw new QrError("QR의 내용이 깨져 있음");
  }
  const [prefix, ...rest] = label.split(":");
  const given = url.searchParams.get("issuer") || "";
  // 인증 도구는 이름 뒤에 「::주소」를 붙여 적기도 한다.
  const issuer = given.split("::")[0] || (rest.length ? prefix : "");
  const name = given && label.startsWith(`${given}:`) ? label.slice(given.length + 1) : rest.length ? rest.join(":") : label;
  if (url.host.toLowerCase() !== "totp") return { accounts: [], skipped: [label] };
  const secret = normalizeSecret(url.searchParams.get("secret") || "").replaceAll("=", "");
  const algorithm = ALGORITHMS[(url.searchParams.get("algorithm") || "SHA1").toUpperCase().replace("-", "")];
  const digits = Number(url.searchParams.get("digits") || 6);
  const period = Number(url.searchParams.get("period") || 30);
  return { accounts: [fromQr({ issuer, name, secret, ...checkKind({ algorithm, digits, period }) })], skipped: [] };
}

function* fields(bytes) {
  let at = 0;
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      if (at >= bytes.length) break;
      const byte = bytes[at++];
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return value;
    }
    throw new QrError("QR의 내용이 깨져 있음");
  };
  while (at < bytes.length) {
    const tag = Number(varint());
    const value = varint();
    if ((tag & 7) === 0) {
      yield [tag >>> 3, Number(BigInt.asIntN(32, value))];
      continue;
    }
    const end = at + Number(value);
    if ((tag & 7) !== 2 || end > bytes.length) throw new QrError("QR의 내용이 깨져 있음");
    yield [tag >>> 3, bytes.subarray(at, end)];
    at = end;
  }
}

function readMigration(url) {
  let bytes;
  try {
    bytes = Uint8Array.from(atob(url.searchParams.get("data").replaceAll(" ", "+")), (letter) => letter.charCodeAt(0));
  } catch {
    throw new QrError("QR의 내용이 깨져 있음");
  }
  const text = (value) => new TextDecoder().decode(value);
  const accounts = [];
  const skipped = [];
  const batch = { size: 1, index: 0, id: 0 };
  for (const [field, value] of fields(bytes)) {
    if (field === 3) batch.size = value;
    if (field === 4) batch.index = value;
    if (field === 5) batch.id = value;
    if (field !== 1) continue;
    const entry = Object.fromEntries(fields(value));
    const { 1: secret, 2: name, 3: issuer, 4: algorithm = 1, 5: digits = 1, 6: type = 2 } = entry;
    const labels = { issuer: issuer ? text(issuer) : "", name: name ? text(name) : "" };
    if (type !== 2 || algorithm > 3 || !secret?.length) skipped.push(labels.issuer || labels.name);
    else accounts.push(fromQr({ ...labels, secret: toBase32(secret), algorithm: ["SHA-1", "SHA-1", "SHA-256", "SHA-512"][algorithm], digits: digits === 2 ? 8 : 6 }));
  }
  return { accounts, skipped, batch };
}

export async function codeFor({ secret, algorithm, digits, period }, now = Date.now()) {
  const counter = new DataView(new ArrayBuffer(8));
  counter.setBigUint64(0, BigInt(Math.floor(now / 1000 / period)));
  const key = await crypto.subtle.importKey("raw", fromBase32(secret), { name: "HMAC", hash: algorithm }, false, ["sign"]);
  const hash = new DataView(await crypto.subtle.sign("HMAC", key, counter));
  const number = hash.getUint32(hash.getUint8(hash.byteLength - 1) & 15) & 0x7fffffff;
  return String(number % 10 ** digits).padStart(digits, "0");
}

export const secondsLeft = ({ period }, now = Date.now()) => period - (Math.floor(now / 1000) % period);

const PER_QR = 10; // Google Authenticator가 내보낼 때 QR 하나에 담는 수

function setupLink({ issuer, name, secret, algorithm, digits, period }) {
  const query = new URLSearchParams({ secret, issuer, algorithm: algorithm.replace("-", ""), digits, period });
  return `otpauth://totp/${encodeURIComponent(name ? `${issuer}:${name}` : issuer)}?${query.toString().replaceAll("+", "%20")}`;
}

function migrationLink(accounts) {
  const block = (field, bytes) => {
    const size = [];
    for (let rest = bytes.length; ; rest >>>= 7) {
      if (rest < 128) { size.push(rest); break; }
      size.push((rest & 127) | 128);
    }
    return [(field << 3) | 2, ...size, ...bytes];
  };
  const number = (field, value) => [field << 3, value];
  const text = (value) => new TextEncoder().encode(value);
  const entries = accounts.flatMap(({ secret, issuer, name, algorithm, digits }) => block(1, [
    ...block(1, fromBase32(secret)), ...block(2, text(name || issuer)), ...block(3, text(issuer)),
    ...number(4, { "SHA-1": 1, "SHA-256": 2, "SHA-512": 3 }[algorithm]), ...number(5, digits === 8 ? 2 : 1), ...number(6, 2),
  ]));
  const bytes = [...entries, ...number(2, 1), ...number(3, 1), ...number(4, 0)];
  return `otpauth-migration://offline?data=${encodeURIComponent(btoa(String.fromCharCode(...bytes)))}`;
}

// 옮기기 QR에는 갱신 주기와 7자리를 적을 곳이 없어, 그런 계정은 하나씩 띄운다.
export function phoneLinks(accounts) {
  const groupable = accounts.length > 1 ? accounts.filter(({ digits, period }) => period === 30 && digits !== 7) : [];
  const links = accounts.filter((one) => !groupable.includes(one)).map((one) => ({ link: setupLink(one), accounts: [one] }));
  for (let at = 0; at < groupable.length; at += PER_QR) {
    const group = groupable.slice(at, at + PER_QR);
    links.push({ link: migrationLink(group), accounts: group });
  }
  return links;
}
