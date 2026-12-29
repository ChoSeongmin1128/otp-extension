import { QrError } from "./otp.js";

export const canRead = Boolean(globalThis.BarcodeDetector);
export const CANNOT_READ = "이 브라우저는 QR을 읽지 못함. 맥에서 내보낸 파일로 가져옴";
let detector;

export async function readCodes(source) {
  // 윈도우와 리눅스의 크롬에는 없다. 그때도 내보낸 파일은 가져올 수 있어야 한다.
  if (!canRead) throw new QrError(CANNOT_READ);
  detector ??= new BarcodeDetector({ formats: ["qr_code"] });
  return [...new Set((await detector.detect(source)).map((found) => found.rawValue))];
}

export async function readImage(url) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return readCodes(image);
}
