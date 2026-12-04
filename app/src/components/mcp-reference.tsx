/**
 * The MCP half of the Developers page: how to connect a client, what the tools
 * actually take, what a real agent turn looks like, and what to do when the
 * connection does not come up.
 *
 * The tool list is not transcribed here any more. It lives in
 * `@/content/mcp/tools`, derived from `server/src/mcp/server.ts` — the MCP tool
 * surface is defined by `registerTool` calls and zod schemas rather than by the
 * OpenAPI document, so unlike the HTTP reference this part cannot be generated
 * from `/openapi.json`. It used to be a local array, and it drifted: five tools
 * documented against twenty on the server, and a citation of
 * `backend/src/soundbox/mcp_server.py`, a Python module deleted when the server
 * moved to TypeScript. Sharing one content module with the marketing page makes
 * that drift show up in two places at once instead of hiding in this file.
 *
 * The Claude-side setup steps are written as text rather than screenshots on
 * purpose. Product UI moves; `claude mcp add --transport http …` and the shape
 * of a config file do not, and an instruction that says exactly what to type
 * survives a redesign that would leave a screenshot lying.
 */

import type { ReactNode } from "react";

import { McpClientGuides } from "@/components/mcp-clients";
import { mcpClients } from "@/content/mcp/clients";
import {
  C,
  CopyBlock,
  Disclosure,
  DocSection,
  DocSubsection,
  FieldList,
  Note,
} from "@/components/docs-primitives";
import { MCP_TOOLS, MCP_TOOL_GROUPS } from "@/content/mcp/tools";
import { ChevronDownIcon } from "@/lib/icons";

const SOUND_RESULT = `{
  "id": "987a0eae-6c0e-45e8-b777-81cfe4d15af3",
  "name": "Door slam 01",
  "path": "C:\\\\Users\\\\you\\\\.audream\\\\sounds\\\\987a0eae-….wav",
  "url": "/files/987a0eae-6c0e-45e8-b777-81cfe4d15af3.wav",
  "model": "stable-audio-open-small",
  "prompt": "heavy wooden door slam, dry room",
  "duration_s": 3.0,
  "sample_rate": 44100,
  "channels": 2,
  "seed": 752071476,
  "tags": ["door", "impact"]
}`;

/* --------------------------------------------------------------- connect */

export function McpConnect({ origin }: { origin: string }) {
  // Spawned by absolute path rather than by name. `npx audream-mcp` cannot
  // resolve — the package is private — and npm links the bin only into the
  // checkout's own node_modules/.bin, which is not on the PATH an MCP client
  // spawns with. The Agents page shows this line with the path already filled
  // in for the running install; here there is no server to ask.
  const stdioConfig = JSON.stringify(
    {
      mcpServers: {
        audream: {
          command: "node",
          args: ["/absolute/path/to/audream/server/dist/mcp/stdio.js"],
          env: { AUDREAM_URL: origin },
        },
      },
    },
    null,
    2,
  );

  return (
    <DocSection
      id="mcp-connect"
      title="Connect an MCP client"
      intro={
        <>
          The MCP server runs inside the main Audream process at <C>{origin}/mcp</C>. There is no
          second daemon to start, but this app must be running for any of it to work.
        </>
      }
    >
      <Note>
        Before connecting a client, install at least one model on the{" "}
        <strong className="text-foreground">Models</strong> page. An agent calling{" "}
        <C>audream.generate</C> with nothing installed gets an error telling the user to go there.
      </Note>

      <McpClientGuides clients={mcpClients(`${origin}/mcp`)} />

      <DocSubsection id="mcp-stdio-bridge" title="Audream's own stdio bridge">
        <p className="text-muted-foreground text-sm">
          For stdio-only clients on a machine without Node.js, where <C>mcp-remote</C> is not an
          option. The bridge is a thin proxy onto the running server: it loads no models, so two
          copies of a diffusion model never compete for one GPU. It covers the six sound tools,
          not speech, stories or arrangement.
        </p>
        <CopyBlock code={stdioConfig} language="json" label="Copy the stdio bridge config" />
        <Note>
          <C>AUDREAM_URL</C> tells the bridge where the server is; it defaults to{" "}
          <C>http://127.0.0.1:17494</C> and only needs setting if you moved the port. The path in{" "}
          <C>args</C> must be absolute, and must be the built <C>server/dist/mcp/stdio.js</C>. The
          Agents page prints it with the path already resolved for this install.
        </Note>
      </DocSubsection>
    </DocSection>
  );
}

/* ----------------------------------------------------------------- tools */

