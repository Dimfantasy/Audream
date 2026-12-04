/**
 * 合轨对话框：勾几条声音，从 0 秒叠成一条新的。
 *
 * 用对话框而不是给列表加多选态：列表是要天天扫的，加一列勾选框只为了偶尔合并，
 * 代价是每一行都变窄。这里只在按下「合轨」时才把库摆出来一次。
 */

import { useMemo, useState } from "react";
import { LayersIcon } from "@/lib/icons";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatDuration } from "@/lib/format";
import { useMergeSounds, useSounds } from "@/lib/queries";

export function MergeSoundsDialog({
  projectId,
  projectName,
}: {
  /** When the Library is showing a project, merge from *inside* it: a project
   *  is the folder you are working in, and "merge these two takes" is a
   *  question about that folder, not about the whole library. */
  projectId?: string | null;
  projectName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [name, setName] = useState("");
  const sounds = useSounds({
    limit: 200,
    offset: 0,
    ...(projectId ? { project_id: projectId } : {}),
  });
  const merge = useMergeSounds();

  const items = useMemo(() => sounds.data?.items ?? [], [sounds.data]);

  const toggle = (id: string) =>
    setPicked((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  const submit = () => {
    merge.mutate(
      { ids: picked, name: name.trim() || null, projectId: projectId ?? null },
      {
        onSuccess: () => {
          setOpen(false);
          setPicked([]);
          setName("");
        },
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="h-8 gap-1.5">
          <LayersIcon className="size-3.5" />
          Merge
        </Button>
      </DialogTrigger>
      {/* `grid-cols-[minmax(0,1fr)]` and the `min-w-0` below are what keep a
          long sound name from widening the whole dialog: a `grid` dialog sizes
          its single auto track to the widest row's min-content, and a row of
          `nowrap` text is that wide. `sm:max-w-lg`, not `max-w-lg`: the base
          dialog already ships `sm:max-w-sm`, which wins over an unprefixed
          `max-w-lg` at this width. */}
      <DialogContent className="grid-cols-[minmax(0,1fr)] sm:max-w-lg">
        <DialogHeader className="min-w-0">
          <DialogTitle>Merge sounds into one</DialogTitle>
          <DialogDescription>
            Lays every ticked sound in from 0:00 and sums them into a new sound. Sample rates are
            matched first; nothing is trimmed.
          </DialogDescription>
          {projectId && (
            <p className="text-muted-foreground text-xs">
              {projectName
                ? `Only the sounds in “${projectName}”. The merged one is filed here too.`
                : "Only the sounds in this project. The merged one is filed here too."}
            </p>
          )}
        </DialogHeader>

        <div className="min-w-0 space-y-2">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name for the merged sound (optional)"
            aria-label="Name for the merged sound"
          />
          <div className="border-border max-h-64 min-w-0 overflow-y-auto rounded-lg border">
            {items.length === 0 ? (
              <p className="text-muted-foreground p-3 text-xs">
                {projectId ? "Nothing in this project yet." : "Nothing in the library yet."}
              </p>
            ) : (
              items.map((sound) => (
                <label
                  key={sound.id}
                  className="hover:bg-accent/40 flex w-full min-w-0 cursor-pointer items-center gap-2 px-3 py-1.5 text-xs"
                >
                  <input
                    type="checkbox"
                    checked={picked.includes(sound.id)}
                    onChange={() => toggle(sound.id)}
                    className="accent-foreground shrink-0"
                  />
                  <span data-i18n-skip className="min-w-0 flex-1 truncate">
                    {sound.name}
                  </span>
                  <span className="text-muted-foreground shrink-0 tabular-nums">
                    {formatDuration(sound.duration_s)}
                  </span>
                </label>
              ))
            )}
          </div>
        </div>

        <DialogFooter className="min-w-0">
          {/* One text node, not `{n} picked`: the Chinese layer matches a
              template against a whole node, and a count rendered as its own
              child left this line as the only English in the dialog. */}
          <span className="text-muted-foreground mr-auto text-xs">
            {picked.length === 0 ? "None picked yet" : `${picked.length} picked`}
          </span>
          <Button disabled={picked.length < 2 || merge.isPending} onClick={submit}>
            {merge.isPending ? "Merging…" : "Merge"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
