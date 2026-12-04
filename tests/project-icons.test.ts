import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";
import { discoverProjectIcon, discoverProjectIcons } from "../core/project-icons.ts";
import { normalizeProjectIcon } from "../core/project-icon-image.ts";
import { localSelection, readProjectAsset } from "../core/local-source.ts";

const icon = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${color}"/></svg>`;
const input = (files: Record<string, string | Buffer | undefined>) => async (path: string) => {
  const value = files[path];
  return value === undefined ? undefined : Buffer.from(value);
};
const red = icon("red"), blue = icon("blue");

test("application declarations and framework conventions resolve to local icons", async () => {
  const png = await normalizeProjectIcon(Buffer.from(red));
  for (const fixture of [
    { "app/icon.png": png },
    { "index.html": '<link href="/app.svg" rel="icon">', "public/app.svg": red, "favicon.svg": blue },
    { "src/app.html": '<link rel="icon" href="%sveltekit.assets%/mark.svg">', "static/mark.svg": red },
    { "package.json": '{"build":{"win":{"icon":"mark.svg"},"directories":{"buildResources":"build"}}}', "build/mark.svg": red },
    { "src-tauri/tauri.conf.json": '{"bundle":{"icon":["icons/mark.svg"]}}', "src-tauri/icons/mark.svg": red },
    { "favicon.svg": red },
    { "public/manifest.webmanifest": '{"icons":[{"src":"/mark.svg"}]}', "public/mark.svg": red },
    { "apps/web/index.html": '<link rel="icon" href="/mark.svg">', "apps/web/public/mark.svg": red, "src/assets/logo.svg": blue },
  ]) assert.deepEqual(await discoverProjectIcon(input(fixture as Record<string, string | Buffer | undefined>), ["apps/web"]), png, Object.keys(fixture).join(", "));
});

test("discovery rejects external, unrelated, missing and unsafe image candidates", async () => {
  const evil = red.replace("</svg>", '<image href="file:///secret.png"/></svg>');
  assert.equal(await discoverProjectIcon(input({
    "index.html": '<!-- <link rel="icon" href="/hidden.svg"> --><link rel="icon" href="https://example.invalid/a.svg">' +
      '<link rel="icon" href="/docs/icon.svg"><link rel="icon" href="../../secret.svg">',
    "docs/icon.svg": red, "hidden.svg": red, "node_modules/favicon.svg": red, "favicon.svg": evil,
  })), null);
  assert.equal(await discoverProjectIcon(input({})), null);
  for (const unsafe of [evil, "<!DOCTYPE svg><svg/>", red.replace('<rect ', '<rect onload="alert(1)" '),
    red.replace('fill="red"', 'fill="url(https://example.invalid/a)"'), "garbage"]) {
    await assert.rejects(normalizeProjectIcon(Buffer.from(unsafe)), /Choose a valid/);
  }
  const oversized = await sharp({ create: { width: 2049, height: 1, channels: 3, background: "red" } }).png().toBuffer();
  await assert.rejects(normalizeProjectIcon(oversized), /Choose a valid/);
  assert.deepEqual(await normalizeProjectIcon(Buffer.from(red)), await discoverProjectIcon(input({
    "favicon.ico": Buffer.from("not an ico"), "favicon.svg": red,
  })));
});

