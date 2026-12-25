// Meta expects a 200 within a few seconds or it retries the webhook, but grading can call an
// LLM. So the webhook acks immediately and messages are processed here, in the background:
// in order per learner (a learner's 2nd message waits for their 1st), in parallel across learners.
// Duplicates are safe because the engine dedupes by WhatsApp message id.
//
// This is in-process on purpose (one instance is plenty at this scale). For several instances,
// swap it for a durable queue (SQS / Postgres SKIP LOCKED jobs table) with the same interface.

export function createQueue({ handle, logger, maxPending = 1000 }) {
  const chains = new Map(); // waId -> promise of that learner's latest job
  let pending = 0;

  function push(msg) {
    if (pending >= maxPending) {
      logger.error({ pending }, 'queue full, dropping message (WhatsApp will not retry an acked webhook)');
      return false;
    }
    pending += 1;
    const prev = chains.get(msg.from) ?? Promise.resolve();
    const job = prev
      .then(() => handle(msg))
      .catch((err) => logger.error({ err: err.message, msgId: msg.id }, 'job failed'))
      .finally(() => {
        pending -= 1;
        if (chains.get(msg.from) === job) chains.delete(msg.from);
      });
    chains.set(msg.from, job);
    return true;
  }

  // Resolves when everything queued so far is done (tests, graceful shutdown).
  async function idle() {
    while (chains.size) await Promise.allSettled([...chains.values()]);
  }

  return { push, idle, get pending() { return pending; } };
}
