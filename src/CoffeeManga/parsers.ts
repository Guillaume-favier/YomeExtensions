// SPDX-FileCopyrightText: 2026 Inkdex
//
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  ContentRating,
  type DiscoverSectionItem,
  type MangaInfo,
  type SearchResultItem,
  type TagSection,
} from "@paperback/types";

import {
  type CompactChaptersResponse,
  type HomeProps,
  type InertiaPage,
  type ParsedChapter,
  type ParsedChapterDetails,
  type ReaderManifest,
  type ReaderPage,
  type ReaderProps,
  type SearchProps,
  type SeriesListItem,
  type SeriesProps,
} from "./models";
import { decryptReaderData } from "./utils";

export function parseInertia<T>(body: string): InertiaPage<T> {
  const json = body.match(/<script[^>]*\bdata-page="app"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!json) throw new Error("No Inertia data found on the page");
  return JSON.parse(json) as InertiaPage<T>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function contentRatingFor(isAdult: boolean | undefined): ContentRating {
  return isAdult ? ContentRating.ADULT : ContentRating.MATURE;
}

function seriesItemFields(series: SeriesListItem): {
  mangaId: string;
  title: string;
  imageUrl: string;
} {
  if (!series.slug) throw new Error("No manga ID found for series");
  if (!series.title) throw new Error("No title found for series");
  return { mangaId: series.slug, title: series.title, imageUrl: series.cover ?? "" };
}

export function parseDiscoverSectionItems(body: string, sectionId: string): DiscoverSectionItem[] {
  const { props } = parseInertia<HomeProps>(body);

  if (sectionId === "featured") {
    return (props.heroes ?? []).map((series): DiscoverSectionItem => {
      const { mangaId, title, imageUrl } = seriesItemFields(series);
      return {
        type: "featuredCarouselItem",
        mangaId,
        imageUrl,
        title,
        supertitle: [series.type, series.status, series.release_year].filter(Boolean).join(" · "),
        summary: series.synopsis ?? "",
        contentRating: contentRatingFor(series.is_adult),
      };
    });
  }

  const section = props.sections?.find((entry) => entry.code === sectionId);
  const items = section?.items ?? [];

  if (sectionId === "latest") {
    return items.map((series): DiscoverSectionItem => {
      const { mangaId, title, imageUrl } = seriesItemFields(series);
      const chapter = series.chapters?.[0];
      if (!chapter?.slug) throw new Error(`No latest chapter found for ${title}`);
      return {
        type: "chapterUpdatesCarouselItem",
        mangaId,
        chapterId: chapter.slug,
        imageUrl,
        title,
        subtitle: chapter.label,
        publishDate: chapter.published_at ? new Date(chapter.published_at) : undefined,
        contentRating: contentRatingFor(series.is_adult),
      };
    });
  }

  if (sectionId === "trending" || sectionId === "newest" || sectionId === "reading_now") {
    return items.map((series): DiscoverSectionItem => {
      const { mangaId, title, imageUrl } = seriesItemFields(series);
      const item = {
        mangaId,
        imageUrl,
        title,
        subtitle: series.chapters?.[0]?.label,
        contentRating: contentRatingFor(series.is_adult),
      };
      return sectionId === "trending"
        ? { type: "prominentCarouselItem", ...item }
        : { type: "simpleCarouselItem", ...item };
    });
  }

  return [];
}

export function parseSearchResults(body: string): {
  items: SearchResultItem[];
  hasNextPage: boolean;
} {
  const { props } = parseInertia<SearchProps>(body);
  const items = (props.series ?? []).map((series): SearchResultItem => {
    const { mangaId, title, imageUrl } = seriesItemFields(series);
    return {
      mangaId,
      title,
      imageUrl,
      subtitle: series.chapters?.[0]?.label,
      contentRating: contentRatingFor(series.is_adult),
    };
  });
  return { items, hasNextPage: Boolean(props.pagination?.next) };
}

export function parseSearchFallback(body: string): SearchResultItem[] {
  const { props } = parseInertia<HomeProps>(body);
  const series = [
    ...(props.heroes ?? []),
    ...(props.sections ?? []).flatMap((section) => section.items ?? []),
  ];
  const items = new Map<string, SearchResultItem>();
  for (const entry of series) {
    const { mangaId, title, imageUrl } = seriesItemFields(entry);
    if (items.has(mangaId)) continue;
    items.set(mangaId, {
      mangaId,
      title,
      imageUrl,
      subtitle: entry.chapters?.[0]?.label,
      contentRating: contentRatingFor(entry.is_adult),
    });
  }
  return [...items.values()];
}

export function parseMangaDetails(body: string): MangaInfo {
  const { props } = parseInertia<SeriesProps>(body);
  const series = props.series;
  if (!series) throw new Error("No series found on the details page");

  const primaryTitle = series.title?.trim();
  if (!primaryTitle) throw new Error("No title found on the details page");

  const tagGroups: TagSection[] = [];
  if (series.genres?.length) {
    tagGroups.push({
      id: "genres",
      title: "Genres",
      tags: series.genres.map((genre) => ({ id: genre.slug, title: genre.name })),
    });
  }
  if (series.tags?.length) {
    tagGroups.push({
      id: "tags",
      title: "Tags",
      tags: series.tags.map((tag) => ({ id: tag.slug, title: tag.name })),
    });
  }

  const additionalInfo: Record<string, string> = {};
  if (series.type) additionalInfo["Type"] = series.type;
  if (series.release_year) additionalInfo["Release Year"] = String(series.release_year);

  return {
    primaryTitle,
    secondaryTitles: series.alt_titles ?? [],
    thumbnailUrl: series.cover ?? "",
    bannerUrl: series.cover_lg ?? "",
    synopsis: series.synopsis ?? "",
    author: (series.authors ?? []).filter(Boolean).join(", "),
    artist: (series.artists ?? []).filter(Boolean).join(", "),
    status: series.status,
    tagGroups,
    additionalInfo: Object.keys(additionalInfo).length ? additionalInfo : undefined,
    contentRating: contentRatingFor(series.is_adult),
  };
}

export function parseChapters(body: string): ParsedChapter[] {
  const response = JSON.parse(body) as CompactChaptersResponse;
  if (!Array.isArray(response.items)) throw new Error("No chapters found in the response");

  return response.items.map((chapter): ParsedChapter => {
    if (!chapter.slug) throw new Error("No chapter ID found in the response");
    const label = chapter.label ?? chapter.slug;
    const numberMatch = String(chapter.number ?? label).match(/(\d+(?:\.\d+)?)/);
    if (!numberMatch?.[1]) throw new Error(`No chapter number found for ${chapter.slug}`);
    const chapNum = Number(numberMatch[1]);
    return {
      chapterId: chapter.slug,
      chapNum,
      title: label,
      sortingIndex: chapNum,
    };
  });
}

export function parseChapterDetails(body: string): ParsedChapterDetails {
  const { props } = parseInertia<ReaderProps>(body);
  if (!props.chapter || typeof props.chapter.id !== "number") {
    throw new Error("No chapter found on the chapter page");
  }
  if (!props.series?.slug) throw new Error("No series found on the chapter page");

  const pages = parseReaderPages(props.pages ?? []);
  return {
    pages,
    total: props.total ?? pages.length,
    chapterId: props.chapter.id,
    seriesSlug: props.series.slug,
    readerX: props.reader?.x,
  };
}

export function parseManifestPages(
  body: string,
  manifest: ReaderManifest,
  chapterId: number,
): string[] {
  const response = JSON.parse(body) as unknown;
  const shape = Math.floor(manifest.v / 3);
  let payload: unknown = response;

  if (shape === 1 && Array.isArray(response)) {
    payload = { c: response[0], e: response[1], d: response[2], s: response[3] };
  } else if (shape === 2 && isRecord(response) && "r" in response) {
    payload = response.r;
  }

  if (
    !isRecord(payload) ||
    typeof payload.c !== "number" ||
    typeof payload.e !== "number" ||
    typeof payload.d !== "string" ||
    typeof payload.s !== "string"
  ) {
    throw new Error("Invalid reader manifest response");
  }
  if (payload.c !== chapterId) {
    throw new Error("Reader manifest response is for a different chapter");
  }

  const json = decryptReaderData(payload.d, manifest.v % 3, manifest.k);
  let pages: unknown;
  try {
    pages = JSON.parse(json);
  } catch {
    throw new Error("Failed to parse pages from reader manifest");
  }
  if (!Array.isArray(pages)) throw new Error("No pages found in the reader manifest");

  return parseReaderPages(
    pages.filter((page): page is ReaderPage => isRecord(page) && typeof page.n === "number"),
  );
}

function parseReaderPages(pages: ReaderPage[]): string[] {
  return [...pages]
    .sort((a, b) => a.n - b.n)
    .map((page) => {
      const url = pageImageUrl(page);
      if (!url) throw new Error(`No image URL found for page ${page.n}`);
      return url;
    });
}

function pageImageUrl(page: ReaderPage): string {
  if (page.src) return page.src;

  const candidates = (page.srcset ?? "")
    .split(",")
    .map((candidate) => candidate.trim())
    .filter(Boolean)
    .map((candidate) => {
      const [url = "", descriptor = ""] = candidate.split(/\s+/);
      return { url, width: Number(descriptor.replace(/w$/, "")) || 0 };
    })
    .filter((candidate) => candidate.url);
  candidates.sort((a, b) => a.width - b.width);
  return candidates.at(-1)?.url ?? "";
}
