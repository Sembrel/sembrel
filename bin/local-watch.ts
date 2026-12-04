import { watchLocal } from "../core/local-watch.ts";
import { databasePath } from "../core/store.ts";

const stop = watchLocal(databasePath());
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
