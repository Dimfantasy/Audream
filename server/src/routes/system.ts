/**
 * Live machine stats for the sidebar's performance card: GPU name, GPU
 * utilisation, VRAM, power draw, plus the host's RAM and CPU load.
 *
 * The GPU half comes from `nvidia-smi --query-gpu`, which is the only
 * machine-readable source on this box; the CPU and RAM half comes from `os`.
 * Both are cheap enough for a three-second poll, and nothing here touches the
 * model runtime.
 */

import { execFile } from "node:child_process";
import { cpus, freemem, totalmem } from "node:os";

import type { FastifyInstance } from "fastify";

import type { Capabilities } from "../capabilities.js";

const SMI_ARGS = [
  "--query-gpu=name,utilization.gpu,memory.used,memory.total,power.draw,power.limit,temperature.gpu",
  "--format=csv,noheader,nounits",
];

interface GpuStats {
  name: string | null;
  util_percent: number | null;
  vram_used_mb: number | null;
  vram_total_mb: number | null;
  power_w: number | null;
  power_limit_w: number | null;
  /** Laptop GPUs often report no power draw at all; the temperature is still
   *  there, and it is the number that tells you the card is working. */
  temp_c: number | null;
}

interface CpuSample {
  idle: number;
  total: number;
}

function sampleCpu(): CpuSample {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus()) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

let previousCpu: CpuSample | null = null;

/** Load since the previous call, in percent; null on the first call. */
function cpuPercent(now: CpuSample): number | null {
  if (!previousCpu) return null;
  const idle = now.idle - previousCpu.idle;
  const total = now.total - previousCpu.total;
  if (total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((1 - idle / total) * 100)));
}

/** The last sample that worked, and when it was taken. A laptop dGPU can take a
 *  second or two to answer nvidia-smi (it may be power-gated), and a single slow
 *  poll used to blank the card — or, worse, leave the numbers frozen with no
 *  hint that they were old. Keeping the last good one makes a missed poll a
 *  non-event, and carrying its timestamp lets the card say how old it is. */
let lastGoodGpu: GpuStats | null = null;
let lastGoodGpuAt = 0;

/** How long one nvidia-smi answer is reused. The card polls every two seconds;
 *  this only exists so two windows (or a tab and the desktop shell) asking at
 *  the same moment spawn one process instead of two. */
const GPU_TTL_MS = 1_200;

let cachedGpu: { at: number; stats: GpuStats } | null = null;
let runningGpu: Promise<{ stats: GpuStats; at: number }> | null = null;

function smi(): Promise<{ stats: GpuStats; at: number }> {
  return new Promise((resolve) => {
    execFile("nvidia-smi", SMI_ARGS, { timeout: 6_000, windowsHide: true }, (error, stdout) => {
      if (error || !stdout) {
        // The timestamp stays the old one on purpose: the caller turns it into
        // an age, and numbers that have stopped moving should look old.
        resolve({
          stats:
            lastGoodGpu ??
            {
              name: null,
              util_percent: null,
              vram_used_mb: null,
              vram_total_mb: null,
              power_w: null,
              power_limit_w: null,
              temp_c: null,
            },
          at: lastGoodGpu ? lastGoodGpuAt : 0,
        });
        return;
      }
      const first = stdout.trim().split(/\r?\n/)[0] ?? "";
      const [name, util, used, total, power, limit, temp] = first.split(",").map((p) => p.trim());
      const num = (v: string | undefined) => {
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      };
      const stats: GpuStats = {
        name: name || null,
        util_percent: num(util),
        vram_used_mb: num(used),
        vram_total_mb: num(total),
        power_w: num(power),
        power_limit_w: num(limit),
        temp_c: num(temp),
      };
      lastGoodGpu = stats;
      lastGoodGpuAt = Date.now();
      resolve({ stats, at: lastGoodGpuAt });
    });
  });
}

/** One GPU read, shared for `GPU_TTL_MS`; returns when it was actually sampled. */
async function gpuSample(): Promise<{ stats: GpuStats; ageMs: number }> {
  const now = Date.now();
  if (cachedGpu && now - cachedGpu.at < GPU_TTL_MS) {
    return { stats: cachedGpu.stats, ageMs: now - cachedGpu.at };
  }
  runningGpu ??= smi().finally(() => {
    runningGpu = null;
  });
  const { stats, at } = await runningGpu;
  if (at > 0) cachedGpu = { at, stats };
  return { stats, ageMs: at === 0 ? 0 : Date.now() - at };
}

export function registerSystem(app: FastifyInstance, caps: () => Capabilities): void {
  app.get("/api/system", async () => {
    const now = sampleCpu();
    const cpu = cpuPercent(now);
    previousCpu = now;
    // The GPU readout is a host capability: a sandboxed server answers with
    // the shape but no name, so the card shows CPU and RAM and nothing else.
    const gpu = caps().gpu_status
      ? await gpuSample()
      : { stats: null, ageMs: 0 };
    const totalRam = totalmem();
    const freeRam = freemem();
    return {
      gpu: gpu.stats,
      // Zero when the read just happened. Anything older than a few seconds
      // means nvidia-smi stopped answering and `gpu` is the last good read.
      gpu_age_ms: gpu.ageMs,
      cpu_percent: cpu,
      ram: {
        used_mb: Math.round((totalRam - freeRam) / 1048576),
        total_mb: Math.round(totalRam / 1048576),
      },
    };
  });
}
