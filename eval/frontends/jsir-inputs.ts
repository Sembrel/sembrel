import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";
import diagnostics from "../cognition-callable-transfer.json" with { type: "json" };
import holdout from "../cognition-ir-transfer.json" with { type: "json" };

/**
 * Prepares the inputs for the JSIR probe: the committed adversarial fixtures and the pinned public upstream files
 * named by the diagnostic and frozen holdout manifests. Each upstream file is fetched by commit, checked against its
 * recorded hash, and lowered from TypeScript to JavaScript without type checking or repository configuration. Nothing
 * fetched is executed. Output: `<out>/<id>.js` and `<out>/inputs.json`.
 */
const { values } = parseArgs({ options: { out: { type: "string" } } });
if (!values.out) throw new Error("Supply --out.");
mkdirSync(values.out, { recursive: true });
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const inputs: { id: string; source: string; sha256: string; lowered: boolean }[] = [];
const emit = (id: string, text: string, fileName: string, source: string, hash: string) => {
  const lowered = /\.tsx?$/.test(fileName);
  const js = lowered ? ts.transpileModule(text, { fileName, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText : text;
  writeFileSync(join(values.out!, `${id}.js`), js);
  inputs.push({ id, source, sha256: hash, lowered });
};

const fixtures = new URL("../../tests/fixtures/hermes-ir/", import.meta.url);
for (const name of readdirSync(fixtures).filter(name => name.endsWith(".js")).sort()) {
  const text = readFileSync(new URL(name, fixtures), "utf8");
  emit(`fixture-${name.slice(0, -3)}`, text, name, `tests/fixtures/hermes-ir/${name}`, sha256(text));
}
const upstream = [...diagnostics.map(item => ({ id: `diagnostic-${item.file.replace(/\.\w+$/, "")}`, ...item })),
  ...holdout.cases.map(item => ({ ...item, id: `holdout-${item.id}` }))];
for (const item of upstream) {
  const response = await fetch(`https://raw.githubusercontent.com/${item.repository}/${item.commit}/${item.path}`);
  if (!response.ok) throw new Error(`Could not fetch ${item.repository}:${item.path}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 96_000) throw new Error(`Input exceeds the byte budget for ${item.id}.`);
  if (sha256(bytes) !== item.sha256) throw new Error(`Changed upstream source for ${item.id}.`);
  emit(item.id, bytes.toString("utf8"), item.path, `${item.repository}@${item.commit}:${item.path}`, item.sha256);
}
writeFileSync(join(values.out, "inputs.json"), `${JSON.stringify({ typescript: ts.version, inputs }, null, 2)}\n`);
console.log(`${inputs.length} inputs prepared`);
