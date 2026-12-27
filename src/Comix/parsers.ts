// SPDX-FileCopyrightText: 2026 Inkdex
//
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  ContentRating,
  type Chapter,
  type ChapterDetails,
  type SourceManga,
  type Tag,
} from "@paperback/types";

import {
  DOMAIN,
  NO_IMAGE,
  type ChapterItem,
  type ChapterPages,
  type MangaItem,
  type MangaListItem,
  type ResultManga,
} from "./models";
import { getContentRating } from "./utils/filters";
import {
  getStrictNameMatching,
  getUploaders,
  getUploadersFiltering,
  getUploadersWhitelisted,
} from "./utils/settings";

function resolveSiteUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  if (path.startsWith("//")) return `https:${path}`;
  return `${DOMAIN}${path.startsWith("/") ? "" : "/"}${path}`;
}

function normalizeString(str: string): string {
  return str
    .replace(/[\u2018\u2019\u201A\u201B\u2032\u2035]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033\u2036]/g, '"');
}

export const parseMangaList = (
  result: ResultManga,
  allowedRatings: string[] = getContentRating(),
): MangaListItem[] =>
  result.items
    .filter((item) => {
      const rating = (item.contentRating || "safe").toLowerCase();
      return allowedRatings.includes(rating);
    })
    .map((item) => ({
      mangaId: item.hid,
      title: item.title,
      imageUrl: getPoster(item),
      subtitle: `Chapter ${item.latestChapter || item.finalChapter}`,
      contentRating: toContentRating(item.contentRating),
      publishDate: parseRelativeDate(item.chapterUpdatedAtFormatted),
      supertitle: [(item.type ?? "").toUpperCase(), item.year].filter(Boolean).join(" · "),
      summary: item.synopsis,
      infoItems: [
        { symbol: "star.fill", text: (item.ratedAvg ?? 0).toFixed(1) },
        { symbol: "heart.fill", text: formatCount(item.followsTotal ?? 0) },
      ],
    }));

const formatCount = (n: number): string =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : n.toString();

export function parseMangaDetails(mangaId: string, manga: MangaItem): SourceManga {
  const toTags = (items: { id: number; title?: string; label?: string }[] = []): Tag[] =>
    items.map((item) => ({
      id: item.id.toString(),
      title: item.title ?? item.label ?? item.id.toString(),
    }));
  const tagGroups = [
    { id: "demographic", title: "demographic", tags: toTags(manga.demographics) },
    { id: "genres", title: "genres", tags: toTags(manga.genres) },
  ];
  if (manga.tags?.length) {
    tagGroups.push({ id: "tags", title: "tags", tags: toTags(manga.tags) });
  }
  if (manga.formats?.length) {
    tagGroups.push({ id: "formats", title: "formats", tags: toTags(manga.formats) });
  }
  return {
    mangaId,
    mangaInfo: {
      thumbnailUrl: getPoster(manga),
      bannerUrl: getPoster(manga),
      synopsis: manga.synopsis ?? "",
      primaryTitle: manga.title,
      secondaryTitles: manga.altTitles ?? [],
      contentRating: toContentRating(manga.contentRating),
      status: manga.status,
      artist: manga.artists?.map((artist) => artist.title).join(" ") ?? "",
      author: manga.authors?.map((author) => author.title).join(" ") ?? "",
      rating: (manga.ratedAvg ?? 0) / 10,
      tagGroups,
      shareUrl: manga.url ? resolveSiteUrl(manga.url) : `${DOMAIN}/title/${mangaId}`,
    },
  };
}

export const parseChapters = (sourceManga: SourceManga, items: ChapterItem[]): Chapter[] => {
  const isFiltering = getUploadersFiltering();
  const isWhitelist = getUploadersWhitelisted();
  const isStrict = getStrictNameMatching();
  const savedGroups = getUploaders();

  const filteredItems = items.filter((chapter) => {
    if (!isFiltering || savedGroups.length === 0) return true;
    const groupName = normalizeString(chapter.group?.name ?? "").toLowerCase();
    const matchFound = savedGroups.some((savedGroup) => {
      const normalizedSaved = normalizeString(savedGroup).toLowerCase();
      return isStrict ? groupName === normalizedSaved : groupName.includes(normalizedSaved);
    });
    return isWhitelist ? matchFound : !matchFound;
  });

  return filteredItems.map((chapter) => ({
    chapterId: chapter.id.toString(),
    sourceManga,
    langCode: chapter.language || "en",
    chapNum: chapter.number,
    title: chapter.name ?? `Chapter ${chapter.number}`,
    volume: chapter.volume,
    version: chapter.isOfficial
      ? `★ ${chapter.group?.name ?? "Official"}`
      : (chapter.group?.name ?? "Unknown"),
    sortingIndex: chapter.number,
    publishDate: parseRelativeDate(chapter.createdAtFormatted),
    additionalInfo: { vote: chapter.votes.toString(), url: chapter.url },
  }));
};

export function parseChapterDetails(chapterId: string, pages: ChapterPages): ChapterDetails {
  const { baseUrl, items } = pages.pages;
  const base = baseUrl ?? "";
  const joinUrl = (path: string): string => {
    if (/^https?:\/\//i.test(path)) return path;
    if (!base) return path;
    if (base.endsWith("/") && path.startsWith("/")) return base.slice(0, -1) + path;
    if (!base.endsWith("/") && !path.startsWith("/")) return `${base}/${path}`;
    return base + path;
  };
  return {
    id: chapterId,
    mangaId: pages.mangaId.toString(),
    pages: items.map((img) => joinUrl(img.url)),
  };
}

function toContentRating(content: string): ContentRating {
  switch (content) {
    case "suggestive":
      return ContentRating.MATURE;
    case "erotica":
    case "pornographic":
      return ContentRating.ADULT;
    default:
      return ContentRating.EVERYONE;
  }
}

function parseRelativeDate(value: string): Date {
  const now = new Date();
  const match = value.match(/^(\d+)\s*(mo|yr|[smhdwy])s?(\s+ago)?$/i);
  if (!match) {
    return now;
  }
  const amount = Number(match[1]);
  switch (match[2]!.toLowerCase()) {
    case "s":
      now.setSeconds(now.getSeconds() - amount);
      break;
    case "m":
      now.setMinutes(now.getMinutes() - amount);
      break;
    case "h":
      now.setHours(now.getHours() - amount);
      break;
    case "d":
      now.setDate(now.getDate() - amount);
      break;
    case "w":
      now.setDate(now.getDate() - amount * 7);
      break;
    case "mo":
      now.setMonth(now.getMonth() - amount);
      break;
    case "yr":
    case "y":
      now.setFullYear(now.getFullYear() - amount);
      break;
  }
  return now;
}

function getPoster(item: MangaItem): string {
  const path = item.poster?.large || item.poster?.medium;
  return path ? resolveSiteUrl(path) : NO_IMAGE;
}
