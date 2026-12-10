import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectIntelligence } from "../core/intelligence-synthesis.ts";
import { openLiveProject } from "../core/service.ts";
import { Store } from "../core/store.ts";
import { finishIntelligence, writeProject } from "./cold-start.ts";

/**
 * Independent multi-component software comprehension benchmark.
 * Evaluates functional relevance, DI/interface workflow reconstruction,
 * telemetry/smoke-script/UI-accessory decoy rejection, ambiguous dispatch disclosure,
 * and abstention on nonexistent features — across synthetic multi-file applications
 * independent of neutronide.
 */
interface BenchmarkCase {
  id: string;
  query: string;
  mustInclude: string[];
  mustReject: string[];
  expectWorkflow?: boolean;
  expectAbstain?: boolean;
  expectOpenDisclosure?: boolean;
}

const files: Record<string, string> = {
  // Decoys: telemetry, smoke scripts, test mocks, highly-connected UI content parts
  "src/telemetry/messagingTelemetry.ts": `
    export function sendUserMessageTelemetry(user: string, msg: string) { return user + ":" + msg; }
    export function sendOffTopicMessageTelemetry(msg: string) { return msg; }
    export class MessageTelemetryService {
      recordMessageSent(msg: string) { return sendUserMessageTelemetry("u", msg); }
    }
  `,
  ".github/scripts/message-smoke.ts": `
    export function sendUserMessage(text: string) { return "smoke:" + text; }
  `,
  "src/messaging/test/mockMessagingService.ts": `
    import { IMessagingService } from "../common/messagingTypes";
    export class MockMessagingService implements IMessagingService {
      sendMessage(channelId: string, body: string) { return { id: "mock", channelId, body }; }
    }
  `,
  "src/messaging/ui/messageContentParts.ts": `
    export interface IMessageContentPart { render(): string }
    export class TextMessageContentPart implements IMessageContentPart { render() { return "text"; } }
    export class ImageMessageContentPart implements IMessageContentPart { render() { return "img"; } }
    export class CodeMessageContentPart implements IMessageContentPart { render() { return "code"; } }
    export class QuoteMessageContentPart implements IMessageContentPart { render() { return "quote"; } }
    export class LinkMessageContentPart implements IMessageContentPart { render() { return "link"; } }
    export class MessageModelPickerService { pick() { return "default"; } }
  `,

  // Real domain architecture with VS Code-style DI tokens (const + interface same name)
  "src/messaging/common/messagingTypes.ts": `
    export const IMessagingService = "IMessagingService";
    export interface IMessagingService {
      sendMessage(channelId: string, body: string): Promise<unknown>;
    }
    export const IMessageRouter = "IMessageRouter";
    export interface IMessageRouter {
      dispatch(channelId: string, payload: string): Promise<unknown>;
    }
    export const IMessageStore = "IMessageStore";
    export interface IMessageStore {
      append(channelId: string, body: string): void;
    }
    export interface ITransportAdapter {
      deliver(payload: string): Promise<void>;
    }
  `,
  "src/messaging/common/messageStore.ts": `
    import { IMessageStore } from "./messagingTypes";
    export class MessageStore implements IMessageStore {
      private entries: string[] = [];
      append(channelId: string, body: string) {
        if (!channelId) throw new Error("missing channel");
        this.entries.push(channelId + ":" + body);
      }
      list() { return this.entries; }
    }
  `,
  "src/messaging/common/transports.ts": `
    import { ITransportAdapter } from "./messagingTypes";
    export class HttpTransportAdapter implements ITransportAdapter {
      async deliver(payload: string) { return void payload; }
    }
    export class SocketTransportAdapter implements ITransportAdapter {
      async deliver(payload: string) { return void payload; }
    }
  `,
  "src/messaging/common/messageRouter.ts": `
    import { IMessageRouter, ITransportAdapter } from "./messagingTypes";
    export class MessageRouter implements IMessageRouter {
      constructor(private readonly transport: ITransportAdapter) {}
      async dispatch(channelId: string, payload: string) {
        if (!payload) throw new Error("empty payload");
        return this.transport.deliver(channelId + ":" + payload);
      }
    }
  `,
  "src/messaging/common/messagingService.ts": `
    import { IMessagingService, IMessageRouter, IMessageStore } from "./messagingTypes";
    export class MessagingService implements IMessagingService {
      constructor(
        private readonly store: IMessageStore,
        private readonly router: IMessageRouter,
      ) {}
      async sendMessage(channelId: string, body: string) {
        if (!body.trim()) return null;
        return this.sendMessageInternal(channelId, body);
      }
      async sendMessageInternal(channelId: string, body: string) {
        this.store.append(channelId, body);
        try {
          return await this.router.dispatch(channelId, body);
        } catch (err) {
          throw err;
        }
      }
    }
  `,
  "src/messaging/browser/messageComposerWidget.ts": `
    import { IMessagingService } from "../common/messagingTypes";
    export class MessageComposerWidget {
      constructor(private readonly messagingService: IMessagingService) {}
      async submitMessage(channelId: string, draft: string) {
        if (!draft) return;
        return this.messagingService.sendMessage(channelId, draft);
      }
    }
  `,

  // Second subsystem: Plugin/connector registry with discovery + lifecycle
  "src/connector/common/connectorTypes.ts": `
    export const IConnectorRegistry = "IConnectorRegistry";
    export interface IConnectorRegistry { register(id: string): void; resolve(id: string): unknown; }
    export const IConnectorDiscovery = "IConnectorDiscovery";
    export interface IConnectorDiscovery { discover(): string[]; }
  `,
  "src/connector/common/connectorDiscovery.ts": `
    import { IConnectorDiscovery, IConnectorRegistry } from "./connectorTypes";
    export class ConnectorDiscovery implements IConnectorDiscovery {
      constructor(private readonly registry: IConnectorRegistry) {}
      discover() {
        this.registry.register("local");
        return ["local"];
      }
    }
  `,
  "src/connector/common/connectorRegistry.ts": `
    import { IConnectorRegistry } from "./connectorTypes";
    export class ConnectorRegistry implements IConnectorRegistry {
      private items = new Map<string, boolean>();
      register(id: string) { if (!id) throw new Error("bad id"); this.items.set(id, true); }
      resolve(id: string) { return this.items.get(id); }
    }
  `,
  "src/connector/common/connectorService.ts": `
    import { IConnectorDiscovery, IConnectorRegistry } from "./connectorTypes";
    export class ConnectorService {
      constructor(
        private readonly discovery: IConnectorDiscovery,
        private readonly registry: IConnectorRegistry,
      ) {}
      async startAll() {
        const ids = this.discovery.discover();
        return ids.map(id => this.registry.resolve(id));
      }
    }
  `,
};

