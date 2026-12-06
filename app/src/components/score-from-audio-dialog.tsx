/**
 * 「从音频取谱」：挑一条已经在作品库里的声音，让 yue2 自己的转谱器读一遍，
 * 读出来的 ABC 直接填进谱框。
 *
 * 为什么用对话框而不是就地一个下拉：库可能有几百条，选哪一条要看时长和名字，
 * 列表本身就该能搜。和合轨对话框同一个形状——库只在按下时才摆出来一次。
 */

import { useMemo, useState } from "react";
import { SearchIcon } from "@/lib/icons";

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
import { useSounds } from "@/lib/queries";

export function ScoreFromAudioDialog({
  onPick,
  disabled,
}: {
  /** Handed the sound's id; the caller runs the request and owns the spinner. */
  onPick: (soundId: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const sounds = useSounds({ limit: 200, offset: 0 });

  const items = useMemo(() => {
    const all = sounds.data?.items ?? [];
    const needle = query.trim().toLowerCase();
    if (!needle) return all;
    return all.filter((sound) => sound.name.toLowerCase().includes(needle));
  }, [sounds.data, query]);

  const submit = () => {
    if (!picked) return;
    onPick(picked);
    setOpen(false);
    setPicked(null);
    setQuery("");
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5"
          disabled={disabled}
          title="Have the engine listen to a take and write its score"
        >
          <SearchIcon />
          Read a score from audio
        </Button>
      </DialogTrigger>
      <DialogContent className="grid-cols-[minmax(0,1fr)] sm:max-w-lg">
        <DialogHeader className="min-w-0">
          <DialogTitle>Which take should it listen to?</DialogTitle>
          <DialogDescription>
            The same engine that would sing the score listens to this one and writes it down.
            Nothing is saved — the score lands in the box and you decide what to do with it.
          </DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search the library"
            aria-label="Search the library"
          />
          <div className="border-border max-h-64 min-w-0 overflow-y-auto rounded-lg border">
            {items.length === 0 ? (
              <p className="text-muted-foreground p-3 text-xs">
                {query.trim() ? "No take matches that." : "Nothing in the library yet."}
              </p>
            ) : (
              items.map((sound) => (
                <label
                  key={sound.id}
                  className="hover:bg-accent/40 flex w-full min-w-0 cursor-pointer items-center gap-2 px-3 py-1.5 text-xs"
                >
                  <input
                    type="radio"
                    name="score-from-audio"
                    checked={picked === sound.id}
                    onChange={() => setPicked(sound.id)}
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
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button disabled={!picked} onClick={submit}>
            Read the score
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
