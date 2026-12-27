// SPDX-FileCopyrightText: 2026 Inkdex
//
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  DiscoverSectionType,
  type Chapter,
  type ChapterDetails,
  type Cookie,
  type DiscoverSection,
  type DiscoverSectionItem,
  type ExtensionImpl,
  type Metadata,
  type PagedResults,
  type Request,
  type SearchQuery,
  type SearchResultItem,
  type SortingOption,
  type SourceManga,
} from "@paperback/types";

import { DOMAIN, type PageMetadata } from "./models";
import { cookieStorageInterceptor, makeRequest, rateLimiter, requestInterceptor } from "./network";
import {
  parseChapterDetails,
  parseChapters,
  parseDiscoverSectionItems,
  parseMangaDetails,
  parseManifestPages,
  parseSearchFallback,
  parseSearchResults,
} from "./parsers";
import pbConfig from "./pbconfig";
import { decryptReaderManifest } from "./utils";

class CoffeeMangaExtension implements ExtensionImpl<typeof pbConfig> {
  async initialise(): Promise<void> {
    rateLimiter.registerInterceptor();
    cookieStorageInterceptor.registerInterceptor();
    requestInterceptor.registerInterceptor();
  }

  async cloudflareBypassCompleted(
    _request: Request,
    cookies: Cookie[],
    _localStorage: Record<string, string>,
  ): Promise<void> {
    for (const cookie of cookies) {
      const name = cookie.name.toLowerCase();
      if (
        name === "av" ||
        name.startsWith("cf") ||
        name.startsWith("_cf") ||
        name.startsWith("__cf")
      ) {
        cookieStorageInterceptor.setCookie(cookie);
      }
    }
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    return [
      { id: "featured", title: "Featured", type: DiscoverSectionType.featured },
      {
        id: "latest",
        title: "Recently Updated",
        type: DiscoverSectionType.chapterUpdates,
      },
      {
        id: "trending",
        title: "Currently Trending",
        type: DiscoverSectionType.prominentCarousel,
      },
      { id: "newest", title: "New Series", type: DiscoverSectionType.simpleCarousel },
      {
        id: "reading_now",
        title: "Currently Reading",
        type: DiscoverSectionType.simpleCarousel,
      },
    ];
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    _metadata: Metadata | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    const body = await makeRequest({ url: `${DOMAIN}/`, method: "GET" });
    return { items: parseDiscoverSectionItems(body, section.id) };
  }

  async getSearchResults(
    query: SearchQuery<PageMetadata>,
    metadata: Metadata | undefined,
    _sortingOption: SortingOption | undefined,
  ): Promise<PagedResults<SearchResultItem>> {
    const title = query.title.trim();
    if (!title) {
      const body = await makeRequest({ url: `${DOMAIN}/`, method: "GET" });
      return { items: parseSearchFallback(body) };
    }

    const page = (metadata as PageMetadata | undefined)?.page ?? 1;
    const body = await makeRequest({
      url: `${DOMAIN}/search?q=${encodeURIComponent(title)}&page=${page}`,
      method: "GET",
    });
    const { items, hasNextPage } = parseSearchResults(body);
    return { items, metadata: hasNextPage ? { page: page + 1 } : undefined };
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const body = await makeRequest({ url: `${DOMAIN}/manga/${mangaId}/`, method: "GET" });
    return { mangaId, mangaInfo: parseMangaDetails(body) };
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const body = await makeRequest({
      url: `${DOMAIN}/manga/${sourceManga.mangaId}/chapters.json`,
      method: "GET",
    });
    return parseChapters(body).map((chapter) => ({
      ...chapter,
      sourceManga,
      langCode: pbConfig.language,
    }));
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const mangaId = chapter.sourceManga.mangaId;
    const chapterId = chapter.chapterId;
    const chapterUrl = `${DOMAIN}/manga/${mangaId}/${chapterId}/`;
    const body = await makeRequest({ url: chapterUrl, method: "GET" }, chapterUrl);
    const details = parseChapterDetails(body);
    let pages = details.pages;

    if (pages.length < details.total) {
      if (!details.readerX) throw new Error("No reader manifest found for chapter");
      const manifest = decryptReaderManifest(details.readerX, details.chapterId);
      const manifestBody = await makeRequest(
        {
          url: `${DOMAIN}/${manifest.e}/${details.chapterId}?${manifest.p[0]}=${encodeURIComponent(details.seriesSlug)}&${manifest.p[2]}=${encodeURIComponent(manifest.q)}`,
          method: "GET",
          headers: { Accept: "application/json", referer: chapterUrl },
        },
        chapterUrl,
      );
      pages = parseManifestPages(manifestBody, manifest, details.chapterId);
    }

    if (pages.length === 0) throw new Error("No pages found for chapter");
    return { id: chapterId, mangaId, pages };
  }
}

export const CoffeeManga = new CoffeeMangaExtension();
