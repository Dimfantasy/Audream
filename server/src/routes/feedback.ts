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
 * Four shapes are understood, picked from the endpoint's host:
 *
 *   - 企业微信 group robot — `{msgtype: "markdown", markdown: {content}}`
 *   - 飞书 / Lark group robot — `{msg_type: "text", content: {text}}`
 *   - 钉钉 group robot — `{msgtype: "markdown", markdown: {title, text}}`
 *   - anything else (Web3Forms, Formspree, a relay of your own) — one flat
 *     JSON document with `message` and `subject`.
 *
 * Chat robots answer HTTP 200 even when they refuse (a rotated key, a rate
 * limit), and put the reason in `errcode` / `code`, so the reply body is read
 * as well as the status. Their messages are also byte-capped, and a report
 * with a log tail is longer than the cap: what does not fit is cut at a line
 * and the message says how much was left out.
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
 *  not become two messages in the inbox or two cards in the group. */
const COOLDOWN_MS = 5_000;
let lastAt = 0;

/** 企业微信's markdown message caps at 4096 bytes; leave room for the title and
 *  the cut note rather than let the endpoint reject the whole thing. */
const CHAT_BYTES = 3_900;

type Channel = "wecom" | "feishu" | "dingtalk" | "generic";

export function channelOf(endpoint: string): Channel {
  let host = "";
  try {
    host = new URL(endpoint).hostname.toLowerCase();
  } catch {
    return "generic";
  }
  if (host.endsWith("qyapi.weixin.qq.com")) return "wecom";
  if (host.endsWith("open.feishu.cn") || host.endsWith("open.larksuite.com")) return "feishu";
  if (host.endsWith("oapi.dingtalk.com")) return "dingtalk";
  return "generic";
}

/** `C:\Users\name\…` and its Unix twins, left as `%USERPROFILE%`: the report
 *  needs the shape of the path, never whose it is. */
function redact(text: string): string {
  return text
    .replace(/[A-Za-z]:\\Users\\[^\\\s"']+/g, "%USERPROFILE%")
    .replace(/\/Users\/[^\s/"']+/g, "/Users/<user>")
    .replace(/\/home\/[^\s/"']+/g, "/home/<user>");
}

/** Cut to a byte budget at a line boundary, and say how much went. Chat
 *  robots measure the body in bytes, not characters — a Chinese sentence is
 *  three bytes a character, so counting characters would still overflow. */
export function clampBytes(text: string, max: number): string {
  const size = Buffer.byteLength(text, "utf8");
  if (size <= max) return text;
  let cut = Buffer.from(text, "utf8").subarray(0, max).toString("utf8");
  // A byte cut can land inside a character; drop the replacement it leaves.
  cut = cut.replace(/\uFFFD+$/, "");
  const at = cut.lastIndexOf("\n");
  if (at > max * 0.5) cut = cut.slice(0, at);
  return `${cut}\n…（后面还有 ${size - Buffer.byteLength(cut, "utf8")} 字节，已省略）`;
}

/** 企业微信's markdown is HTML-ish: a `<` in a log line would start a tag and
 *  swallow what follows, so angle brackets are written full-width. */
export function wecomSafe(text: string): string {
  return text.replace(/</g, "＜");
}

interface ProviderReply {
  errcode?: number;
  errmsg?: string;
  code?: number;
  msg?: string;
  success?: boolean;
  message?: string;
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
      input.contact?.trim() ? `\n联系方式：${input.contact.trim()}` : "",
      input.include_diagnostics && input.diagnostics?.trim()
        ? `\n\n${input.diagnostics.trim()}`
        : "",
    ]
      .join("")
      .trim();
    const title = `[Audream ${input.kind === "suggestion" ? "建议" : "反馈"}] ${VERSION}`;
    const message = redact(body);

    const channel = channelOf(endpoint);
    const clamped = clampBytes(message, CHAT_BYTES);
    const payload =
      channel === "wecom"
        ? {
            msgtype: "markdown",
            markdown: { content: wecomSafe(`**${title}**\n${clamped}`) },
          }
        : channel === "feishu"
          ? { msg_type: "text", content: { text: `${title}\n${clamped}` } }
          : channel === "dingtalk"
            ? { msgtype: "markdown", markdown: { title, text: `### ${title}\n\n${clamped}` } }
            : {
                access_key: (settings.feedback_key ?? "").trim() || undefined,
                subject: title,
                _subject: title,
                from_name: "Audream",
                message,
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

    const reply = await response.text().catch(() => "");
    if (!response.ok) {
      log.warning(`feedback endpoint answered ${response.status}: ${reply.slice(0, 300)}`);
      throw new HttpError(
        502,
        `The feedback endpoint refused the report (HTTP ${response.status}). Copy the text instead.`,
      );
    }

    // A chat robot says "no" with 200 and an error code in the body.
    let parsed: ProviderReply = {};
    try {
      parsed = JSON.parse(reply) as ProviderReply;
    } catch {
      /* not JSON: a relay that answers with plain text, or nothing at all */
    }
    const code = parsed.errcode ?? parsed.code;
    if (typeof code === "number" && code !== 0) {
      const reason = parsed.errmsg ?? parsed.msg ?? `code ${code}`;
      log.warning(`feedback endpoint refused it: ${reason}`);
      throw new HttpError(502, `The feedback endpoint refused the report: ${reason}`);
    }
    if (parsed.success === false) {
      log.warning(`feedback endpoint refused it: ${parsed.message ?? "no reason given"}`);
      throw new HttpError(
        502,
        `The feedback endpoint refused the report: ${parsed.message ?? "no reason given"}`,
      );
    }

    log.info(`feedback sent (${input.kind}, ${channel}, ${Buffer.byteLength(message)} bytes)`);
    return { ok: true as const };
  });
}
