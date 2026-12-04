import { lstatSync } from "node:fs";
import { isAbsolute } from "node:path";
import { crc32 } from "node:zlib";
import { openPromise } from "yauzl";
import { maxSourceBytes } from "./git.ts";
import { contentSource, sourcePath } from "./local-source.ts";

/** Index an archive in memory. No archive-controlled path is ever opened or extracted to disk. */
export async function archiveSource(path: string) {
  if (!isAbsolute(path) || !/\.zip$/i.test(path)) throw new Error("Choose a ZIP archive.");
  try {
    const entry = lstatSync(path);
    if (!entry.isFile() || entry.size > 64 * 1024 * 1024) throw new Error("Choose a regular ZIP file no larger than 64 MiB.");
    const zip = await openPromise(path, { strictFileNames: true });
    const source = contentSource();
    const names = new Set<string>();
    try {
      if (zip.entryCount > 50_000) throw new Error("The ZIP archive exceeds the 50,000-entry limit.");
      for await (const item of zip.eachEntry()) {
        const name = item.fileName;
        const parts = name.replace(/\/$/, "").split("/");
        if (parts.some(part => !part || part === "." || part === ".." || /[\u0000-\u001f:\\\uFFFD]/.test(part))) {
          throw new Error("The ZIP contains an invalid entry path.");
        }
        const key = name.toLowerCase();
        if (names.has(key)) throw new Error("The ZIP contains duplicate entry paths.");
        names.add(key);
        const type = (item.externalFileAttributes >>> 16) & 0o170000;
        if ((type && type !== 0o100000) || name.endsWith("/") || !sourcePath(name) || item.uncompressedSize > maxSourceBytes) {
          source.skip();
          continue;
        }
        if (item.isEncrypted()) throw new Error("Encrypted source files in ZIP archives are not supported.");
        const stream = await zip.openReadStreamPromise(item);
        const chunks: Buffer[] = [];
        let length = 0;
        for await (const chunk of stream) {
          length += chunk.length;
          if (length > maxSourceBytes || length > item.uncompressedSize) throw new Error("A ZIP entry exceeded its declared size.");
          chunks.push(chunk);
        }
        const bytes = Buffer.concat(chunks, length);
        if (length !== item.uncompressedSize || crc32(bytes) !== item.crc32) throw new Error("A ZIP entry failed its integrity check.");
        source.add(name, bytes);
      }
    } finally { zip.close(); }
    return source.finish();
  } catch (error) {
    if (error instanceof Error && /^(The ZIP|Choose |Encrypted |A ZIP |Indexing scope )/.test(error.message)) throw error;
    throw new Error("Could not read this ZIP archive. Check its location, permissions, and archive format.", { cause: error });
  }
}
