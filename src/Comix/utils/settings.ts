// SPDX-FileCopyrightText: 2026 Inkdex
//
// SPDX-License-Identifier: GPL-3.0-or-later

export const USER_AGENT_DEFAULT_ID = "default";

export const USER_AGENT_PRESETS = [
  {
    id: "iphone-safari-18-3-1",
    title: "iPhone · Safari 18.3.1 (iOS 18.3.2)",
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3.1 Mobile/15E148 Safari/604.1",
  },
  {
    id: "iphone-safari-18-3",
    title: "iPhone · Safari 18.3 (iOS 18.3.1)",
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1",
  },
  {
    id: "iphone-safari-18-1",
    title: "iPhone · Safari 18.1.1 (iOS 18.1.1)",
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1.1 Mobile/15E148 Safari/604.1",
  },
  {
    id: "iphone-safari-18-3-ios17",
    title: "iPhone · Safari 18.3 (iOS 17.7.2)",
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_7_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1",
  },
  {
    id: "iphone-safari-17-5",
    title: "iPhone · Safari 17.5 (iOS 17.5.1)",
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  },
  {
    id: "iphone-safari-16-6",
    title: "iPhone · Safari 16.6 (iOS 16.7.10)",
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 16_7_10 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1",
  },
  {
    id: "iphone-chrome-134",
    title: "iPhone · Chrome 134 (iOS 18.3.2)",
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/134.0.6998.99 Mobile/15E148 Safari/604.1",
  },
  {
    id: "iphone-edge-134",
    title: "iPhone · Edge 134 (iOS 17.7.2)",
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_7_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/134.3124.77 Mobile/15E148 Safari/605.1.15",
  },
  {
    id: "iphone-firefox-136",
    title: "iPhone · Firefox 136 (iOS 14.7.4)",
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 14_7_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/136.0 Mobile/15E148 Safari/605.1.15",
  },
  {
    id: "ipad-safari-18-3",
    title: "iPad · Safari 18.3 (iPadOS 17.7.2)",
    ua: "Mozilla/5.0 (iPad; CPU OS 17_7_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1",
  },
  {
    id: "ipad-firefox-136",
    title: "iPad · Firefox 136 (iPadOS 14.7.4)",
    ua: "Mozilla/5.0 (iPad; CPU OS 14_7_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/136.0 Mobile/15E148 Safari/605.1.15",
  },
  {
    id: "mac-safari-18-3",
    title: "Mac · Safari 18.3 (macOS 14.7.4)",
    ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7_4) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15",
  },
];

export function getCustomUserAgent(): string {
  return ((Application.getState("custom_user_agent") as string | undefined) ?? "").trim();
}

export function getUserAgentPresetId(): string {
  const val = Application.getState("user_agent_preset") as string[] | string | undefined;
  const id = Array.isArray(val) ? val[0] : val;
  return USER_AGENT_PRESETS.some((p) => p.id === id) ? id! : USER_AGENT_DEFAULT_ID;
}

export function getUserAgentOverride(): string {
  const custom = getCustomUserAgent();
  if (custom) return custom;
  const presetId = getUserAgentPresetId();
  return USER_AGENT_PRESETS.find((p) => p.id === presetId)?.ua ?? "";
}

export function setCustomUserAgent(value: string | null): void {
  const trimmed = (value ?? "").trim();
  Application.setState(trimmed || undefined, "custom_user_agent");
}

export function setUserAgentPreset(value: string[] | string | null): void {
  const id = Array.isArray(value) ? value[0] : value;
  Application.setState(id && id !== USER_AGENT_DEFAULT_ID ? [id] : undefined, "user_agent_preset");
}

export function getWafAutoSolve(): boolean {
  return (Application.getState("waf_auto_solve") as boolean | undefined) ?? true;
}

export function setWafAutoSolve(value: boolean): void {
  Application.setState(value, "waf_auto_solve");
}

export function getUploadersFiltering(): boolean {
  return (Application.getState("uploaders_toggled") as boolean | undefined) ?? false;
}

export function getUploadersWhitelisted(): boolean {
  return (Application.getState("uploaders_whitelisted") as boolean | undefined) ?? false;
}

export function getStrictNameMatching(): boolean {
  return (Application.getState("strict_name_matching") as boolean | undefined) ?? false;
}

export function getUploaders(): string[] {
  return (Application.getState("uploaders") as string[] | undefined) ?? [];
}

export function setUploaders(value: string[]): void {
  Application.setState(value, "uploaders");
}