/** A one-word warning on the summary row, so it is visible before opening. */
function ToolBadge({ kind }: { kind: "slow" | "destructive" }) {
  return (
    <span
      className={
"label-caps shrink-0 rounded px-1 py-px" +
        (kind === "destructive"
          ? "bg-destructive/10 text-destructive"
          : "bg-muted text-muted-foreground")
      }
    >
      {kind === "destructive" ? "deletes" : "blocks"}
    </span>
  );
}

export function McpTools() {
  return (
    <DocSection
      id="mcp-tools"
      title="The tools"
      intro="What an agent sees once connected: sounds first, then speech, then the script and timeline."
    >
      {MCP_TOOL_GROUPS.map((group) => (
        <DocSubsection key={group.id} id={`mcp-tools-${group.id}`} title={group.title}>
          <p className="text-muted-foreground text-sm">{group.intro}</p>
          <div className="min-w-0 space-y-2">
            {MCP_TOOLS.filter((tool) => tool.group === group.id).map((tool) => (
              <Disclosure
                key={tool.name}
                className="bg-card rounded-lg border"
                summary={
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <code className="min-w-0 truncate font-mono text-xs font-medium">
                        {tool.name}
                      </code>
                      {tool.slow ? <ToolBadge kind="slow" /> : null}
                      {tool.destructive ? <ToolBadge kind="destructive" /> : null}
                      <ChevronDownIcon
                        aria-hidden="true"
                        className="text-muted-foreground ml-auto size-4 shrink-0 transition-transform group-open:rotate-180"
                      />
                    </div>
                    <p className="text-muted-foreground mt-1 text-xs leading-snug">{tool.blurb}</p>
                  </div>
                }
              >
                {tool.args.length > 0 ? (
                  <div className="space-y-1.5">
                    <p className="label-caps text-muted-foreground">
                      Arguments
                    </p>
                    <FieldList fields={tool.args} />
                  </div>
                ) : (
                  <p className="text-muted-foreground text-xs">No arguments.</p>
                )}
              </Disclosure>
            ))}
          </div>
        </DocSubsection>
      ))}

      <div className="space-y-1.5">
        <p className="label-caps text-muted-foreground">
          What a sound looks like coming back
        </p>
        <CopyBlock code={SOUND_RESULT} language="json" label="Copy the sound result shape" />
      </div>

      <Note>
        Every sound-shaped result carries <C>path</C>: an{" "}
        <strong className="text-foreground">absolute filesystem path</strong> to the WAV on this
        machine. The agent can hand it straight to ffmpeg, copy it into a game project's assets
        folder, or attach it, without knowing anything about the Audream server or its HTTP port.
      </Note>

      <Note>
        Generation is serialised (one GPU, one job at a time), so five parallel{" "}
        <C>audream.generate</C> calls queue and run one after another. Use <C>variations</C> for
        several takes of one idea. If no model is installed, <C>generate</C> returns an
        actionable error naming the Models screen: surface it, do not retry.
      </Note>
    </DocSection>
  );
}

/* -------------------------------------------------------- worked example */

function Turn({
  role,
  children,
}: {
  role: "You" | "Agent" | "Tool call" | "Tool result";
  children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <p className="label-caps text-muted-foreground mb-1">
        {role}
      </p>
      <div className="min-w-0 text-sm leading-relaxed">{children}</div>
    </div>
  );
}

export function McpWorkedExample() {
  return (
    <DocSection
      id="mcp-example"
      title="A worked example"
      intro="One full turn, from a sentence to a file sitting in a game project."
    >
      <div className="bg-card min-w-0 space-y-4 rounded-lg border p-4">
        <Turn role="You">
          <p className="text-foreground">
            “Make me a door slam for my game: heavy wooden door, stone corridor. Put it in{" "}
            <C>assets/audio/</C> as a 48k mono wav.”
          </p>
        </Turn>

        <Turn role="Agent">
          <p className="text-muted-foreground">
            Checks the library first, finds nothing close, and calls the generate tool. It writes a
            physical description of material, action and space instead of repeating your words back.
          </p>
        </Turn>

        <Turn role="Tool call">
          <CopyBlock
            language="json"
            label="Copy the example tool call"
            code={`audream.generate({
  "prompt": "heavy wooden door slamming shut in a stone corridor, hard impact, long tail",
  "duration_s": 3,
  "variations": 2,
  "tags": ["door", "impact", "game"]
})`}
          />
        </Turn>

        <Turn role="Tool result">
          <CopyBlock
            language="json"
            label="Copy the example tool result"
            code={`{
  "sounds": [
    {
      "id": "987a0eae-6c0e-45e8-b777-81cfe4d15af3",
      "name": "Door slam 01",
      "path": "C:\\\\Users\\\\you\\\\.audream\\\\sounds\\\\987a0eae-….wav",
      "url": "/files/987a0eae-6c0e-45e8-b777-81cfe4d15af3.wav",
      "duration_s": 3.0,
      "sample_rate": 44100,
      "channels": 2,
      "seed": 752071476
    },
    { "id": "b1f4…", "name": "Door slam 02", "path": "C:\\\\Users\\\\you\\\\.audream\\\\sounds\\\\b1f4….wav" }
  ],
  "model": "stable-audio-open-small",
  "elapsed_s": 4.71
}`}
          />
        </Turn>

        <Turn role="Agent">
          <p className="text-muted-foreground">
            The <C>path</C> is absolute, so the next step is ordinary file work, with no HTTP and no
            knowledge of the Audream port. It converts to the format the project wants and drops it
            in:
          </p>
          <CopyBlock
            className="mt-2"
            label="Copy the ffmpeg conversion"
            code={`ffmpeg -i "C:/Users/you/.audream/sounds/987a0eae-….wav" \\
  -ac 1 -ar 48000 assets/audio/door_slam.wav`}
          />
          <p className="text-muted-foreground mt-2">
            Then it plays both takes back to you by path, or keeps the one whose{" "}
            <C>seed</C> it can reuse later for a matching variant. The sounds are also in the
            Library here, so you can audition them without leaving the conversation.
          </p>
        </Turn>
      </div>

      <Note>
        The agent needed no Audream-specific code: it called a tool, got JSON with a path, and
        used its normal file tools. A URL relative to the Audream server would have made this turn
        three steps longer.
      </Note>
    </DocSection>
  );
}

