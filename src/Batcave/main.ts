// SPDX-FileCopyrightText: 2024 Paperback Community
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
  type PagedResults,
  type Request,
  type SearchQuery,
  type SearchResultItem,
  type SortingOption,
  type SourceManga,
} from "@paperback/types";

import { DOMAIN, GENRES, type DiscoverItem, type Metadata } from "./models";
import { cookieStorageInterceptor, makeRequest, rateLimiter, requestInterceptor } from "./network";
import {
  parseCatalogueSection,
  parseChapterDetails,
  parseChapters,
  parseGenres,
  parseMangaDetails,
  parseNewComicsSection,
  parsePopularSection,
  parseSearchResults,
} from "./parsers";
import pbConfig from "./pbconfig";
import { mangaUrl, parseNewsId } from "./utils";

class BatcaveExtension implements ExtensionImpl<typeof pbConfig> {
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
    for (const cookie of cookieStorageInterceptor.cookies) {
      cookieStorageInterceptor.deleteCookie(cookie);
    }

    for (const cookie of cookies) {
      if (cookie.expires && cookie.expires.getTime() <= Date.now()) {
        continue;
      }
      cookieStorageInterceptor.setCookie(cookie);
    }
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    return [
      {
        id: "popular_section",
        title: "Popular",
        type: DiscoverSectionType.featured,
      },
      {
        id: "catalogue_section",
        title: "Catalogue",
        type: DiscoverSectionType.simpleCarousel,
      },
      {
        id: "new_comic_section",
        title: "New Comics",
        type: DiscoverSectionType.simpleCarousel,
      },
      { id: "genres", title: "Genres", type: DiscoverSectionType.genres },
    ];
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    metadata: Metadata | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    if (section.id === "genres") {
      const body = await makeRequest({ url: DOMAIN, method: "GET" });
      const liveGenres = parseGenres(body);
      const genres = liveGenres.length > 0 ? liveGenres : GENRES;
      const items = genres.map((item) => ({
        type: "genresCarouselItem" as const,
        searchQuery: { title: "", metadata: { genreUrl: item.id } },
        name: item.value,
      }));
      return { items };
    }

    const sections: Record<
      string,
      {
        url: string;
        parse: (body: string) => { items: DiscoverItem[]; nextPageUrl: string | undefined };
      }
    > = {
      popular_section: { url: DOMAIN, parse: parsePopularSection },
      catalogue_section: { url: `${DOMAIN}/comix`, parse: parseCatalogueSection },
      new_comic_section: { url: `${DOMAIN}/`, parse: parseNewComicsSection },
    };
    const sectionConfig = sections[section.id];
    if (!sectionConfig) {
      throw new Error(`Unknown discover section "${section.id}"`);
    }

    const body = await makeRequest({
      url: metadata?.nextPageUrl ?? sectionConfig.url,
      method: "GET",
    });
    const { items, nextPageUrl } = sectionConfig.parse(body);
    const collectedIds = metadata?.collectedIds ?? [];
    const uniqueItems = items.filter((item) => {
      if (collectedIds.includes(item.mangaId)) return false;
      collectedIds.push(item.mangaId);
      return true;
    });

    return {
      items: uniqueItems,
      metadata: nextPageUrl ? { nextPageUrl, collectedIds } : undefined,
    };
  }

  async getSearchResults(
    query: SearchQuery<Metadata>,
    metadata: Metadata | undefined,
    _sortingOption: SortingOption | undefined,
  ): Promise<PagedResults<SearchResultItem>> {
    if (!query.title) {
      const body = await makeRequest({
        url: metadata?.nextPageUrl ?? query.metadata?.genreUrl ?? `${DOMAIN}/comix`,
        method: "GET",
      });
      const { items, nextPageUrl } = parseCatalogueSection(body);
      const collectedIds = metadata?.collectedIds ?? [];
      const results: SearchResultItem[] = [];

      for (const item of items) {
        if (collectedIds.includes(item.mangaId)) continue;
        collectedIds.push(item.mangaId);
        results.push({
          mangaId: item.mangaId,
          title: item.title,
          imageUrl: item.imageUrl,
          subtitle: item.subtitle,
          metadata: item.metadata,
        });
      }

      return {
        items: results,
        metadata: nextPageUrl ? { nextPageUrl, collectedIds } : undefined,
      };
    }

    const searchUrl = (term: string) => {
      const encoded = encodeURIComponent(term.replace(/^\/+|\/+$/g, ""));
      return `${DOMAIN}/search/${encoded}`;
    };

    let result = parseSearchResults(
      await makeRequest({ url: metadata?.nextPageUrl ?? searchUrl(query.title), method: "GET" }),
    );

    if (result.items.length === 0 && !metadata) {
      const relaxed = query.title
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (relaxed && relaxed !== query.title) {
        result = parseSearchResults(await makeRequest({ url: searchUrl(relaxed), method: "GET" }));
      }
    }

    return {
      items: result.items,
      metadata: result.nextPageUrl ? { nextPageUrl: result.nextPageUrl } : undefined,
    };
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const body = await makeRequest({ url: mangaUrl(mangaId), method: "GET" });
    return { mangaId: mangaId, mangaInfo: parseMangaDetails(body) };
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const body = await makeRequest({ url: mangaUrl(sourceManga.mangaId), method: "GET" });
    return parseChapters(body).map((chapter) => ({
      ...chapter,
      sourceManga: sourceManga,
      langCode: pbConfig.language,
    }));
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const newsId = parseNewsId(chapter.sourceManga.mangaId);
    if (!newsId) {
      throw new Error(`Could not read a news id from mangaId "${chapter.sourceManga.mangaId}"`);
    }

    const body = await makeRequest({
      url: `${DOMAIN}/engine/ajax/controller.php?mod=api&action=reader/getChapterData`,
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `news_id=${newsId}&chapter_id=${chapter.chapterId}`,
    });

    return {
      id: chapter.chapterId,
      mangaId: chapter.sourceManga.mangaId,
      pages: parseChapterDetails(body),
    };
  }
}

export const Batcave = new BatcaveExtension();
