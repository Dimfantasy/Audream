/**
 * The "which project is this in" button, with its picker.
 *
 * One control, two homes: a library row's action rail and the sound editor's
 * toolbar. It used to live inline in `sound-card.tsx`, and the editor grew its
 * own copy of the same list rather than importing it — same bug where a
 * project created from one place did not appear in the other.
 */

import { useState } from "react";

import { NewProjectRow } from "@/components/new-project-row";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { FolderInputIcon } from "@/lib/icons";
import { useProjects, useUpdateSound } from "@/lib/queries";
import { cn } from "@/lib/utils";
import type { Sound } from "@/lib/api";

export function SoundProjectPicker({
  sound,
  className,
}: {
  sound: Sound;
  className?: string;
}) {
  const { data: projects } = useProjects();
  const update = useUpdateSound();
  const [open, setOpen] = useState(false);
  const current = projects?.find((p) => p.id === sound.effective_project_id);
  /** A sound filed directly, rather than inheriting its session's project. */
  const isOverride = sound.project_id != null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className={className}
          aria-label={
            current ? `In project ${current.name}. Move sound.` : "Add to a project"
          }
          aria-pressed={Boolean(current)}
          title={current ? `In ${current.name}` : "Add to a project"}
        >
          <FolderInputIcon className={cn(current && "text-foreground")} />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-56 p-1.5">
        <p className="text-foreground mb-2 px-1.5 text-xs font-semibold tracking-tight">Project</p>
        <ul className="max-h-64 space-y-0.5 overflow-y-auto">
          <li>
            <button
              type="button"
              aria-current={!current}
              onClick={() => {
                update.mutate({ id: sound.id, patch: { project_id: null } });
                setOpen(false);
              }}
              className={cn(
                "hover:bg-muted focus-visible:ring-ring/50 w-full rounded-lg px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-3",
                !current && "bg-muted font-medium",
              )}
            >
              No project
            </button>
          </li>
          {(projects ?? []).map((p) => (
            <li key={p.id}>
              <button
                type="button"
                aria-current={p.id === sound.effective_project_id}
                onClick={() => {
                  update.mutate({ id: sound.id, patch: { project_id: p.id } });
                  setOpen(false);
                }}
                className={cn(
                  "hover:bg-muted focus-visible:ring-ring/50 w-full rounded-lg px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-3",
                  p.id === sound.effective_project_id && "bg-muted font-medium",
                )}
              >
                <span className="truncate">{p.name}</span>
              </button>
            </li>
          ))}
        </ul>
        {!isOverride && current && (
          <p className="text-muted-foreground mt-1.5 px-1.5 text-xs leading-relaxed">
            Inherited from its session. Moving it here sets a direct override.
          </p>
        )}
        <NewProjectRow
          onCreated={(p) => {
            update.mutate({ id: sound.id, patch: { project_id: p.id } });
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