const cases: BenchmarkCase[] = [
  {
    id: "messaging-architecture",
    query: "How does messaging work?",
    mustInclude: ["MessagingService", "MessageRouter", "MessageStore", "MessageComposerWidget"],
    mustReject: ["IMessageContentPart", "MessageModelPickerService", "sendUserMessageTelemetry", "MockMessagingService"],
  },
  {
    id: "messaging-workflow",
    query: "What happens when a user sends a messaging message?",
    mustInclude: ["MessageComposerWidget", "MessagingService", "MessageStore", "MessageRouter"],
    mustReject: ["sendUserMessageTelemetry", "sendOffTopicMessageTelemetry", "message-smoke.ts", "MockMessagingService"],
    expectWorkflow: true,
    expectOpenDisclosure: true,
  },
  {
    id: "telemetry-explicit",
    query: "How does messaging telemetry work?",
    mustInclude: ["MessageTelemetryService"],
    mustReject: ["MockMessagingService"],
  },
  {
    id: "connector-architecture",
    query: "How do connectors work?",
    mustInclude: ["ConnectorService", "ConnectorRegistry", "ConnectorDiscovery"],
    mustReject: ["sendUserMessageTelemetry"],
  },
  {
    id: "nonexistent-feature",
    query: "How does the quantum billing engine work?",
    mustInclude: [],
    mustReject: ["MessagingService", "ConnectorService"],
    expectAbstain: true,
  },
];

export function runComprehensionBenchmark() {
  const scratch = join(tmpdir(), `sembrel-comp-bench-${Date.now()}`);
  const dbPath = join(scratch, "bench.sqlite");
  const repoDir = join(scratch, "repo");
  writeProject(repoDir, files);
  const store = new Store(dbPath);
  try {
    const project = openLiveProject(store, { paths: [repoDir], name: "comprehension-bench" });
    finishIntelligence(store, project.id);

    const results = cases.map(item => {
      const t0 = performance.now();
      const response = inspectIntelligence(store, project.id, { operation: "investigate", query: item.query }) as {
        kind: string;
        answer?: {
          status: string;
          directAnswer: string;
          components: { name: string }[];
          workflow: { actor: string; operation: string; unresolved?: string[] }[];
          gaps: string[];
          work: Record<string, unknown>;
        };
      };
      const ms = Math.round((performance.now() - t0) * 10) / 10;
      const serialized = JSON.stringify(response);

      // Lexical baseline on raw source lines
      const words = item.query.toLowerCase().match(/[a-z]{3,}/g) ?? [];
      const lexTop = Object.entries(files)
        .flatMap(([path, text]) => text.split("\n").map(line => ({
          path,
          line,
          score: words.reduce((s, w) => s + Number(line.toLowerCase().includes(w)), 0),
        })))
        .filter(x => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 8);
      const lexText = JSON.stringify(lexTop);

      const matched = item.mustInclude.filter(needle => serialized.includes(needle));
      const leaked = item.mustReject.filter(needle => serialized.includes(needle));
      const lexMatched = item.mustInclude.filter(needle => lexText.includes(needle));
      const lexLeaked = item.mustReject.filter(needle => lexText.includes(needle));

      const abstained = response.answer?.status === "insufficient";
      const hasWorkflow = (response.answer?.workflow.length ?? 0) >= 3;
      const disclosedOpen = Boolean(
        response.answer?.workflow.some(s => (s.unresolved?.length ?? 0) > 0) ||
        response.answer?.gaps.some(g => /unresolved|open|ambiguous|implementations/i.test(g)),
      );

      const passed =
        matched.length === item.mustInclude.length &&
        leaked.length === 0 &&
        (!item.expectWorkflow || hasWorkflow) &&
        (!item.expectAbstain || abstained) &&
        (!item.expectOpenDisclosure || disclosedOpen);

      return {
        id: item.id,
        passed,
        ms,
        estimatedTokens: Math.ceil(serialized.length / 4),
        matched: `${matched.length}/${item.mustInclude.length}`,
        leaked,
        abstained,
        workflowStages: response.answer?.workflow.length ?? 0,
        disclosedOpen,
        lexical: {
          matched: `${lexMatched.length}/${item.mustInclude.length}`,
          leaked: lexLeaked,
        },
      };
    });
    return results;
  } finally {
    store.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.url === `file:///${process.argv[1].replaceAll("\\", "/")}` || process.argv[1]?.endsWith("comprehension-benchmark.ts")) {
  const results = runComprehensionBenchmark();
  console.log(JSON.stringify(results, null, 2));
  if (results.some(r => !r.passed)) process.exitCode = 1;
}