test("live icon reads respect selections and observe file changes", async t => {
  const root = mkdtempSync(join(tmpdir(), "sembrel-identity-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "favicon.svg");
  writeFileSync(file, red);
  const selection = localSelection([root]);
  const read = async (path: string) => readProjectAsset(selection, path, 65536);
  const first = await discoverProjectIcon(read);
  writeFileSync(file, blue);
  const second = await discoverProjectIcon(read);
  assert.ok(first && second);
  assert.notDeepEqual(first, second);
  assert.equal(readProjectAsset({ ...selection, files: ["index.html"] }, "favicon.svg", 65536), undefined);
  assert.equal(readProjectAsset(selection, "../favicon.svg", 65536), undefined);
  try { symlinkSync(file, join(root, "logo.svg"), "file"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") return;
    throw error;
  }
  assert.equal(readProjectAsset(selection, "logo.svg", 65536), undefined);
});

test("custom PNG, WebP, JPEG and ICO inputs are normalized to PNG", async () => {
  const png = await normalizeProjectIcon(Buffer.from(red));
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header[6] = 64;
  header[7] = 64;
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(header.length, 18);
  for (const image of [png, await sharp(png).webp().toBuffer(), await sharp(png).jpeg().toBuffer(), Buffer.concat([header, png])]) {
    assert.equal((await sharp(await normalizeProjectIcon(image)).metadata()).format, "png");
  }
});
test("ranked desktop icons outrank web fallbacks and file association graphics", async () => {
  const png = await normalizeProjectIcon(Buffer.from(red));
  const alternate = await normalizeProjectIcon(Buffer.from(blue));
  const files = {
    "product.json": '{"applicationName":"sample-editor","nameShort":"Sample Editor","linuxIconName":"sample-editor"}',
    "resources/linux/editor.png": png, "resources/win32/editor.png": alternate,
    "resources/win32/javascript.ico": alternate, "resources/darwin/javascript.icns": alternate,
    "resources/server/favicon.png": alternate, "docs/app-icon.png": alternate,
  };
  const icons = await discoverProjectIcons(input(files), [], Object.keys(files), "source-checkout");
  assert.equal(icons[0]?.path, "resources/linux/editor.png");
  assert.match(icons[0]?.reason, /across desktop platforms/);
  assert.ok(!icons.some(({ path }) => /javascript|docs/.test(path)));
});

test("declared desktop, mobile, Flutter and packaged app assets beat a conventional favicon", async () => {
  const cases = [
    { "resources/sample.desktop": "[Desktop Entry]\nIcon=distinct\n", "resources/icons/distinct.svg": red },
    { "windows/app.rc": 'IDI_APP_ICON ICON "assets\\mark.svg"', "windows/assets/mark.svg": red },
    { "Product.app/Contents/Info.plist": "<plist><dict><key>CFBundleIconFile</key><string>AppMark</string></dict></plist>",
      "Product.app/Contents/Resources/AppMark.svg": red },
    { "android/app/src/main/AndroidManifest.xml": '<application android:icon="@mipmap/launcher_mark"/>',
      "android/app/src/main/res/mipmap-hdpi/launcher_mark.png": await normalizeProjectIcon(Buffer.from(red)) },
    { "flutter_launcher_icons.yaml": "flutter_launcher_icons:\n  image_path: assets/mark.svg\n", "assets/mark.svg": red },
    { "electron-builder.yml": "win:\n  icon: build/custom.svg\n", "build/custom.svg": red },
    { "product.json": '{"nameShort":"Sample Editor"}', "branding/sample-editor.svg": red },
  ];
  for (const config of cases) {
    const files = { ...config, "favicon.svg": blue };
    const [result] = await discoverProjectIcons(input(files as Record<string, string | Buffer | undefined>), [], Object.keys(files), "different-repo-name");
    assert.ok(result && result.path !== "favicon.svg", Object.keys(config).join(", "));
  }
});

test("ICNS accepts bounded embedded PNG frames and rejects corrupt chunks", async () => {
  const png = await normalizeProjectIcon(Buffer.from(red));
  const header = Buffer.alloc(16);
  header.write("icns", 0);
  header.writeUInt32BE(png.length + 16, 4);
  header.write("icp6", 8);
  header.writeUInt32BE(png.length + 8, 12);
  assert.deepEqual(await normalizeProjectIcon(Buffer.concat([header, png])), png);
  header.writeUInt32BE(0, 12);
  await assert.rejects(normalizeProjectIcon(Buffer.concat([header, png])));
});

test("forced discovery refreshes a cached live icon without changing the indexed revision", async t => {
  const { Store } = await import("../core/store.ts");
  const { seedDemo } = await import("../core/service.ts");
  const { createSession, localOperatorId } = await import("../core/accounts.ts");
  const { projectIconDetails } = await import("../core/project-icons.ts");
  const root = mkdtempSync(join(tmpdir(), "sembrel-ranking-"));
  const saved = process.env.SEMBREL_DB;
  process.env.SEMBREL_DB = join(root, "test.sqlite");
  t.after(() => {
    if (saved === undefined) delete process.env.SEMBREL_DB; else process.env.SEMBREL_DB = saved;
    rmSync(root, { recursive: true, force: true });
  });
  const file = join(root, "favicon.svg");
  writeFileSync(file, red);
  const db = new Store();
  const project = seedDemo(db);
  db.run("UPDATE workspaces SET demo=0, repo=?, source_mode='live', source_snapshot=? WHERE id=?",
    localSelection([root]).root, "fixture-revision", project.id);
  const token = createSession(db, localOperatorId);
  db.close();
  const first = await projectIconDetails(token, project.id);
  assert.equal(first.candidates[0]?.path, "favicon.svg");
  writeFileSync(file, blue);
  assert.deepEqual(await projectIconDetails(token, project.id), first);
  const rescanned = await projectIconDetails(token, project.id, true);
  assert.notEqual(rescanned.candidates[0]?.id, first.candidates[0]?.id);
  const reopened = new Store();
  try {
    assert.equal(reopened.workspace(project.id).snapshot, "fixture-revision");
    assert.equal(JSON.parse(String(reopened.get("SELECT candidates FROM project_appearance WHERE workspace_id=?",project.id)?.candidates))[0].id,
      rescanned.candidates[0]?.id);
  } finally { reopened.close(); }
});
