// SPDX-FileCopyrightText: 2024 Paperback Community
// SPDX-FileCopyrightText: 2026 Inkdex
//
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BasicRateLimiter,
  CloudflareError,
  CookieStorageInterceptor,
  PaperbackInterceptor,
  type Request,
  type Response,
} from "@paperback/types";

import { DOMAIN } from "./models";

export const rateLimiter = new BasicRateLimiter("rateLimiter", {
  numberOfRequests: 3,
  bufferInterval: 1,
  ignoreImages: true,
});

export const cookieStorageInterceptor = new CookieStorageInterceptor({
  storage: "stateManager",
});

export class BatcaveInterceptor extends PaperbackInterceptor {
  override async interceptRequest(request: Request): Promise<Request> {
    let referer = DOMAIN;
    if (request.url.includes("readcomicsonline.ru")) {
      referer = "https://readcomicsonline.ru";
    }

    request.headers = {
      ...request.headers,
      origin: referer,
      referer: referer,
      "user-agent": await Application.getDefaultUserAgent(),
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
      "accept-language": "en-US,en;q=0.5",
      "accept-encoding": "gzip, deflate, br",
      "x-requested-with": "com.batcave.android",
      // The hydrated chapter data only returns real image URLs when the
      // request looks same-origin and includes a Referer; otherwise it falls
      // back to grey placeholder images.
      "sec-fetch-site": "same-origin",
      "sec-fetch-mode": "cors",
      "sec-fetch-dest": "empty",
    };
    return request;
  }

  override async interceptResponse(
    _request: Request,
    _response: Response,
    data: ArrayBuffer,
  ): Promise<ArrayBuffer> {
    return data;
  }
}

export const requestInterceptor = new BatcaveInterceptor("main");

function isBotCheckPage(html: string): boolean {
  return (
    /\.open\(\s*["']POST["']\s*,\s*["']\/_v["']/.test(html) ||
    (html.includes("pow_nonce") && html.includes("pow_hash"))
  );
}

export async function makeRequest(request: Request): Promise<string> {
  const [response, buffer] = await Application.scheduleRequest(request);
  const body = Application.arrayBufferToUTF8String(buffer);

  if (
    response.headers["cf-mitigated"] === "challenge" ||
    response.status === 403 ||
    response.status === 503 ||
    isBotCheckPage(body)
  ) {
    throw new CloudflareError({
      url: DOMAIN,
      method: "GET",
      headers: {
        "user-agent": await Application.getDefaultUserAgent(),
        referer: DOMAIN,
        origin: DOMAIN,
      },
    });
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Request to ${request.url} failed with status ${response.status}`);
  }

  return body;
}
