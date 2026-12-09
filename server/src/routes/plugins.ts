/**
 * Plugins: weights for things that are not generation models (singing-voice
 * conversion, stem separation) — and the one program package, HOT-Step, which
 * carries the LoRA trainers and the caption CLI.
 *
 * The app's model list is a picker; these are never picked, so they have their
 * own small download surface.
 */

import { spawn } from "node:child_process";
import { dirname } from "node:path";

import type { FastifyInstance } from "fastify";

import type { AudreamService } from "../service.js";
import { HttpError } from "./helpers.js";

type IdParams = { Params: { plugin_id: string } };

/** Open the OS file manager on `path`. Local-only app: the browser and the
 *  server share a machine, so this is the same trust boundary as reading the
 *  file. */
function reveal(path: string): void {
  const child =
    process.platform === "win32"
      ? spawn("explorer.exe", [path], { detached: true, stdio: "ignore" })
      : process.platform === "darwin"
        ? spawn("open", [path], { detached: true, stdio: "ignore" })
        : spawn("xdg-open", [path], { detached: true, stdio: "ignore" });
  child.unref();
}

export function registerPlugins(app: FastifyInstance, svc: AudreamService): void {
  app.get("/api/plugins", async () => ({ plugins: await svc.plugins.status() }));

  app.post<IdParams>("/api/plugins/:plugin_id/download", async (request, reply) => {
    const body = (request.body ?? {}) as { variant?: string | null };
    try {
      await svc.plugins.start(request.params.plugin_id, body.variant ?? undefined);
    } catch (exc) {
      throw new HttpError(400, exc instanceof Error ? exc.message : String(exc));
    }
    return reply.code(202).send({ ok: true });
  });

  /** `remove_partial: false`（默认）是暂停，保留 .part 下次续传；true 才删掉。 */
  app.post<IdParams>("/api/plugins/:plugin_id/download/abort", async (request, reply) => {
    const body = (request.body ?? {}) as { remove_partial?: boolean };
    await svc.plugins.abort(request.params.plugin_id, body.remove_partial ?? false);
    return reply.code(204).send();
  });

  /** Show the installed program (or the downloaded weights) in the file
   *  manager — the card says where it went, and this is how you get there. */
  app.post<IdParams>("/api/plugins/:plugin_id/reveal", async (request, reply) => {
    const spec = svc.plugins.spec(request.params.plugin_id);
    if (!spec) throw new HttpError(404, "Unknown plugin");
    const program = svc.plugins.runtimeDir(spec);
    const status = (await svc.plugins.status()).find((p) => p.id === spec.id);
    // The program's folder when it is unpacked; otherwise the folder holding
    // the archive, so a half-finished download is still somewhere you can see.
    const target = program && status?.installed ? program : (status?.path ?? dirname(spec.folder));
    reveal(target);
    return reply.code(204).send();
  });

  /** `?variant=q8_0` removes just that precision; without it the whole plugin
   *  goes. Two precisions of one model are separate downloads, so they are
   *  separate deletions too. */
  app.delete<IdParams>("/api/plugins/:plugin_id", async (request, reply) => {
    const query = (request.query ?? {}) as { variant?: string };
    try {
      await svc.plugins.remove(request.params.plugin_id, query.variant || undefined);
    } catch (exc) {
      throw new HttpError(404, exc instanceof Error ? exc.message : String(exc));
    }
    return reply.code(204).send();
  });
}
