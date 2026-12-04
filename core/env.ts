/** The current spelling wins when defined, including an explicitly empty value. */
export function setting(name: string) {
  return process.env[`SEMBREL_${name}`] ?? process.env[`SEMA_${name}`];
}
