import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { launch } from "../test/browser.mjs";

const svg = readFileSync(new URL("icon.svg", import.meta.url), "utf8");
const folder = new URL("../extension/icons/", import.meta.url);
mkdirSync(folder, { recursive: true });
const browser = await launch();
const page = await browser.open("about:blank");
for (const size of [16, 32, 48, 128]) {
  const data = await page.run(async (source, side) => {
    const image = new Image();
    image.src = `data:image/svg+xml,${encodeURIComponent(source)}`;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: side, height: side });
    const context = canvas.getContext("2d");
    // 스토어용 128px 아이콘은 그림을 96px로 두고 양쪽에 16px 투명 여백을 둔다.
    if (side === 128) context.drawImage(image, 6, 6, 116, 116, 16, 16, 96, 96);
    else context.drawImage(image, 0, 0, side, side);
    return canvas.toDataURL().split(",")[1];
  }, svg, size);
  writeFileSync(new URL(`${size}.png`, folder), Buffer.from(data, "base64"));
}
await browser.close();
