/**
 * The three boxes a MiniMax Music 3 caption is written in.
 *
 * MiniMax's own model card recommends a structured caption — global facts, the
 * singing, then how the arrangement moves — and the model follows it better
 * than a pile of adjectives, because what it wants to know is *what changes,
 * and when*. The three boxes are that shape; what the engine receives is still
 * one caption string (see `lib/caption`), so nothing about the request changes.
 *
 * Only the caption's wording lives here. The lyrics box, the duration and
 * everything else stay where they are.
 */

import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { captionPrompt, type CaptionKey, type CaptionParts } from "@/lib/caption";

const FIELDS: {
  key: CaptionKey;
  /** The section's name in the model's own words — the composer shows this one
   *  on screen, while the caption itself carries the English heading. */
  label: string;
  placeholder: string;
  rows: number;
}[] = [
  {
    key: "global",
    label: "Global Metadata",
    placeholder: "Genre, subgenre, BPM, key, mood arc, listening scene",
    rows: 2,
  },
  {
    key: "vocal",
    label: "Vocal Details",
    placeholder: "Male or female, timbre, delivery, harmonies, language",
    rows: 2,
  },
  {
    key: "arrangement",
    label: "Arrangement",
    placeholder: "Instruments and when they enter, groove, bass, percussion, space",
    rows: 3,
  },
];

export function CaptionFields({
  parts,
  onChange,
}: {
  parts: CaptionParts;
  onChange: (key: CaptionKey, value: string) => void;
}) {
  const composed = captionPrompt(parts);
  return (
    <div className="mt-2 space-y-3">
      {FIELDS.map((field) => (
        <div key={field.key} className="space-y-1">
          <Label
            htmlFor={`caption-${field.key}`}
            className="text-muted-foreground text-xs font-medium"
          >
            {field.label}
          </Label>
          <Textarea
            id={`caption-${field.key}`}
            rows={field.rows}
            value={parts[field.key]}
            onChange={(event) => onChange(field.key, event.target.value)}
            placeholder={field.placeholder}
            className="min-h-0 resize-none border-0 bg-transparent p-0 text-sm shadow-none placeholder:text-muted-foreground/30 focus-visible:ring-0 dark:bg-transparent"
          />
        </div>
      ))}

      {/* What actually goes out. The three boxes are a shape, and anyone who
          has filled one in wants to see the sentence the model will read —
          it also makes the English headings visible on a Chinese screen,
          which is the only place they are not translated. */}
      <details className="group text-xs">
        <summary className="text-muted-foreground hover:text-foreground cursor-pointer list-none">
          Show what the model receives
        </summary>
        <pre
          data-i18n-skip
          className="bg-muted/50 text-muted-foreground mt-1.5 max-h-32 overflow-auto rounded-md p-2 font-(family-name:--font-log) whitespace-pre-wrap"
        >
          {composed || "—"}
        </pre>
      </details>
    </div>
  );
}
