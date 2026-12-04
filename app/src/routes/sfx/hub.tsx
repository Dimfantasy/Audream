/**
 * `/sfx` — the hub every category page links back to.
 *
 * This started as a skeleton whose only job was proving that every category is
 * reachable from one crawlable page. At a couple of dozen collections a flat
 * list of links did that fine. It does not any more: the taxonomy now covers
 * the material, vehicle and trailer-design families as well as the original
 * game and film ones, and a wall of several dozen links is a page you scroll
 * past rather than a page you use.
 *
 * So the hub now has to do two jobs that pull in opposite directions. For a
 * crawler it must render every collection as a real link in the markup, with
 * no interaction required. For a person it must let them find one collection
 * out of many in a couple of seconds. The filter below resolves that by being
 * client-side and additive: the full list is in the HTML, and typing only
 * hides rows that are already there.
 */

import { useMemo, useState } from "react";
import { SearchIcon, XIcon } from "@/lib/icons";

import { Button } from "@/components/ui/button";
import { SitePanel } from "@/components/site/site-frame";
import { Input } from "@/components/ui/input";
import { MarketingLink } from "@/components/marketing-link";
import { SeoHead } from "@/components/seo-head";
import { GENERATOR_HREF, WELCOME_HREF } from "@/lib/marketing-links";
import {
  GROUP_ORDER,
  SFX_CATEGORIES,
  groupOf,
  type SfxGroup,
} from "@/content/sfx/categories";
import { coverThumb, isPublished, type SfxCategory } from "@/content/sfx/types";
import { assetUrl } from "@/lib/asset-url";
import { SiteShelf, SiteShelfTile } from "@/components/site/site-tracks";
import { ProjectThumb } from "@/components/project-thumb";

/**
 * What a row is matched against when someone types.
 *
 * Deliberately wider than the visible title: people search for the sound, not
 * for our name for the family that contains it. Someone after a door slam
 * should find the door collection by typing "slam", which means the sample
 * titles and prompts have to be searchable even though they are not rendered
 * here. It is a few hundred kilobytes of strings already in the bundle, so the
 * index costs nothing beyond the concatenation.
 */
function haystack(category: SfxCategory): string {
  const samples = category.content?.samples ?? [];
  return [
    category.name,
    category.slug,
    category.targetQuery,
    groupOf(category.slug),
    ...samples.map((s) => s.title),
    ...samples.map((s) => s.prompt),
  ]
    .join(" ")
    .toLowerCase();
}

function sampleCount(category: SfxCategory): number {
  return category.content?.samples.length ?? 0;
}

// Counted, not written down, so the title cannot drift from the catalogue.
const PUBLISHED = SFX_CATEGORIES.filter(isPublished);
const TOTAL_SAMPLES = PUBLISHED.reduce((n, c) => n + sampleCount(c), 0);

function CategoryTile({ category }: { category: SfxCategory }) {
  const count = sampleCount(category);
  return (
    <SiteShelfTile
      name={category.name}
      sub={`${count} sample${count === 1 ? "" : "s"}`}
      to={`/sfx/${category.slug}`}
      art={
        category.coverImage ? (
          <img
            src={assetUrl(coverThumb(category.coverImage))}
            alt=""
            width={96}
            height={96}
            className="size-full object-cover"
            loading="lazy"
            decoding="async"
          />
        ) : (
          <ProjectThumb name={category.name} className="size-full [&>span]:hidden" />
        )
      }
    />
  );
}

