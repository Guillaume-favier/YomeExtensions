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
  type SimpleCarouselItem,
  type SortingOption,
  type SourceManga,
} from "@paperback/types";

import { DOMAIN, GENRES, type Metadata } from "./models";
import { cookieStorageInterceptor, makeRequest, rateLimiter, requestInterceptor } from "./network";
import {
  parseCatalogueSection,
  parseChapterDetails,
  parseChapters,
  parseMangaDetails,
  parseNewComicsSection,
  parsePopularSection,
  parseReaderPage,
  parseSearchResults,
} from "./parsers";
import pbConfig from "./pbconfig";
import {
  catalogueUrl,
  mangaUrl,
  parseNewsId,
  relaxSearchTitle,
  searchUrl,
  solveProofOfWork,
} from "./utils";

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
  ): Promise<PagedResults<DiscoverSectionItem>> {
    switch (section.id) {
      case "popular_section": {
        const body = await makeRequest({ url: DOMAIN, method: "GET" });
        const { items, hasNextPage } = parsePopularSection(body);
        const collectedIds: string[] = [];
        const uniqueItems: DiscoverSectionItem[] = [];
        for (const item of items) {
          if (!collectedIds.includes(item.mangaId)) {
            collectedIds.push(item.mangaId);
            uniqueItems.push(item);
          }
        }
        return {
          items: uniqueItems,
          metadata: hasNextPage ? { page: 2, collectedIds } : undefined,
        };
      }
      case "catalogue_section": {
        const body = await makeRequest({ url: catalogueUrl(1), method: "GET" });
        const { items, hasNextPage } = parseCatalogueSection(body);
        const collectedIds: string[] = [];
        const uniqueItems: SimpleCarouselItem[] = [];
        for (const item of items) {
          if (!collectedIds.includes(item.mangaId)) {
            collectedIds.push(item.mangaId);
            uniqueItems.push(item);
          }
        }
        return {
          items: uniqueItems,
          metadata: hasNextPage ? { page: 2, collectedIds } : undefined,
        };
      }
      case "new_comic_section": {
        const body = await makeRequest({ url: `${DOMAIN}/`, method: "GET" });
        const { items, hasNextPage } = parseNewComicsSection(body);
        const collectedIds: string[] = [];
        const uniqueItems: SimpleCarouselItem[] = [];
        for (const item of items) {
          if (!collectedIds.includes(item.mangaId)) {
            collectedIds.push(item.mangaId);
            uniqueItems.push(item);
          }
        }
        return {
          items: uniqueItems,
          metadata: hasNextPage ? { page: 2, collectedIds } : undefined,
        };
      }
      case "genres": {
        const items = GENRES.map((item) => ({
          type: "genresCarouselItem" as const,
          searchQuery: {
            title: "",
            filters: [{ id: "genres", value: { [item.id]: "included" } }],
          },
          name: item.value,
          metadata: { page: 1 },
        }));
        return { items };
      }
      default:
        throw new Error(`Unknown discover section "${section.id}"`);
    }
  }

  async getSearchResults(
    query: SearchQuery<Metadata>,
    metadata: Metadata | undefined,
    _sortingOption: SortingOption | undefined,
  ): Promise<PagedResults<SearchResultItem>> {
    const page = metadata?.page ?? 1;

    if (!query.title) {
      const collectedIds = metadata?.collectedIds ?? [];
      const body = await makeRequest({ url: catalogueUrl(page), method: "GET" });
      const catalogue = parseCatalogueSection(body);
      const items: SearchResultItem[] = [];

      for (const item of catalogue.items) {
        if (!collectedIds.includes(item.mangaId)) {
          collectedIds.push(item.mangaId);
          items.push({
            mangaId: item.mangaId,
            title: item.title,
            imageUrl: item.imageUrl,
            subtitle: item.subtitle,
            metadata: item.metadata,
          });
        }
      }

      return {
        items,
        metadata: catalogue.hasNextPage ? { page: page + 1, collectedIds } : undefined,
      };
    }

    let result = parseSearchResults(
      await makeRequest({ url: searchUrl(query.title, page), method: "GET" }),
    );

    if (result.items.length === 0) {
      const relaxed = relaxSearchTitle(query.title);
      if (relaxed && relaxed !== query.title) {
        result = parseSearchResults(
          await makeRequest({ url: searchUrl(relaxed, page), method: "GET" }),
        );
      }
    }

    return {
      items: result.items,
      metadata: result.hasNextPage ? { page: page + 1 } : undefined,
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

    const readerBody = await makeRequest({
      url: `${DOMAIN}/reader/${newsId}/${chapter.chapterId}`,
      method: "GET",
    });
    const reader = parseReaderPage(readerBody);

    if (!reader.rk || (reader.pages ?? 0) <= 1) {
      return {
        id: chapter.chapterId,
        mangaId: chapter.sourceManga.mangaId,
        pages: reader.images ?? [],
      };
    }

    const proof = solveProofOfWork(reader.rk, reader.rp ?? "r", reader.rv ?? 11);
    const body = await makeRequest({
      url: `${DOMAIN}/engine/ajax/controller.php?mod=api&action=reader/getChapterData`,
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `news_id=${newsId}&chapter_id=${chapter.chapterId}&rk=${encodeURIComponent(reader.rk)}&rn=${proof.rn}&rs=${proof.rs}&rp=${encodeURIComponent(reader.rp ?? "r")}&hydrate=1`,
    });

    return {
      id: chapter.chapterId,
      mangaId: chapter.sourceManga.mangaId,
      pages: parseChapterDetails(body),
    };
  }
}

export const Batcave = new BatcaveExtension();
