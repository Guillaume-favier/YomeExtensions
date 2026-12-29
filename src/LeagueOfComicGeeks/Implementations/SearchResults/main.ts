// SPDX-FileCopyrightText: 2026 Karrot
//
// SPDX-License-Identifier: MIT

import {
  type AdvancedSearchForm,
  type Metadata,
  type PagedResults,
  type SearchQuery,
  type SearchResultItem,
  type SearchResultsProviding,
  type SortingOption,
} from "@paperback/types";

import { getComics, searchAjax } from "../../Services/Requests";
import { MangaImplementation } from "../Manga/main";
import { LIST_IDS, type LOFCGComicSeries } from "../Shared/models/main";
import { comic } from "../Shared/parser/main";
import { LOCGSearchForm, type LOCGSearchMetadata } from "./forms/SearchForm";

/**
 * Batcave titles carry a year and subtitle ("Uncanny X-Men (2024)",
 * "Song of a Blackbird: A Graphic Novel (2025)") that the site's search doesn't
 * match, so those are dropped when the full title finds nothing.
 */
function titleVariants(title: string): string[] {
  const variants = [title];
  const withoutYear = title.replace(/\s*\(\d{4}(?:[^)]*)\)\s*$/, "").trim();
  if (withoutYear && withoutYear !== title) variants.push(withoutYear);
  const withoutSubtitle = withoutYear.split(":")[0]?.trim() ?? "";
  if (withoutSubtitle && withoutSubtitle !== withoutYear) variants.push(withoutSubtitle);
  return variants;
}

function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * The site's search is ordered by popularity, which puts series like
 * "Absolute Batman" ahead of "Batman (2025)" when looking for the latter.
 * Moves names that match the query best (and the year, when the query has
 * one) to the top while keeping the site's order for ties.
 */
export function rankByTitle(results: LOFCGComicSeries[], query: string): LOFCGComicSeries[] {
  const wanted = normalizeTitle(query);
  if (!wanted) return results;
  const year = /\b(19|20)\d{2}\b/.exec(query)?.[0];

  const score = (result: LOFCGComicSeries): number => {
    const name = normalizeTitle(result.name);
    let value = 0;
    if (name === wanted) value += 100;
    else if (name.startsWith(`${wanted} `)) value += 60;
    else if (name.includes(wanted)) value += 30;
    if (year && result.name.includes(`(${year}`)) value += 20;
    return value;
  };

  return [...results].sort((a, b) => score(b) - score(a));
}

export class SearchResultsImplementation
  extends MangaImplementation
  implements SearchResultsProviding
{
  async getAdvancedSearchForm(query: SearchQuery<Metadata>): Promise<AdvancedSearchForm> {
    const meta = (query.metadata as { searchMeta?: LOCGSearchMetadata } | undefined)?.searchMeta;
    return new LOCGSearchForm(meta);
  }

  async getSortingOptions(_query: SearchQuery<Metadata>): Promise<SortingOption[]> {
    return [
      { id: "alpha-asc", label: "A-Z" },
      { id: "alpha-desc", label: "Z-A" },
      { id: "community", label: "Community Rating" },
      { id: "pulls", label: "Most Pulled" },
    ];
  }

  async getSearchResults(
    query: SearchQuery<Metadata>,
    metadata: number | undefined,
    sortingOption?: SortingOption,
  ): Promise<PagedResults<SearchResultItem>> {
    const logPrefix = "[SearchResults:getSearchResults]";
    console.log(`${logPrefix} starts: ${query.title}`);

    const page = metadata ?? 1;
    if (page < 1) return { items: [], metadata: -1 };

    const searchMeta = (query.metadata as { searchMeta?: LOCGSearchMetadata } | undefined)
      ?.searchMeta;
    const listOption = searchMeta?.format === "issue" ? "issue" : "series";
    const title = (query.title ?? "").trim();
    const order = sortingOption?.id ?? (title ? "pulls" : "alpha-asc");

    const PAGE_SIZE = 25;

    try {
      // The site's full search goes through get_comics (list=search&title=...),
      // which returns every match in one response. The ajax_issues endpoint the
      // search box uses only returns a handful of suggestions, so it's a fallback.
      let allSeries: ReturnType<typeof comic.parseSeriesHtml> = [];
      for (const candidate of title ? titleVariants(title) : [title]) {
        const response = await getComics({
          list: LIST_IDS.SEARCH,
          list_option: listOption,
          title: candidate || undefined,
          order: String(order),
        });

        allSeries =
          listOption === "issue"
            ? comic.parseIssueListHtml(response.list)
            : comic.parseSeriesHtml(response.list);
        if (allSeries.length === 0 && listOption === "issue") {
          allSeries = comic.parseSeriesHtml(response.list);
        }
        if (allSeries.length === 0 && candidate) {
          allSeries = comic.parseAjaxSeriesHtml(await searchAjax(candidate));
        }
        if (allSeries.length > 0) break;
      }

      if (title) allSeries = rankByTitle(allSeries, title);

      const start = (page - 1) * PAGE_SIZE;
      const items = allSeries
        .slice(start, start + PAGE_SIZE)
        .map((s) => comic.seriestoSearchResultItem(s));
      const nextPage = start + PAGE_SIZE < allSeries.length ? page + 1 : -1;

      console.log(`${logPrefix} complete: ${items.length} of ${allSeries.length} results`);
      return { items, metadata: nextPage };
    } catch (e) {
      console.log(`${logPrefix} error: ${String(e)}`);
      throw e;
    }
  }
}
