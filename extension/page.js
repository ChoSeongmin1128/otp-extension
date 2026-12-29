export async function currentSite() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab?.url ? new URL(tab.url) : null;
  return { tabId: tab?.id, host: url?.protocol === "https:" ? url.host : "" };
}

// 넣으면 true, 넣을 칸이 없으면 false. 그 사이 다른 페이지로 바뀌었거나 넣을 수 없는 페이지면 오류를 낸다.
export async function fill({ tabId, host }, code) {
  const [page] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: () => globalThis.origin });
  // 사이트가 격리한(CSP sandbox) 문서는 주소가 같아도 origin이 "null"이다.
  if (page.result !== `https://${host}`) throw new Error("다른 페이지임");
  // 확인한 문서에만 넣는다. 그 사이 페이지가 바뀌면 크롬이 거절한다.
  const [answer] = await chrome.scripting.executeScript({ target: { tabId, documentIds: [page.documentId] }, func: putCode, args: [code] });
  return answer.result === true;
}

function putCode(code) {
  const inputs = [];
  const collect = (root) => {
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) collect(element.shadowRoot);
      if (element.localName !== "input" || element.disabled || element.readOnly) continue;
      if (["text", "tel", "number", "password"].includes(element.type) && element.checkVisibility({ visibilityProperty: true })) inputs.push(element);
    }
  };
  collect(document);

  const put = (input, text) => {
    input.focus();
    input.value = text;
    input.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: text, inputType: "insertText" }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const describes = (input) => [input.name, input.id, input.placeholder, input.ariaLabel, ...Array.from(input.labels ?? [], (label) => label.textContent)].join(" ");
  const named = /otp|2fa|mfa|two.?factor|one.?time|verification.?code|auth\w*.?code|security.?code|인증.?(번호|코드)|보안.?코드/i;
  const active = document.activeElement?.shadowRoot?.activeElement ?? document.activeElement;
  const marked = (input) => input.autocomplete.includes("one-time-code");
  const fits = inputs.filter((input) => input.maxLength < 0 || input.maxLength >= code.length);
  const certain = fits.find(marked);

  // 한 글자 칸은 인증 코드용이라고 볼 까닭이 있을 때만 나눠 채운다.
  const single = inputs.filter((input) => input.maxLength === 1);
  const forCode = single.some((input) => marked(input) || input === active || named.test(describes(input))) || !fits.length;
  if (!certain && single.length === code.length && forCode) {
    single.forEach((input, index) => put(input, code[index]));
    return single.every((input, index) => input.value === code[index]);
  }

  const input = certain ?? fits.find((one) => named.test(describes(one))) ?? fits.find((one) => one === active && one.type !== "password");
  if (!input) return false;
  put(input, code);
  return input.value === code;
}
