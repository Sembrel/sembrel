import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire, SourceMap } from "node:module";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";
import { transformationFixture } from "./callable-fixture.ts";

const { values } = parseArgs({ options: { output: { type: "string" }, babel: { type: "string" }, hermes: { type: "string" } } });
if (!values.output) throw new Error("Supply an output directory for compile-only artifacts.");
mkdirSync(values.output, { recursive: true });
const input = join(resolve(values.output), "authored-fixture.js");
writeFileSync(input, transformationFixture);

function report(name: string, code: string, mapText?: string) {
  writeFileSync(join(values.output!, name + ".txt"), code);
  if (mapText) writeFileSync(join(values.output!, name + ".map"), mapText);
  const map = mapText && new SourceMap(JSON.parse(mapText));
  const tokens = /arguments|_this|\.has\(|\.get\(|\.set\(|count|CreateFunction|CreateScope|LoadFrame|StoreFrame|CondBranch|Throw/;
  let nativeLocation: number | null = null;
  const sample = code.split(/\r?\n/).flatMap((line, index) => {
    const native = /^; authored-fixture\.js:(\d+):\d+/.exec(line);
    if (native) nativeLocation = Number(native[1]);
    const match = tokens.exec(line);
    if (!match) return [];
    const entry = map && map.findEntry(index, match.index);
    return [{ line: index + 1, token: match[0], originalLine: entry && "originalLine" in entry ? entry.originalLine + 1 : nativeLocation }];
  });
  console.log(JSON.stringify({ name, lines: code.trimEnd().split(/\r?\n/).length, sample }));
}
const emit = ts.transpileModule(transformationFixture, { fileName: "authored-fixture.ts",
  compilerOptions: { target: ts.ScriptTarget.ES5, sourceMap: true, downlevelIteration: true } });
report("typescript-es5", emit.outputText, emit.sourceMapText);

if (values.babel) {
  const require = createRequire(join(resolve(values.babel), "package.json"));
  const babel = require("@babel/core");
  const plugins = ["parameters", "destructuring", "arrow-functions", "optional-chaining", "nullish-coalescing-operator"]
    .map(name => require("@babel/plugin-transform-" + name));
  const output = babel.transformSync(transformationFixture, { filename: "authored-fixture.js", babelrc: false,
    configFile: false, sourceMaps: true, plugins });
  report("babel-explicit", output.code, JSON.stringify(output.map));
}

if (values.hermes) {
  const result = execFileSync(resolve(values.hermes), ["-O0", "-dump-ir", "-dump-source-location=both", input],
    { cwd: resolve(values.output), encoding: "utf8", timeout: 20_000, maxBuffer: 512_000 });
  report("hermes-o0", result.replaceAll(input, "authored-fixture.js"));
}
