// SPDX-FileCopyrightText: 2026 Karrot
//
// SPDX-License-Identifier: MIT

import {
  BasicRateLimiter,
  type Cookie,
  CookieStorageInterceptor,
  type Extension,
  type MangaProviding,
  type Request,
} from "@paperback/types";

import { DiscoverSectionImplementation } from "./Implementations/DiscoverSection/main";
import { applyMixins } from "./Implementations/helper";
import { MangaImplementation } from "./Implementations/Manga/main";
import { MangaProgressImplementation } from "./Implementations/MangaProgress/main";
import { SearchResultsImplementation } from "./Implementations/SearchResults/main";
import { SettingsFormImplementation } from "./Implementations/SettingsForm/main";
import { LOFCGHeaderInterceptor } from "./interceptors";
import { setCookieStore, storeBypassCookies } from "./Services/Requests";

export interface LeagueOfComicGeeksImplementation
  extends
    SettingsFormImplementation,
    SearchResultsImplementation,
    DiscoverSectionImplementation,
    MangaImplementation,
    MangaProgressImplementation {}

export class LeagueOfComicGeeksExtension implements Omit<Extension, keyof MangaProviding> {
  mainRateLimiter = new BasicRateLimiter("main", {
    numberOfRequests: 10,
    bufferInterval: 1,
    ignoreImages: true,
  });

  headerInterceptor: LOFCGHeaderInterceptor = new LOFCGHeaderInterceptor("locg-headers");
  cookieStorageInterceptor = new CookieStorageInterceptor({ storage: "stateManager" });

  async initialise(): Promise<void> {
    this.mainRateLimiter.registerInterceptor();
    this.headerInterceptor.registerInterceptor();
    this.cookieStorageInterceptor.registerInterceptor();
    setCookieStore(this.cookieStorageInterceptor);
  }

  // Only Cloudflare's cookies come from the bypass view: it has its own
  // anonymous session, and its ci_session must not replace the logged-in one.
  async saveCloudflareBypassCookies(cookies: Cookie[]): Promise<void> {
    storeBypassCookies(this.cookieStorageInterceptor, cookies, true);
  }

  async cloudflareBypassCompleted(
    _request: Request,
    cookies: Cookie[],
    _localStorage: Record<string, string>,
  ): Promise<void> {
    storeBypassCookies(this.cookieStorageInterceptor, cookies, true);
  }
}

applyMixins(LeagueOfComicGeeksExtension, [
  SettingsFormImplementation,
  SearchResultsImplementation,
  DiscoverSectionImplementation,
  MangaImplementation,
  MangaProgressImplementation,
]);

export const LeagueOfComicGeeks = new LeagueOfComicGeeksExtension();
