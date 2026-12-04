import { execFile } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
let active = false;
export type Picker = "folder" | "file" | "files" | "archive";

export async function pickLocalPaths(kind: Picker) {
  if (process.platform !== "win32") throw new Error("Native selection is currently available on Windows. Enter an absolute path instead.");
  if (active) throw new Error("A selection dialog is already open. Switch to it to continue.");
  const system = process.env.SystemRoot;
  if (!system || !isAbsolute(system)) throw new Error("Windows PowerShell could not be located. Enter an absolute path instead.");
  const command = `$ErrorActionPreference='Stop'
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    Add-Type -AssemblyName System.Windows.Forms
    $dialog = ${kind === "folder"
      ? `New-Object System.Windows.Forms.FolderBrowserDialog
         $dialog.Description='Choose a project folder for Sembrel'
         $dialog.ShowNewFolderButton=$false`
      : `New-Object System.Windows.Forms.OpenFileDialog
         $dialog.Title='${kind === "archive" ? "Open a ZIP archive in Sembrel" : "Open source files in Sembrel"}'
         $dialog.Filter='${kind === "archive" ? "ZIP archives (*.zip)|*.zip" : "All files (*.*)|*.*"}'
         $dialog.Multiselect=$${kind === "files" ? "true" : "false"}`}
    $owner = New-Object System.Windows.Forms.Form
    $owner.TopMost=$true
    try {
      if ($dialog.ShowDialog($owner) -eq 'OK') {
        ConvertTo-Json -Compress -InputObject @($dialog.${kind === "folder" ? "SelectedPath" : "FileNames"})
      }
    } finally { $dialog.Dispose(); $owner.Dispose() }`;
  active = true;
  try {
    const { stdout } = await exec(/* turbopackIgnore: true */ join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")],
      { cwd: system, windowsHide: true, timeout: 180_000, maxBuffer: 512 * 1024 });
    if (!stdout.trim()) return [];
    const paths: unknown = JSON.parse(stdout);
    if (!Array.isArray(paths) || paths.length > 200 || paths.some(path => typeof path !== "string" || !isAbsolute(path))) {
      throw new Error("Select up to 200 files.");
    }
    return paths as string[];
  } catch {
    throw new Error("The selection dialog could not finish. Try again or enter an absolute path.");
  } finally { active = false; }
}
