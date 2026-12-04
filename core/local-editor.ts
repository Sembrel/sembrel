import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

type Editor = "code" | "cursor";
const names = { code: "Microsoft VS Code", cursor: "Cursor" };

function executable(editor: Editor) {
  const name = editor === "code" ? "Code" : "Cursor";
  const candidates = process.platform === "win32" ? [
    process.env.LOCALAPPDATA && join(/* turbopackIgnore: true */ process.env.LOCALAPPDATA, "Programs", names[editor], `${name}.exe`),
    process.env.ProgramFiles && join(/* turbopackIgnore: true */ process.env.ProgramFiles, names[editor], `${name}.exe`),
  ] : process.platform === "darwin" ? [
    `/Applications/${editor === "code" ? "Visual Studio Code" : "Cursor"}.app/Contents/Resources/app/bin/${editor}`,
  ] : [`/usr/bin/${editor}`, `/usr/local/bin/${editor}`];
  return candidates.find(candidate => {
    if (!candidate || !isAbsolute(candidate)) return false;
    try { return statSync(/* turbopackIgnore: true */ candidate).isFile(); } catch { return false; }
  }) || undefined;
}

export function installedEditors() {
  return (["code", "cursor"] as const).filter(editor => executable(editor));
}

function launch(program: string, args: string[]) {
  return new Promise<void>((accept, reject) => {
    const child = spawn(/* turbopackIgnore: true */ program, args, {
      cwd: dirname(program), detached: true, stdio: "ignore", windowsHide: true,
    });
    child.once("error", () => reject(new Error("The local application could not be opened.")));
    child.once("spawn", () => { child.unref(); accept(); });
  });
}

export function revealLocal(path: string, file: boolean) {
  if (process.platform === "win32") {
    const windows = process.env.SystemRoot;
    if (!windows || !isAbsolute(windows)) throw new Error("Windows Explorer was not found.");
    return launch(join(/* turbopackIgnore: true */ windows, "explorer.exe"), [file ? `/select,${path}` : path]);
  }
  if (process.platform === "darwin") return launch("/usr/bin/open", file ? ["-R", path] : [path]);
  return launch("/usr/bin/xdg-open", [file ? dirname(path) : path]);
}

export function openLocalEditor(path: string, line: number, editor: Editor) {
  const program = executable(editor);
  if (!program) throw new Error("The selected editor was not found in its standard installation locations.");
  return launch(program, ["--goto", `${path}:${line}`]);
}
