/**
 * The outbox replay state machine (`docs/sync-protocol.md` §6): send the
 * queue in order and classify each answer exactly as desktop's
 * `offline.py:_replay` does.
 *
 * A status that judges *the command itself* (unbalanced, conflict, gone) is a
 * rejection: the entry is marked rejected with the server's message verbatim
 * and the book is rebuilt around it. A status about *the caller* or *the
 * moment* — not logged in, not allowed right now, throttled, server down —
 * says nothing about the command, so the replay stops and the queue stays:
 * discarding a queued write because a session expired would be silent data
 * loss. Rejections do not stop the replay; everything else does.
 */
import type { OutboxEntry, Rejection } from "./outbox";

/** What one request produced. `message` is the server's, verbatim. */
export interface SendResponse {
  status: number;
  message?: string;
}

/** One request for one entry. Throws when the server cannot be reached. */
export type SendCommand = (entry: OutboxEntry) => Promise<SendResponse>;

/** Why the replay stopped before the end of the queue. */
export type ReplayStop =
  | { reason: "offline" }
  | { reason: "unauthorized" }
  | { reason: "unavailable"; status: number };

export interface ReplayResult {
  /** 2xx: the entries to dequeue. */
  sent: OutboxEntry[];
  /** 4xx that judged the command: mark rejected and rebuild the book. */
  rejected: Rejection[];
  /** Where the replay stopped; every entry at and beyond it is untouched. */
  stopped: ReplayStop | null;
}

/** "Come back later" statuses: nothing judged the command, so nothing is lost. */
const TRY_AGAIN_LATER = new Set([403, 408, 425, 429]);

export async function replayQueue(
  entries: readonly OutboxEntry[],
  send: SendCommand,
): Promise<ReplayResult> {
  const result: ReplayResult = { sent: [], rejected: [], stopped: null };
  for (const entry of entries) {
    let response: SendResponse;
    try {
      response = await send(entry);
    } catch {
      result.stopped = { reason: "offline" };
      return result;
    }
    if (response.status >= 200 && response.status < 300) {
      result.sent.push(entry);
      continue;
    }
    if (response.status === 401) {
      // The session is gone, not the work. The client's 401 hook forgets the
      // token; the queue survives and drains on the first sync after a login.
      result.stopped = { reason: "unauthorized" };
      return result;
    }
    if (response.status >= 500 || TRY_AGAIN_LATER.has(response.status)) {
      result.stopped = { reason: "unavailable", status: response.status };
      return result;
    }
    // 400 / 404 / 409 / 422 and any other judgement of the command itself.
    result.rejected.push({ entry, status: response.status, message: response.message ?? "" });
  }
  return result;
}
