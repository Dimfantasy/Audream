/**
 * One report, one POST.
 *
 * The app cannot post to the internet itself — the desktop webview's CSP only
 * lets it talk to this server — and the address a report goes to must not be
 * in the page either: a form endpoint belongs to whoever runs this build, and
 * the page is the part anyone can read. So the report comes here, this server
 * posts it to the configured endpoint, and the browser never learns the
 * endpoint's key.
 *
 * What is sent is what the card showed: the person's words, their optional
 * contact, and — only if they left it ticked — the diagnostics block. The log
 * lines are masked here as well as in the card, because this is the boundary
 * the text actually crosses.
 */

import type { FastifyInstance } from "fastify";

import { VERSION } from "../config.js";
import { getLogger } from "../logging.js";
import { feedbackRequestSchema } from "../schemas.js";
import type { AudreamService } from "../service.js";
import { HttpError } from "./helpers.js";

const log = getLogger("audream.feedback");

/** How long one POST may take before the person is told it did not go. */
const TIMEOUT_MS = 15_000;
/** One every few seconds: a double-click, or a page that submits twice, should
 *  not become two messages in the inbox. */
const COOLDOWN_MS = 5_000;
let lastAt = 0;

function redact(text: string): string {
  return text
    .replace(/[A-Za-z]:\\Users\\[^\\\s"']+/g, "%USERPROFILE%")
    .replace(/\/Users\/[^\s/"']+/g, "/Users/<user>")
    .replace(/\/home\/[^\s/"']+/g, "/home/<user>");
}

export function registerFeedback(app: FastifyInstance, svc: AudreamService): void {
  app.post("/api/feedback", async (request) => {
    const input = feedbackRequestSchema.parse(request.body);
    const settings = svc.getSettings();
    const endpoint = (settings.feedback_endpoint ?? "").trim();
    if (!endpoint) {
      throw new HttpError(
        409,
        "This build has no feedback endpoint configured, so the report was not sent. Copy it instead.",
      );
    }
    const now = Date.now();
    if (now - lastAt < COOLDOWN_MS) {
      throw new HttpError(429, "That report was just sent. Give it a few seconds.");
    }
    lastAt = now;

    const body = [
      input.text.trim(),
      input.contact?.trim() ? `\ncontact: ${input.contact.trim()}` : "",
      input.include_diagnostics && input.diagnostics?.trim()
        ? `\n\n${input.diagnostics.trim()}`
        : "",
    ]
      .join("")
      .trim();
    const subject = `[Audream ${input.kind === "suggestion" ? "建议" : "反馈"}] ${VERSION}`;

    // The shape most form-to-mail services take: `message` is the body,
    // `subject` names it, `access_key` is Web3Forms' public form key. Fields a
    // service does not know are ignored by it, so one shape fits several.
    const payload = {
      access_key: (settings.feedback_key ?? "").trim() || undefined,
      subject,
      _subject: subject,
      from_name: "Audream",
      message: redact(body),
      kind: input.kind,
      app_version: VERSION,
    };

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      log.warning(`feedback POST failed: ${error instanceof Error ? error.message : String(error)}`);
      throw new HttpError(
        502,
        "The report could not be sent. Check this machine's network, or copy the text instead.",
      );
    }

    const text = await response.text().catch(() => "");
    if (!response.ok) {
      log.warning(`feedback endpoint answered ${response.status}: ${text.slice(0, 300)}`);
      throw new HttpError(
        502,
        `The feedback endpoint refused the report (HTTP ${response.status}). Copy the text instead.`,
      );
    }
    log.info(`feedback sent (${input.kind}, ${body.length} chars)`);
    return { ok: true as const };
  });
}
