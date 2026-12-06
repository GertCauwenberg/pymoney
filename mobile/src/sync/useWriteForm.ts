/**
 * The form-side write hook (E5.3): submit one draft through the write path
 * and keep the two things a form shows — the submit state and the server's
 * refusal, verbatim. A write the server could not confirm resolves as a
 * queued success (it shows at once, marked pending); the query refresh rides
 * the coordinator's `onSettled`.
 */
import { useCallback, useState } from "react";

import type { CommandDraft } from "@pymoney/sync";

import type { WriteOutcome } from "../offline/writes";
import { useWrite } from "./SyncProvider";

export interface WriteForm {
  submit: (draft: CommandDraft, idempotencyKey: string) => Promise<WriteOutcome>;
  submitting: boolean;
  /** The server's message, verbatim, when it refused the command. */
  error: string | null;
}

export function useWriteForm(bookId: string): WriteForm {
  const write = useWrite();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = useCallback(
    async (draft: CommandDraft, idempotencyKey: string): Promise<WriteOutcome> => {
      setSubmitting(true);
      setError(null);
      try {
        return await write(bookId, draft, idempotencyKey);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
        throw caught;
      } finally {
        setSubmitting(false);
      }
    },
    [write, bookId],
  );

  return { submit, submitting, error };
}
