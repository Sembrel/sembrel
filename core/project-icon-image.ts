import sharp from "sharp";
import { SaxesParser } from "saxes";

export const iconLimit = 256 * 1024;
export const uploadIconLimit = 64 * 1024;

const elements = new Set("svg g defs title desc path rect circle ellipse line polyline polygon linearGradient radialGradient stop clipPath mask pattern symbol use".split(" "));
const attributes = new Set("xmlns xmlns:xlink id version viewBox width height x y x1 y1 x2 y2 cx cy r rx ry fx fy fr d points transform preserveAspectRatio fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset opacity color clip-path clip-rule mask gradientUnits gradientTransform spreadMethod offset stop-color stop-opacity clipPathUnits maskUnits maskContentUnits patternUnits patternContentUnits patternTransform href xlink:href".split(" "));
function svgDimensions(bytes: Buffer) {
  const parser = new SaxesParser();
  let count = 0;
  let root = false;
  const reject = () => { throw new Error("SVG must use static local shapes."); };
  parser.on("doctype", reject);
  parser.on("processinginstruction", reject);
  parser.on("opentag", tag => {
    if (++count > 1024 || !elements.has(tag.name) || (!root && tag.name !== "svg")) reject();
    root = true;
    for (const [name, value] of Object.entries(tag.attributes)) {
      if (!attributes.has(name) || /[\\@]/.test(value)) reject();
      if (name === "href" || name === "xlink:href") {
        if (!/^#[\w.-]+$/.test(value)) reject();
      } else if (name === "xmlns" || name === "xmlns:xlink") {
        if (value !== (name === "xmlns" ? "http://www.w3.org/2000/svg" : "http://www.w3.org/1999/xlink")) reject();
      } else if (/url\s*\(/i.test(value) && !/^url\(\s*#[\w.-]+\s*\)$/.test(value)) reject();
    }
  });
  parser.write(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).close();
  if (!root) reject();
}

function icoFrame(bytes: Buffer) {
  const count = bytes.readUInt16LE(4);
  if (!count || count > 32 || bytes.length < 6 + 16 * count) throw new Error("Invalid ICO.");
  const frames = Array.from({ length: count }, (_, i) => {
    const p = 6 + 16 * i;
    const width = bytes[p] || 256, height = bytes[p + 1] || 256;
    const start = bytes.readUInt32LE(p + 12), length = bytes.readUInt32LE(p + 8);
    if (start < 6 + 16 * count || start + length > bytes.length) throw new Error("Invalid ICO.");
    return { width, height, data: bytes.subarray(start, start + length) };
  }).sort((a, b) => b.width * b.height - a.width * a.height);
  for (const { width, height, data } of frames) {
    if (data.subarray(0, 8).equals(pngSignature)) return sharp(data, options);
    if (data.length < 40 || data.readUInt32LE(0) !== 40 || data.readInt32LE(4) !== width ||
        data.readInt32LE(8) !== height * 2 || data.readUInt16LE(12) !== 1 || data.readUInt32LE(16) !== 0) continue;
    const bits = data.readUInt16LE(14);
    if (bits !== 24 && bits !== 32) continue;
    const stride = Math.ceil(width * bits / 32) * 4, maskStride = Math.ceil(width / 32) * 4;
    const mask = 40 + stride * height;
    if (mask > data.length) continue;
    const rgba = Buffer.alloc(width * height * 4);
    let alpha = false;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const src = 40 + (height - 1 - y) * stride + x * (bits / 8), dest = (y * width + x) * 4;
      rgba[dest] = data[src + 2];
      rgba[dest + 1] = data[src + 1];
      rgba[dest + 2] = data[src];
      rgba[dest + 3] = bits === 32 ? data[src + 3] : 0;
      alpha ||= rgba[dest + 3] > 0;
    }
    if (!alpha) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const bit = data[mask + (height - 1 - y) * maskStride + (x >> 3)] ?? 0;
      rgba[(y * width + x) * 4 + 3] = bit & (128 >> (x % 8)) ? 0 : 255;
    }
    return sharp(rgba, { raw: { width, height, channels: 4 } });
  }
  throw new Error("Unsupported ICO frame.");
}

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const options = { limitInputPixels: 2048 * 2048, failOn: "error" as const };
function icnsImage(bytes: Buffer) {
  if (bytes.length < 16 || bytes.readUInt32BE(4) !== bytes.length) throw new Error("Invalid ICNS.");
  const frames: Buffer[] = [];
  for (let offset = 8, count = 0; offset < bytes.length; count++) {
    if (count >= 64 || offset + 8 > bytes.length) throw new Error("Invalid ICNS.");
    const length = bytes.readUInt32BE(offset + 4);
    if (length < 8 || offset + length > bytes.length) throw new Error("Invalid ICNS.");
    const data = bytes.subarray(offset + 8, offset + length);
    if (data.subarray(0, 8).equals(pngSignature) && data.length >= 24 && data.toString("ascii", 12, 16) === "IHDR") frames.push(data);
    offset += length;
  }
  const eligible = frames.filter(data => data.readUInt32BE(16) <= 2048 && data.readUInt32BE(20) <= 2048);
  const frame = eligible.sort((a, b) => b.readUInt32BE(16) - a.readUInt32BE(16))[0];
  if (!frame) throw new Error("ICNS has no supported PNG frame.");
  return sharp(frame, options);
}

export async function inspectProjectIcon(bytes: Buffer) {
  if (bytes.length < 6 || bytes.length > iconLimit) throw new Error("Image is missing or exceeds the size limit.");
  try {
    const ico = bytes.readUInt32LE(0) === 0x10000;
    const icns = bytes.toString("ascii", 0, 4) === "icns";
    const svg = !ico && !icns && bytes.toString("utf8", 0, 32).trimStart().startsWith("<");
    if (svg) svgDimensions(bytes);
    const image = ico ? icoFrame(bytes) : icns ? icnsImage(bytes) : sharp(bytes, options);
    const { format, width, height, hasAlpha } = await image.metadata();
    if (!width || !height || width > 2048 || height > 2048 ||
      (!ico && !icns && !(svg ? format === "svg" : ["png", "jpeg", "webp"].includes(format ?? "")))) throw new Error();
    const png = await image.timeout({ seconds: 2 }).rotate().resize(96, 96, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
    return { png, width, height, hasAlpha };
  } catch {
    throw new Error("Choose a valid PNG, SVG, WebP, JPEG, or ICO under 2048 × 2048. SVGs must use static shapes and local references.");
  }
}

export async function normalizeProjectIcon(bytes: Buffer) {
  return (await inspectProjectIcon(bytes)).png;
}
