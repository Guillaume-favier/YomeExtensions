// SPDX-FileCopyrightText: 2026 Karrot
//
// SPDX-License-Identifier: MIT

import { PaperbackInterceptor, type Request, type Response } from "@paperback/types";

const LOCG_ORIGIN = "https://leagueofcomicgeeks.com";

export class LOFCGHeaderInterceptor extends PaperbackInterceptor {
  override async interceptRequest(request: Request): Promise<Request> {
    request.headers = {
      origin: LOCG_ORIGIN,
      referer: `${LOCG_ORIGIN}/`,
      "user-agent": await Application.getDefaultUserAgent(),
      ...request.headers,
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
