// SPDX-FileCopyrightText: 2026 Karrot
//
// SPDX-License-Identifier: MIT

import { ContentRating, type ExtensionInfo, SourceIntents } from "@paperback/types";

export default {
  name: "LeagueOfComicGeeks",
  description:
    "Extension that integrates with leagueofcomicgeeks.com for tracking and collection management.",
  version: "1.0.0-alpha.8",
  icon: "icon.png",
  language: "en",
  contentRating: ContentRating.EVERYONE,
  capabilities: [
    SourceIntents.SETTINGS_FORM_PROVIDING,
    SourceIntents.DISCOVER_SECTION_PROVIDING,
    SourceIntents.SEARCH_RESULT_PROVIDING,
    SourceIntents.PROGRESS_PROVIDING,
    SourceIntents.CLOUDFLARE_BYPASS_PROVIDING,
  ],
  badges: [],
  developers: [
    {
      name: "Karrot",
    },
  ],
} satisfies ExtensionInfo;