export function SfxHubPage() {
  const [query, setQuery] = useState("");

  // Indexed once. The taxonomy is a module constant, so there is nothing here
  // that can change between renders — recomputing the haystack on every
  // keystroke would be pure waste.
  const indexed = useMemo(
    () =>
      SFX_CATEGORIES.filter(isPublished).map((category) => ({
        category,
        text: haystack(category),
      })),
    [],
  );

  // Unwritten categories are listed but never linked, exactly as before: a link
  // to an empty template is the thin page this whole approach exists to avoid.
  // The taxonomy happens to be fully written right now, so this renders
  // nothing — it stays because the next backlog entry should not silently
  // vanish from the hub.
  const planned = useMemo(() => SFX_CATEGORIES.filter((c) => !isPublished(c)), []);

  const totalSamples = useMemo(
    () => indexed.reduce((n, { category }) => n + sampleCount(category), 0),
    [indexed],
  );

  const needle = query.trim().toLowerCase();
  const matches = useMemo(
    () => (needle ? indexed.filter((row) => row.text.includes(needle)) : indexed),
    [indexed, needle],
  );

  const byGroup = useMemo(() => {
    const map = new Map<SfxGroup, SfxCategory[]>();
    for (const { category } of matches) {
      const group = groupOf(category.slug);
      map.set(group, [...(map.get(group) ?? []), category]);
    }
    return map;
  }, [matches]);

  return (
    <div className="text-foreground">
      <SeoHead
        title={`AI sound effects generated locally: ${TOTAL_SAMPLES} samples with prompts | Audream`}
        description={`${TOTAL_SAMPLES} sound effects across ${PUBLISHED.length} categories, each with the exact prompt that made it. Download the MP3 or generate your own on your machine, with no account.`}
        path="/sfx"
      />


      <SitePanel>
      <div className="mx-auto w-full max-w-5xl px-4 pb-28 md:pb-16">
        <header className="pt-8 pb-12">
          <span className="label-caps text-muted-foreground">Sound effects</span>
          <h1 className="font-display mt-1.5 text-4xl leading-none font-extrabold tracking-[0.01em] text-balance uppercase sm:text-5xl">
            Sound effect collections
          </h1>
          <p className="text-muted-foreground mt-4 max-w-2xl leading-relaxed">
            Each collection is a guide to one family of sounds: the prompts that produce
            it, the samples those prompts made, and what goes wrong. Generation runs
            locally on open-weight models, with no account and no per-sound cost.
          </p>
          <div className="mt-6 flex flex-wrap gap-2">
            <Button asChild>
              <MarketingLink href={GENERATOR_HREF}>Download Audream</MarketingLink>
            </Button>
            <Button variant="outline" asChild>
              <MarketingLink href={WELCOME_HREF}>What Audream is</MarketingLink>
            </Button>
          </div>

          <div className="relative mt-8">
            <SearchIcon
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
              aria-hidden="true"
            />
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search collections and samples, e.g. “slam”, “riser”, “rain”"
              aria-label="Search sound effect collections"
              className="pr-9 pl-9"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear search"
                className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2 -translate-y-1/2 rounded-md p-1"
              >
                <XIcon className="size-4" />
              </button>
            )}
          </div>

          <p className="readout text-muted-foreground mt-3" aria-live="polite">
            {needle
              ? `${matches.length} of ${indexed.length} collections match “${query.trim()}”.`
              : `${indexed.length} collections, ${totalSamples} samples, all generated locally.`}
          </p>
        </header>

        {matches.length === 0 && (
          <p className="border-border/60 text-muted-foreground border-t py-12 text-sm">
            Nothing matches. Collections cover families of sounds, so try a broader word,
            or{" "}
            <MarketingLink href={GENERATOR_HREF} className="text-foreground underline">
              generate it directly
            </MarketingLink>
            .
          </p>
        )}

        {GROUP_ORDER.map((group) => {
          const items = byGroup.get(group) ?? [];
          if (items.length === 0) return null;
          return (
            <div key={group} className="border-border/60 border-t py-6">
              <SiteShelf
                id={`group-${group}`}
                title={group}
                more={
                  <span className="readout text-muted-foreground">
                    {items.length} collection{items.length === 1 ? "" : "s"}
                  </span>
                }
              >
                {items.map((c) => (
                  <CategoryTile key={c.slug} category={c} />
                ))}
                {!needle &&
                  planned
                    .filter((c) => groupOf(c.slug) === group)
                    .map((c) => (
                      <li key={c.slug} className="text-muted-foreground/60 flex items-center px-2 text-sm">
                        {c.name}
                        <span className="ml-1.5 text-xs">(planned)</span>
                      </li>
                    ))}
              </SiteShelf>
            </div>
          );
        })}
      </div>
      </SitePanel>
    </div>
  );
}
