/** Frozen before the accuracy implementation. Authored source contracts, not an
 * independent external benchmark. Validation cases are reported separately. */
export const accuracyFiles: Record<string, string> = {
  "package.json": JSON.stringify({ name: "parcel-channel", exports: "./src/index.ts" }),
  "src/index.ts": `export default function createParcelChannel() {
  const listeners = new Map<string, Function[]>();
  let closed = false;
  function subscribeParcel(topic:string, listener:Function) {
    const group = listeners.get(topic) ?? [];
    group.push(listener);
    listeners.set(topic, group);
    return () => unsubscribeParcel(topic, listener);
  }
  function unsubscribeParcel(topic:string, listener:Function) {
    const group = listeners.get(topic) ?? [];
    const index = group.indexOf(listener);
    if (index >= 0) group.splice(index, 1);
  }
  return {
    subscribeParcel,
    unsubscribeParcel,
    publishParcel(topic:string, parcel:unknown) {
      if (closed) throw new Error('closed');
      for (const listener of listeners.get(topic) ?? []) listener(parcel);
    },
    closeParcel() { closed = true; listeners.clear(); }
  };
}`,
  "src/cache.ts": `export function memoizeParcel(fn:Function) {
  const cache = new Map<string,unknown>();
  return function lookupParcel(key:string) {
    if (cache.has(key)) return cache.get(key);
    const value = fn(key);
    cache.set(key, value);
    return value;
  };
}`,
  "src/controller.ts": `export class ParcelController {
  pending = new Map<string,AbortController>();
  submitParcel(id:string) { const token = new AbortController(); this.pending.set(id, token); return this.runParcel(id, token.signal); }
  cancelParcel(id:string) { const token = this.pending.get(id); if (token) { token.abort(); this.pending.delete(id); } }
  runParcel(id:string, signal:AbortSignal) { return deliverParcel(id, signal); }
}
export function deliverParcel(id:string, signal:AbortSignal) { if (signal.aborted) throw new Error('aborted'); return id; }
export function cancelParcelTelemetry(request:unknown) { console.info(request); }
`,
  "src/deferred.ts": `export function deferParcel(fn:Function, delay:number) {
  let timer: ReturnType<typeof setTimeout>;
  return (...args:unknown[]) => {
    clearTimeout(timer);
    return new Promise(resolve => { timer = setTimeout(() => resolve(fn(...args)), delay); });
  };
}`,
};

export interface AccuracyCase {
  id: string;
  split: "development" | "validation";
  query: string;
  obligations: string[][];
  forbidden?: string[];
  abstain?: boolean;
}
export const accuracyCases: AccuracyCase[] = [
  { id: "factory", split: "development", query: "How does the parcel channel work?", obligations: [["subscribeParcel"], ["publishParcel"], ["listeners"], ["returned", "exposes"], ["invocation", "invoked"]] },
  { id: "publish", split: "development", query: "What happens when a parcel is published?", obligations: [["publishParcel"], ["listener(parcel)"], ["closed"], ["nested", "returned"]] },
  { id: "memo", split: "development", query: "How does parcel memoization work?", obligations: [["memoizeParcel"], ["cache.has"], ["cache.get"], ["cache.set"], ["fn(key)"]] },
  { id: "cancel", split: "development", query: "What happens when a user cancels a parcel request?", obligations: [["cancelParcel"], ["token.abort"], ["pending.delete"]], forbidden: ["cancelParcelTelemetry", "submitParcel"] },
  { id: "negative", split: "development", query: "How does parcel encryption work?", obligations: [], abstain: true },
  { id: "unsubscribe", split: "validation", query: "What happens when a parcel listener is unsubscribed?", obligations: [["unsubscribeParcel"], ["group.splice"], ["index >= 0"]] },
  { id: "close", split: "validation", query: "What happens when a parcel channel is closed?", obligations: [["closeParcel"], ["closed = true"], ["listeners.clear"]] },
  { id: "defer", split: "validation", query: "How does deferParcel work?", obligations: [["clearTimeout"], ["setTimeout"], ["fn(...args)"], ["callback", "nested"], ["returned"]] },
  { id: "submit", split: "validation", query: "What happens when a parcel is submitted?", obligations: [["submitParcel"], ["runParcel"], ["deliverParcel"], ["pending.set"]], forbidden: ["cancelParcelTelemetry"] },
  { id: "negative-transfer", split: "validation", query: "What happens when a parcel is encrypted?", obligations: [], abstain: true },
];
