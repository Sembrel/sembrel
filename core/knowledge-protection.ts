import type { Store } from "./store.ts";

export function assertUnprotected(store: Store, workspace: string, ...entities: (string | null | undefined)[]) {
  for (const id of new Set(entities.filter(Boolean))) {
    if (store.get("SELECT 1 FROM knowledge_protection WHERE workspace_id=? AND entity_id=?", workspace, id!)) {
      throw new Error("This concept is protected. Ask a human reviewer to make the change.");
    }
  }
}

export function protectKnowledge(store: Store, workspace: string, entity: string, actor: string, enabled: boolean) {
  store.entity(workspace, entity, true);
  if (enabled) store.run("INSERT OR IGNORE INTO knowledge_protection VALUES (?,?,?,?)", workspace, entity, actor, Date.now());
  else store.run("DELETE FROM knowledge_protection WHERE workspace_id=? AND entity_id=?", workspace, entity);
  return enabled;
}
