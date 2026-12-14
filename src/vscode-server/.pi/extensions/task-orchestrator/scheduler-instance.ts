/**
 * Shared task scheduler instance.
 *
 * Both the task-orchestrator tools and the /done command operate on this
 * singleton so that /done can reset the in-memory queue when a work plan
 * finishes.
 */

import { TaskScheduler } from "./scheduler.ts";

const DEFAULT_QUEUE_FILE = "/work/tasks/queue.json";

export const scheduler = new TaskScheduler(DEFAULT_QUEUE_FILE);
