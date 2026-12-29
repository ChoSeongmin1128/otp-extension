const detector = new BarcodeDetector({ formats: ["qr_code"] });

export const readCodes = async (source) => [...new Set((await detector.detect(source)).map((found) => found.rawValue))];

export async function readImage(url) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return readCodes(image);
}