/* ------------------------------------------------------------- debugging */

export function McpDebugging({ origin }: { origin: string }) {
  return (
    <DocSection
      id="mcp-debug"
      title="Debugging your MCP connection"
      intro="Roughly in order of how often each one is the problem."
    >
      <ol className="ml-4 min-w-0 list-decimal space-y-4 text-sm marker:text-muted-foreground">
        <li>
          <strong className="text-foreground">Check the server is up.</strong> The MCP endpoint lives
          inside this app's process, so if Audream is closed there is nothing to connect to.
          <CopyBlock
            className="mt-2"
            code={`curl ${origin}/api/health`}
            label="Copy the health check"
          />
        </li>
        <li>
          <strong className="text-foreground">Check /mcp is reachable.</strong> A bare GET is not a
          valid MCP request, but the status code tells you what you need: <C>405</C> or <C>400</C>{" "}
          means the endpoint is there and speaking MCP, <C>404</C> means it is not mounted, and
          connection-refused means the port is wrong.
          <CopyBlock
            className="mt-2"
            code={`curl -i ${origin}/mcp`}
            label="Copy the /mcp reachability check"
          />
        </li>
        <li>
          <strong className="text-foreground">Inspect it directly.</strong> MCP Inspector connects
          to a server without any client in the way, lists its tools and lets you invoke one with
          arguments you choose. That tells “the server is broken” apart from “my client's config is
          wrong” in about a minute.
          <CopyBlock
            className="mt-2"
            code={`npx @modelcontextprotocol/inspector`}
            label="Copy the MCP Inspector command"
          />
          <p className="text-muted-foreground mt-2 text-xs leading-relaxed">
            In the Inspector, pick transport <C>Streamable HTTP</C> and URL <C>{origin}/mcp</C>,
            then Connect → List Tools. You should see all {MCP_TOOLS.length} tools; run{" "}
            <C>audream.list_models</C> as the cheapest end-to-end check, since it needs no GPU.
          </p>
        </li>
        <li>
          <strong className="text-foreground">421 Misdirected Request.</strong> The MCP SDK
          arms DNS-rebinding protection with a localhost-only host allowlist. That is right for a
          local app, but it rejects requests arriving under any other hostname. That
          happens if you bound the server to <C>0.0.0.0</C> and connect by LAN address or container
          name. Set <C>AUDREAM_ALLOWED_HOSTS</C> to a comma-separated list of the hosts you use.
        </li>
        <li>
          <strong className="text-foreground">Check the URL has no trailing slash</strong> and that
          it ends in <C>/mcp</C>, not <C>/api/mcp</C>. Clients that do not follow 307 redirects on
          POST fail in a confusing way otherwise.
        </li>
        <li>
          <strong className="text-foreground">stdio bridge.</strong> The bridge proxies to a
          running server, so both must be up. If the server is not on the
          default port, set <C>AUDREAM_URL</C> in the client's <C>env</C> block{" "}
          (<C>{origin}</C> for this instance).
        </li>
        <li>
          <strong className="text-foreground">Read the server log.</strong> It records every
          connection and job. The Activity page in this app shows the tail of it, and{" "}
          <C>GET /api/logs?lines=200</C> returns the same thing as JSON.
        </li>
      </ol>
    </DocSection>
  );
}
