import type { Fixture } from "./fixtures.ts";

// Held-out preview tasks. Keep the fixture manifest out of the indexed self snapshot.
export const previewFixtures: Fixture[] = [{
  name: "dispatch (inventory reservation)",
  files: {
    "src/dispatch.ts": 'import { reserve } from "./stock";\nexport const dispatch = (sku: string, count: number) => reserve(sku, count);\n',
    "src/stock.ts": 'import { inventory } from "./storage";\nexport function reserve(sku: string, count: number) { return inventory(sku) >= count; }\n',
    "src/storage.ts": 'export const inventory = (sku: string) => sku ? 5 : 0;\n',
    "src/format.ts": 'export const displayInventory = (qty: number) => `${qty} available`;\n',
    "test/stock.test.ts": 'import { reserve } from "../src/stock";\nexport const rejectsOversell = () => !reserve("item", 100);\n',
  },
  intent: [
    { kind: "requirement", name: "Reservations must not exceed stock", expected: "Rejected reservations must not dispatch available stock.", implementedBy: ["src/stock.ts"] },
    { kind: "decision", name: "Storage owns the available quantity", expected: "Read availability from inventory storage for every reservation.", implementedBy: ["src/storage.ts", "src/stock.ts"] },
  ],
  tasks: [
    { task: "Trace why dispatch accepts a quantity greater than what the warehouse has and find the regression test.", files: ["src/dispatch.ts", "src/stock.ts", "test/stock.test.ts"], intent: ["Reservations must not exceed stock"] },
    { task: "Refactor the warehouse availability lookup without moving the source of truth into the dispatch handler.", files: ["src/stock.ts", "src/storage.ts"], intent: ["Storage owns the available quantity"] },
  ],
}, {
  name: "journal (audit retention)",
  files: {
    "src/audit.ts": 'import { append } from "./journal";\nexport const recordEvent = (action: string) => append(action);\n',
    "src/journal.ts": 'import { durableWrite } from "./disk";\nexport const append = (action: string) => durableWrite(action);\n',
    "src/disk.ts": 'export const durableWrite = (content: string) => Boolean(content);\n',
    "src/report.ts": 'export const formatReport = (count: number) => `${count} events`;\n',
    "test/audit.test.ts": 'import { recordEvent } from "../src/audit";\nexport const checksAuditWrite = () => recordEvent("checked");\n',
  },
  intent: [
    { kind: "requirement", name: "Every audit event must be saved", expected: "Audit events survive application restart.", implementedBy: ["src/audit.ts", "src/journal.ts"] },
    { kind: "decision", name: "Persist before acknowledging an event", expected: "Only acknowledge an event after the durable write returns.", implementedBy: ["src/journal.ts"] },
  ],
  tasks: [
    { task: "Add a regression test for a failure to persist an audit event before it is acknowledged.", files: ["src/journal.ts", "src/disk.ts", "test/audit.test.ts"], intent: ["Persist before acknowledging an event"] },
    { task: "Investigate the retention risk if recordEvent stops calling the journal.", files: ["src/audit.ts", "src/journal.ts"], intent: ["Every audit event must be saved"] },
  ],
}];
