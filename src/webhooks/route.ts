import type { Config } from "../config/config";
import type { Logger } from "../platform/logger";
import type { Scheduler } from "../platform/scheduler";
import {
  parseWebhook,
  type CheckActivity,
  type InstallationActivity,
  type PushActivity
} from "./events";
import { verifyWebhookSignature } from "./verify-signature";

/**
 * POST /webhook. GitHub gives up on a delivery that takes more than ten seconds and does not retry it, so the
 * request is verified, parsed and acknowledged straight away, and the real work is handed to the scheduler to
 * finish after the response has gone.
 */

export interface WebhookDeps {
  config: Pick<Config, "webhookSecret">;
  logger: Logger;
  scheduler: Scheduler;
  onPush(push: PushActivity): Promise<void>;
  onChecks(activity: CheckActivity): Promise<void>;
  onInstallation(activity: InstallationActivity): Promise<void>;
}

export const handleWebhookRequest = async (
  request: Request,
  deps: WebhookDeps
): Promise<Response> => {
  const deliveryId = request.headers.get("x-github-delivery") ?? "unknown";
  const eventName = request.headers.get("x-github-event");
  const logger = deps.logger.child({ delivery: deliveryId, event: eventName });

  // The signature covers the exact bytes sent, so it is checked on those bytes before anything is parsed.
  const body = await request.arrayBuffer();
  const signature = request.headers.get("x-hub-signature-256");
  const verified = await verifyWebhookSignature(body, signature, deps.config.webhookSecret);
  if (!verified.ok) {
    logger.warn("webhook rejected", { reason: verified.reason });
    return Response.json({ error: "The signature could not be verified" }, { status: 401 });
  }

  if (eventName === null) {
    logger.warn("webhook rejected", { reason: "the event header is missing" });
    return Response.json({ error: "The X-GitHub-Event header is required" }, { status: 400 });
  }
  if (eventName === "ping") {
    logger.info("webhook ping");
    return Response.json({ ok: true, pong: true });
  }

  let payload: unknown;
  try {
    const text = new TextDecoder().decode(body);
    payload = JSON.parse(text);
  } catch {
    logger.warn("webhook rejected", { reason: "the body is not JSON" });
    return Response.json({ error: "The body is not JSON" }, { status: 400 });
  }

  const parsed = parseWebhook(eventName, payload);
  switch (parsed.kind) {
    case "ignored":
      logger.debug("webhook ignored", { reason: parsed.reason });
      return accepted("ignored");
    case "invalid":
      // Not a reason to make GitHub retry or to crash: record what was wrong, with the delivery to look it up by.
      logger.warn("webhook payload not understood", { problems: parsed.problems });
      return accepted("invalid");
    case "push": {
      const work = finish(logger, () => deps.onPush(parsed));
      deps.scheduler.defer(work);
      return accepted("queued");
    }
    case "checks": {
      const work = finish(logger, () => deps.onChecks(parsed));
      deps.scheduler.defer(work);
      return accepted("queued");
    }
    case "installation": {
      const work = finish(logger, () => deps.onInstallation(parsed));
      deps.scheduler.defer(work);
      return accepted("queued");
    }
  }
};

const accepted = (outcome: "ignored" | "invalid" | "queued"): Response => {
  return Response.json({ ok: true, outcome }, { status: 202 });
};

/** Logs a failure with the delivery that caused it, and still lets it fail, so a test (or the runtime) sees it. */
const finish = async (logger: Logger, work: () => Promise<void>): Promise<void> => {
  try {
    await work();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error("webhook handler failed", { error: message });
    throw error;
  }
};
