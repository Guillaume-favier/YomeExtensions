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
  numberOfRequests: 5,
  bufferInterval: 1,
  ignoreImages: true,
});

export const cookieStorageInterceptor = new CookieStorageInterceptor({
  storage: "stateManager",
});

export class CoffeeMangaInterceptor extends PaperbackInterceptor {
  override async interceptRequest(request: Request): Promise<Request> {
    request.headers = {
      referer: `${DOMAIN}/`,
      ...request.headers,
      "user-agent": await Application.getDefaultUserAgent(),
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

export const requestInterceptor = new CoffeeMangaInterceptor("main");

export async function makeRequest(
  request: Request,
  cloudflareResolutionUrl = DOMAIN,
): Promise<string> {
  const [response, buffer] = await Application.scheduleRequest(request);

  if (response.headers["cf-mitigated"] === "challenge" || response.status === 428) {
    throw new CloudflareError({
      url: cloudflareResolutionUrl,
      method: "GET",
      headers: { "user-agent": await Application.getDefaultUserAgent() },
    });
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Request to ${request.url} failed with status ${response.status}`);
  }

  return Application.arrayBufferToUTF8String(buffer);
}
