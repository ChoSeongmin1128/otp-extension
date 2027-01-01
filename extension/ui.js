import { MIN_PASSWORD } from "./seal.js";

export function h(name, props = {}, ...children) {
  const element = document.createElement(name);
  for (const [key, value] of Object.entries(props)) {
    if (key in element) element[key] = value;
    else element.setAttribute(key, value);
  }
  element.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

const PATHS = {
  add: "M12 5v14M5 12h14",
  settings: "M4 7h10M18 7h2M4 17h2M10 17h10M14 7a2 2 0 1 0 4 0a2 2 0 1 0-4 0M6 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0",
  copy: "M11 9h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3",
  done: "M5 12.5l4.5 4.5L19 7.5",
  search: "M5 11a6 6 0 1 0 12 0a6 6 0 1 0-12 0M20 20l-4.5-4.5",
  back: "M14 6l-6 6 6 6",
  qr: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 18v2",
  key: "M4 15.5a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0M11.7 12.3L20 4M16 8l3 3",
  camera: "M3 8h4l2-3h6l2 3h4v11H3zM8.5 13a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0",
  save: "M12 4v11M8 11l4 4 4-4M5 14v6h14v-6",
  open: "M12 15V4M8 8l4-4 4 4M5 14v6h14v-6",
  phone: "M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2",
  list: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  grip: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01",
  see: "M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12zM9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0",
  hide: "M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12zM9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0M4 20L20 4",
  renew: "M19.5 12a7.5 7.5 0 1 1-2.2-5.3L20 9.4M20 4.5v4.9h-4.9",
  remove: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10.5 11v5M13.5 11v5",
};

export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", PATHS[name]);
  svg.append(path);
  return svg;
}

export const password = (label, props = {}) => h("input", { className: "field", type: "password", placeholder: label, ariaLabel: label, required: true, autocomplete: "off", ...props });

// 처리하는 동안 버튼을 끄고, 실패하면 까닭을 폼 안에 보인다.
export function form(children, submit) {
  const message = h("p", { className: "message bad", hidden: true, role: "alert" });
  const element = h("form", { className: "form" }, children, message);
  element.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = element.querySelector("button.main");
    button.disabled = true;
    message.hidden = true;
    try {
      await submit();
    } catch (error) {
      message.textContent = error.message;
      message.hidden = false;
      element.querySelector("input[type=password]")?.select();
    } finally {
      button.disabled = false;
    }
  });
  return element;
}

function vaultForm(setup, submit, { forgot, replace = false } = {}) {
  const label = setup ? `비밀번호(${MIN_PASSWORD}자 이상)` : "보관함 비밀번호";
  const input = setup ? password(label, { autofocus: true, minLength: MIN_PASSWORD }) : password(label, { autofocus: true });
  const again = setup && password("비밀번호 확인");
  const help = forgot && h("button", { className: "plain", type: "button", hidden: true, onclick: forgot }, "비밀번호를 잊음");
  const labelSubmit = replace ? "기존 보관함 지우고 만들기" : setup ? "만들고 계속" : "열기";
  const message = replace ? "새 보관함을 만들면 이 브라우저의 이전 계정을 되돌릴 수 없음."
    : "브라우저를 다시 켰을 때 필요함. 비밀번호를 잊으면 저장한 계정을 열 수 없음.";
  return form([
    input, again, setup && h("p", { className: "message" }, message),
    h("button", { className: replace ? "main danger" : "main" }, labelSubmit), help,
  ], async () => {
    if (again && input.value !== again.value) throw new Error("두 비밀번호가 다름");
    try {
      await submit(input.value);
    } catch (error) {
      if (help) help.hidden = false;
      throw error;
    }
  });
}

export function vaultScreen(setup, canReset, { unlock, reset, mount }) {
  const show = () => mount(setup ? "보관함 비밀번호 만들기" : "보관함 열기", vaultForm(setup, unlock, { forgot: !setup && recovery }));
  const recovery = () => mount("비밀번호를 잊음", h("div", { className: "form" },
    h("p", {}, "비밀번호는 복구할 수 없음. 암호화 백업을 열거나 각 서비스에서 계정을 다시 등록할 수 있음."),
    canReset && h("button", { className: "main danger", type: "button", onclick: replacement }, "지우고 새로 시작")), show);
  const replacement = () => mount("새 보관함 만들기", vaultForm(true, reset, { replace: true }), recovery);
  show();
}
