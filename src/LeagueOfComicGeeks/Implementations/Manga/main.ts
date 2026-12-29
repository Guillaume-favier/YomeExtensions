// SPDX-FileCopyrightText: 2026 Karrot
//
// SPDX-License-Identifier: MIT

import { type MangaProviding, type SourceManga } from "@paperback/types";

import { getSeriesPage } from "../../Services/Requests";
import { comic } from "../Shared/parser/main";

export class MangaImplementation implements MangaProviding {
  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const html = await getSeriesPage(mangaId);
    return comic.parseSeriesPageDetails(html, mangaId);
  }
}
