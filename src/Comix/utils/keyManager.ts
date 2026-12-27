// SPDX-FileCopyrightText: 2026 Inkdex
//
// SPDX-License-Identifier: GPL-3.0-or-later

// Ported from the Paperback 0.8 ComixTo extension (v1.9.36) and adapted for
// Comix's current apicore/secure modules (signing, x-enc=3 response decryption,
// and live key/build rotation).

/* eslint-disable @typescript-eslint/no-explicit-any, unicorn/no-new-array, unicorn/prefer-string-starts-ends-with, no-control-regex, no-cond-assign, @typescript-eslint/no-floating-promises, @typescript-eslint/no-implied-eval */
// @ts-nocheck

import { API_BASE, DOMAIN, HOST } from "../models";
import { debugLog, debugPreview, errorText, SOLVE_SECURITY_CHECK, UserFacingError } from "./errors";
import { fastGenerateHash, type ApicoreKeys } from "./signer";

function scalarString(value) {
  return String(value).replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, (part) =>
    part.length === 2 ? part : "\uFFFD",
  );
}
var TextEncoderShim = class {
  get encoding() {
    return "utf-8";
  }
  encode(input = "") {
    const bytes = [];
    for (const char of scalarString(input)) {
      const cp = char.codePointAt(0);
      if (cp < 128) bytes.push(cp);
      else if (cp < 2048) bytes.push(192 | (cp >> 6), 128 | (cp & 63));
      else if (cp < 65536) bytes.push(224 | (cp >> 12), 128 | ((cp >> 6) & 63), 128 | (cp & 63));
      else
        bytes.push(
          240 | (cp >> 18),
          128 | ((cp >> 12) & 63),
          128 | ((cp >> 6) & 63),
          128 | (cp & 63),
        );
    }
    return new Uint8Array(bytes);
  }
  encodeInto(input, destination) {
    let read = 0,
      written = 0;
    for (const char of String(input)) {
      const bytes = this.encode(char);
      if (written + bytes.length > destination.length) break;
      destination.set(bytes, written);
      written += bytes.length;
      read += char.length;
    }
    return { read, written };
  }
};
function byteView(input) {
  if (ArrayBuffer.isView(input))
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  throw new TypeError("Expected an ArrayBuffer or ArrayBufferView");
}
var TextDecoderShim = class {
  constructor(label = "utf-8", options = {}) {
    this.encoding = "utf-8";
    if (!["utf-8", "utf8", "unicode-1-1-utf-8"].includes(String(label).trim().toLowerCase())) {
      throw new RangeError("TextDecoderShim only supports UTF-8");
    }
    this.fatal = !!options.fatal;
    this.ignoreBOM = !!options.ignoreBOM;
  }
  decode(input, options = {}) {
    if (options.stream) throw new TypeError("TextDecoderShim does not support streaming");
    const bytes = input === void 0 ? new Uint8Array(0) : byteView(input);
    let out = "",
      i = 0;
    const invalid = () => {
      if (this.fatal) throw new TypeError("Invalid UTF-8");
      return "\uFFFD";
    };
    while (i < bytes.length) {
      const first = bytes[i++];
      if (first < 128) {
        out += String.fromCharCode(first);
        continue;
      }
      let needed, cp;
      if (first >= 194 && first <= 223) {
        needed = 1;
        cp = first & 31;
      } else if (first >= 224 && first <= 239) {
        needed = 2;
        cp = first & 15;
      } else if (first >= 240 && first <= 244) {
        needed = 3;
        cp = first & 7;
      } else {
        out += invalid();
        continue;
      }
      let consumed = 0;
      while (consumed < needed && i < bytes.length) {
        const next = bytes[i];
        const low =
          consumed === 0 && first === 224 ? 160 : consumed === 0 && first === 240 ? 144 : 128;
        const high =
          consumed === 0 && first === 237 ? 159 : consumed === 0 && first === 244 ? 143 : 191;
        if (next < low || next > high) break;
        cp = (cp << 6) | (next & 63);
        consumed++;
        i++;
      }
      out += consumed === needed ? String.fromCodePoint(cp) : invalid();
    }
    return !this.ignoreBOM && out.charCodeAt(0) === 65279 ? out.slice(1) : out;
  }
};
var BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function formDecode(value) {
  const input = scalarString(value).replace(/\+/g, " ");
  const bytes = [];
  for (let i = 0; i < input.length;) {
    if (input[i] === "%" && /^[\da-f]{2}$/i.test(input.slice(i + 1, i + 3))) {
      bytes.push(parseInt(input.slice(i + 1, i + 3), 16));
      i += 3;
    } else {
      const char = String.fromCodePoint(input.codePointAt(i));
      for (const byte of new TextEncoderShim().encode(char)) bytes.push(byte);
      i += char.length;
    }
  }
  return new TextDecoderShim("utf-8", { ignoreBOM: true }).decode(new Uint8Array(bytes));
}
function formEncode(value) {
  return encodeURIComponent(value)
    .replace(/[!'()~]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())
    .replace(/%20/g, "+");
}
var REPLACE_QUERY = Symbol("replace URL query");
var URLSearchParamsShim = class _URLSearchParamsShim {
  constructor(init = "", changed) {
    this.changed = changed;
    this.pairs = [];
    if (init == null) return;
    if (typeof init === "object" && Symbol.iterator in init) {
      for (const entry of init) {
        if (!entry || typeof entry !== "object" || !(Symbol.iterator in entry))
          throw new TypeError("Expected query pairs");
        const pair = Array.from(entry);
        if (pair.length !== 2) throw new TypeError("Expected exactly two items in query pair");
        this.pairs.push([scalarString(pair[0]), scalarString(pair[1])]);
      }
    } else if (typeof init === "object") {
      for (const key of Object.keys(init))
        this.pairs.push([scalarString(key), scalarString(init[key])]);
    } else {
      for (const part of String(init).replace(/^\?/, "").split("&")) {
        if (!part) continue;
        const eq = part.indexOf("=");
        this.pairs.push([
          formDecode(eq < 0 ? part : part.slice(0, eq)),
          formDecode(eq < 0 ? "" : part.slice(eq + 1)),
        ]);
      }
    }
  }
  get [Symbol.toStringTag]() {
    return "URLSearchParams";
  }
  get size() {
    return this.pairs.length;
  }
  get(name) {
    return this.pairs.find(([key]) => key === scalarString(name))?.[1] ?? null;
  }
  getAll(name) {
    return this.pairs.filter(([key]) => key === scalarString(name)).map(([, value]) => value);
  }
  has(name, value) {
    const key = scalarString(name),
      val = value === void 0 ? void 0 : scalarString(value);
    return this.pairs.some(([k, v]) => k === key && (val === void 0 || val === v));
  }
  append(name, value) {
    this.pairs.push([scalarString(name), scalarString(value)]);
    this.changed?.();
  }
  set(name, value) {
    const key = scalarString(name),
      val = scalarString(value);
    const first = this.pairs.findIndex(([k]) => k === key);
    if (first < 0) this.pairs.push([key, val]);
    else {
      this.pairs[first][1] = val;
      for (let i = this.pairs.length - 1; i > first; i--)
        if (this.pairs[i][0] === key) this.pairs.splice(i, 1);
    }
    this.changed?.();
  }
  delete(name, value) {
    const key = scalarString(name),
      val = value === void 0 ? void 0 : scalarString(value);
    for (let i = this.pairs.length - 1; i >= 0; i--) {
      const pair = this.pairs[i];
      if (pair[0] === key && (val === void 0 || pair[1] === val)) this.pairs.splice(i, 1);
    }
    this.changed?.();
  }
  sort() {
    this.pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    this.changed?.();
  }
  [REPLACE_QUERY](query) {
    this.pairs.length = 0;
    for (const pair of new _URLSearchParamsShim("?" + query)) this.pairs.push(pair);
  }
  forEach(callback, thisArg) {
    for (const [key, value] of this) callback.call(thisArg, value, key, this);
  }
  *entries() {
    for (const [key, value] of this.pairs) yield [key, value];
  }
  *keys() {
    for (const [key] of this) yield key;
  }
  *values() {
    for (const [, value] of this) yield value;
  }
  [Symbol.iterator]() {
    return this.entries();
  }
  toString() {
    return this.pairs.map(([key, value]) => `${formEncode(key)}=${formEncode(value)}`).join("&");
  }
};
function urlEncode(value, extra) {
  let out = "";
  for (const char of scalarString(value)) {
    const cp = char.codePointAt(0);
    if (cp <= 32 || cp > 126 || extra.includes(char)) {
      for (const byte of new TextEncoderShim().encode(char))
        out += "%" + byte.toString(16).toUpperCase().padStart(2, "0");
    } else out += char;
  }
  return out;
}
function normalizePath(path) {
  const segments = path.split("/"),
    out = [];
  for (let i = 1; i < segments.length; i++) {
    const part = segments[i],
      dot = part.replace(/%2e/gi, ".");
    if (dot === "..") out.pop();
    else if (dot !== ".") out.push(part);
    if ((dot === "." || dot === "..") && i === segments.length - 1) out.push("");
  }
  return urlEncode("/" + out.join("/"), '"#<>?`{}');
}
function parseURL(input, base) {
  const parent = base === void 0 ? void 0 : parseURL(base);
  let text = scalarString(input)
    .replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, "")
    .replace(/[\t\r\n]/g, "");
  text = text.replace(/^[^?#]*/, (path) => path.replace(/\\/g, "/"));
  let fragment = null,
    query = null;
  const hash = text.indexOf("#");
  if (hash >= 0) {
    fragment = urlEncode(text.slice(hash + 1), '"<>`');
    text = text.slice(0, hash);
  }
  const question = text.indexOf("?");
  if (question >= 0) {
    query = urlEncode(text.slice(question + 1), `"#<>'`);
    text = text.slice(0, question);
  }
  const scheme = /^([a-z][a-z\d+.-]*:)/i.exec(text);
  let protocol = scheme ? scheme[1].toLowerCase() : parent?.protocol;
  if (!protocol || !/^https?:$/.test(protocol))
    throw new TypeError("URLShim supports only absolute HTTP(S) URLs or a valid HTTP(S) base");
  if (scheme) text = text.slice(scheme[0].length);
  if (!text.startsWith("//")) {
    if (scheme || !parent) throw new TypeError("Invalid HTTP(S) URL");
    return {
      ...parent,
      pathname: text
        ? normalizePath(
            text.startsWith("/")
              ? text
              : parent.pathname.slice(0, parent.pathname.lastIndexOf("/") + 1) + text,
          )
        : parent.pathname,
      query: query === null && !text ? parent.query : query,
      fragment,
    };
  }
  const authorityEnd = text.indexOf("/", 2);
  let authority = authorityEnd < 0 ? text.slice(2) : text.slice(2, authorityEnd);
  const pathname = normalizePath(authorityEnd < 0 ? "/" : text.slice(authorityEnd));
  let username = "",
    password = "";
  const at = authority.lastIndexOf("@");
  if (at >= 0) {
    const auth = authority.slice(0, at),
      colon = auth.indexOf(":");
    const extra = '"#<>?`{}/:;=@[\\]^|';
    username = urlEncode(colon < 0 ? auth : auth.slice(0, colon), extra);
    password = colon < 0 ? "" : urlEncode(auth.slice(colon + 1), extra);
    authority = authority.slice(at + 1);
  }
  if (/[^\x00-\x7f]/.test(authority))
    throw new TypeError("URLShim requires an ASCII hostname (no IDNA conversion)");
  const host = /^([a-z\d._-]+)(?::(\d*))?$/i.exec(authority);
  if (!host) throw new TypeError("Invalid or unsupported HTTP(S) hostname");
  const hostname = host[1].toLowerCase();
  const labels = hostname.replace(/\.$/, "").split(".");
  if (/^(?:\d+|0x[\da-f]*)$/i.test(labels[labels.length - 1])) {
    if (
      labels.length !== 4 ||
      labels.some((part) => !/^(?:0|[1-9]\d*)$/.test(part) || Number(part) > 255) ||
      hostname.endsWith(".")
    ) {
      throw new TypeError("URLShim requires canonical dotted-decimal IPv4");
    }
  }
  let port = host[2] ? String(Number(host[2])) : "";
  if (Number(port) > 65535) throw new TypeError("Invalid URL port");
  if ((protocol === "http:" && port === "80") || (protocol === "https:" && port === "443"))
    port = "";
  return { protocol, hostname, port, username, password, pathname, query, fragment };
}
var URLShim = class {
  constructor(input, base) {
    this.parts = parseURL(String(input), base === void 0 ? void 0 : String(base));
    this.searchParams = new URLSearchParamsShim("?" + (this.parts.query ?? ""), () => {
      this.parts.query = this.searchParams.toString() || null;
    });
  }
  get protocol() {
    return this.parts.protocol;
  }
  get hostname() {
    return this.parts.hostname;
  }
  get port() {
    return this.parts.port;
  }
  get username() {
    return this.parts.username;
  }
  get password() {
    return this.parts.password;
  }
  get host() {
    return this.hostname + (this.port ? ":" + this.port : "");
  }
  get origin() {
    return this.protocol + "//" + this.host;
  }
  get pathname() {
    return this.parts.pathname;
  }
  set pathname(value) {
    const path = scalarString(value)
      .replace(/[\t\r\n]/g, "")
      .replace(/\\/g, "/");
    this.parts.pathname = normalizePath(path.startsWith("/") ? path : "/" + path);
  }
  get search() {
    return this.parts.query ? "?" + this.parts.query : "";
  }
  set search(value) {
    const text = scalarString(value).replace(/[\t\r\n]/g, "");
    this.parts.query = text === "" ? null : urlEncode(text.replace(/^\?/, ""), `"#<>'`);
    this.searchParams[REPLACE_QUERY](this.parts.query ?? "");
  }
  get hash() {
    return this.parts.fragment ? "#" + this.parts.fragment : "";
  }
  set hash(value) {
    const text = scalarString(value).replace(/[\t\r\n]/g, "");
    this.parts.fragment = text === "" ? null : urlEncode(text.replace(/^#/, ""), '"<>`');
  }
  get href() {
    const auth =
      this.username || this.password
        ? this.username + (this.password ? ":" + this.password : "") + "@"
        : "";
    return (
      this.protocol +
      "//" +
      auth +
      this.host +
      this.pathname +
      (this.parts.query === null ? "" : "?" + this.parts.query) +
      (this.parts.fragment === null ? "" : "#" + this.parts.fragment)
    );
  }
  set href(value) {
    this.parts = parseURL(String(value));
    this.searchParams[REPLACE_QUERY](this.parts.query ?? "");
  }
  toString() {
    return this.href;
  }
  toJSON() {
    return this.href;
  }
};
function blobType(value) {
  const type = String(value);
  return /[^\x20-\x7e]/.test(type) ? "" : type.toLowerCase();
}
var BlobShim = class _BlobShim {
  constructor(parts = [], options = {}) {
    if (options.endings !== void 0 && options.endings !== "transparent")
      throw new TypeError("BlobShim supports only transparent endings");
    if (!parts || typeof parts !== "object" || !(Symbol.iterator in parts))
      throw new TypeError("Blob parts must be a sequence");
    const chunks = [];
    let size = 0;
    for (const part of parts) {
      const bytes =
        part instanceof _BlobShim
          ? part.data
          : part instanceof ArrayBuffer || ArrayBuffer.isView(part)
            ? byteView(part)
            : new TextEncoderShim().encode(String(part));
      chunks.push(bytes.slice());
      size += bytes.length;
    }
    this.data = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      this.data.set(chunk, offset);
      offset += chunk.length;
    }
    this.type = blobType(options.type === void 0 ? "" : options.type);
  }
  get size() {
    return this.data.length;
  }
  get [Symbol.toStringTag]() {
    return "Blob";
  }
  async arrayBuffer() {
    return this.data.slice().buffer;
  }
  async text() {
    return new TextDecoderShim().decode(this.data);
  }
  slice(start = 0, end = this.size, contentType = "") {
    const offset = (n) => {
      n = Number(n);
      n = Number.isFinite(n) ? Math.trunc(n) : 0;
      return n < 0 ? Math.max(this.size + n, 0) : Math.min(n, this.size);
    };
    const from = offset(start),
      to = Math.max(from, offset(end));
    return new _BlobShim([this.data.subarray(from, to)], { type: contentType });
  }
  stream() {
    debugLog("DECRYPT", `BlobShim.stream bytes=${this.data.length} type=${this.type}`);
    const data = this.data;
    let sent = false;
    const reader = {
      read() {
        if (sent) return Promise.resolve({ done: true, value: undefined });
        sent = true;
        return Promise.resolve({ done: false, value: data.slice() });
      },
      releaseLock() {},
      cancel() {
        sent = true;
        return Promise.resolve();
      },
    };
    const streamObj = {
      pipeThrough(transform) {
        debugLog(
          "DECRYPT",
          `BlobShim.pipeThrough transform=${transform && transform.constructor ? transform.constructor.name : typeof transform} hasReadable=${!!(transform && transform.readable)} hasWritable=${!!(transform && transform.writable)}`,
        );
        if (!transform || !transform.readable || !transform.writable) {
          debugLog(
            "DECRYPT",
            "BlobShim.pipeThrough missing readable/writable, returning raw stream",
          );
          return streamObj;
        }
        const reader = streamObj.getReader();
        const writer = transform.writable.getWriter();
        (async () => {
          try {
            let chunks = 0;
            let bytes = 0;
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              chunks++;
              bytes += value && value.byteLength ? value.byteLength : 0;
              await writer.write(value);
            }
            await writer.close();
            debugLog("DECRYPT", `BlobShim.pipeThrough complete chunks=${chunks} bytes=${bytes}`);
          } catch (error) {
            debugLog("DECRYPT", `BlobShim.pipeThrough failed err=${errorText(error)}`);
            try {
              await writer.abort(error);
            } catch {}
          }
        })();
        return transform.readable;
      },
      getReader() {
        return reader;
      },
      cancel() {
        sent = true;
        return Promise.resolve();
      },
      [Symbol.asyncIterator]() {
        return {
          next: () => reader.read(),
          return: () => Promise.resolve({ done: true, value: undefined }),
        };
      },
    };
    return streamObj;
  }
};
function invalidCharacter() {
  const error = new Error("Invalid character in base64 input");
  error.name = "InvalidCharacterError";
  throw error;
}
function btoaShim(input) {
  if (!arguments.length) throw new TypeError("btoa requires an argument");
  const s = String(input);
  let out = "";
  for (let i = 0; i < s.length; i += 3) {
    const a = s.charCodeAt(i),
      b = s.charCodeAt(i + 1),
      c = s.charCodeAt(i + 2);
    if (a > 255 || b > 255 || c > 255) invalidCharacter();
    const n = (a << 16) | ((b || 0) << 8) | (c || 0);
    out += BASE64[(n >>> 18) & 63] + BASE64[(n >>> 12) & 63];
    out += i + 1 < s.length ? BASE64[(n >>> 6) & 63] : "=";
    out += i + 2 < s.length ? BASE64[n & 63] : "=";
  }
  return out;
}
function atobShim(input) {
  if (!arguments.length) throw new TypeError("atob requires an argument");
  let s = String(input).replace(/[\t\n\f\r ]/g, "");
  if (s.length % 4 === 0) s = s.replace(/==?$/, "");
  if (s.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(s)) invalidCharacter();
  let out = "",
    bits = 0,
    value = 0;
  for (const char of s) {
    value = (value << 6) | BASE64.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((value >>> bits) & 255);
    }
  }
  return out;
}

var UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
var OK = {
  status: 200,
  headers: { "content-type": "application/json" },
  body: '{"status":"ok","result":{}}',
};
var GLOBALS = [
  "App",
  "window",
  "self",
  "globalThis",
  "document",
  "navigator",
  "location",
  "history",
  "screen",
  "fetch",
  "XMLHttpRequest",
  "Request",
  "Response",
  "Headers",
  "ReadableStream",
  "FormData",
  "Blob",
  "AbortController",
  "localStorage",
  "sessionStorage",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "setImmediate",
  "queueMicrotask",
  "addEventListener",
  "removeEventListener",
  "dispatchEvent",
  "postMessage",
  "reportError",
  "WorkerGlobalScope",
  "process",
  "Function",
  "Uint8Array",
  "TextEncoder",
  "TextDecoder",
  "URL",
  "URLSearchParams",
  "atob",
  "btoa",
  "Proxy",
  "_wb_wombat",
  "_WBWombat",
  "crypto",
];
function moduleBody(src, importVar = "__chunk", resolveImports = false) {
  const m = /export\{([^}]*)\};?\s*$/.exec(src);
  if (!m) throw new Error("apicore: no trailing export");
  const ret = m[1]
    .split(",")
    .map((p) => {
      const [local, exported] = p.trim().split(/\s+as\s+/);
      return `${JSON.stringify(exported ?? local)}:${local}`;
    })
    .join(",");
  const body = (src.slice(0, m.index) + `;return {${ret}};`).replace(
    /import\{([^}]*)\}from"([^"]*)";/g,
    (_, names, specifier) =>
      "const {" +
      names
        .split(",")
        .map((p) => {
          const [imported, local] = p.trim().split(/\s+as\s+/);
          return `${imported}:${local ?? imported}`;
        })
        .join(",") +
      `}=${resolveImports ? importVar + "(" + JSON.stringify(specifier) + ")" : importVar};`,
  );
  if (/\bimport(?:\s|[{(*"']|\.meta)/.test(body))
    throw new Error("apicore: unexpected extra imports");
  return body;
}
function apicoreImports(src) {
  const imports = [];
  const pattern = /import\{[^}]*\}from"([^"]+)"/g;
  let match;
  while ((match = pattern.exec(src))) if (!imports.includes(match[1])) imports.push(match[1]);
  return imports;
}
var noop = () => void 0;
function boot(graph, net, onBuffer, preload = [], metaTags = []) {
  debugLog(
    "BOOT",
    `start modules=${Object.keys(graph.modules || {}).length} entry=${graph.entry} preload=${preload.length} metaTags=${(metaTags || []).map((t) => t.name).join(",") || "none"}`,
  );
  const apis = [];
  const RealProxy = Proxy;
  const ProxyWatch = new RealProxy(RealProxy, {
    construct(target, args, newTarget) {
      const t = args[0];
      if (t && typeof t === "object" && Object.keys(t).some((k) => typeof t[k] === "function")) {
        if (apis.length >= 128) throw new Error("apicore resource limit: API tables");
        apis.push(t);
      }
      return Reflect.construct(target, args, newTarget);
    },
  });
  const U8 = new RealProxy(Uint8Array, {
    construct(target, args, newTarget) {
      const r = Reflect.construct(target, args, newTarget);
      if (r.length >= 1024 && r.length <= 8192) onBuffer(r);
      return r;
    },
  });
  const storage = () => {
    const m = {};
    return {
      getItem: (k) => (k in m ? m[k] : null),
      setItem: (k, v) => {
        m[k] = String(v);
      },
      removeItem: (k) => {
        delete m[k];
      },
      clear: noop,
      key: () => null,
      length: 0,
    };
  };
  const element = () => ({
    style: {},
    setAttribute: noop,
    appendChild: noop,
    removeChild: noop,
    addEventListener: noop,
    removeEventListener: noop,
    remove: noop,
    contentWindow: null,
  });
  class XHR {
    constructor() {
      this.readyState = 0;
      this.status = 0;
      this.statusText = "";
      this.responseText = "";
      this.response = "";
      this.responseURL = "";
      this.onloadend = null;
      this.onerror = null;
      this.onabort = null;
      this.ontimeout = null;
      this.onreadystatechange = null;
      this.onload = null;
      this.upload = { addEventListener: noop };
      this.method = "GET";
      this.url = "";
      this.headers = {};
      this._rt = "";
      this.reqHeaders = {};
      Object.defineProperty(this, "responseType", {
        get: () => this._rt,
        set: (v) => {
          this._rt = v;
        },
      });
    }
    open(method, url) {
      this.method = method;
      this.url = String(url);
      this.readyState = 1;
      debugLog("XHR", `open ${method} ${this.url}`);
    }
    setRequestHeader(k, v) {
      this.reqHeaders[k] = v;
      debugLog(
        "XHR",
        `setRequestHeader ${k}=${/cookie|authorization/i.test(k) ? "<redacted>" : v}`,
      );
    }
    getAllResponseHeaders() {
      return Object.keys(this.headers)
        .map((k) => `${k}: ${this.headers[k]}`)
        .join("\r\n");
    }
    getResponseHeader(k) {
      return this.headers[k.toLowerCase()] ?? null;
    }
    addEventListener(type, fn) {
      this["on" + type] = fn;
    }
    removeEventListener() {}
    abort() {}
    send() {
      const sendStarted = Date.now();
      const targetUrl = /^https?:/.test(this.url)
        ? this.url
        : DOMAIN + (this.url.startsWith("/") ? "" : "/") + this.url;
      debugLog(
        "XHR",
        `send ${this.method} ${targetUrl} responseType=${this._rt || "text"} headers=${JSON.stringify(this.reqHeaders)}`,
      );
      Promise.resolve()
        .then(async () => {
          const r = (await net(targetUrl, this.method.toUpperCase(), this.reqHeaders)) ?? OK;
          this.status = r.status;
          this.statusText = "OK";
          this.headers = {};
          for (const k of Object.keys(r.headers)) this.headers[k.toLowerCase()] = r.headers[k];
          if (this._rt === "arraybuffer") {
            this.response =
              r.raw instanceof ArrayBuffer ? r.raw : new TextEncoderShim().encode(r.body).buffer;
          } else {
            this.responseText = this.response =
              r.body && r.body.length
                ? r.body
                : r.raw
                  ? new TextDecoderShim("utf-8", { ignoreBOM: true }).decode(new Uint8Array(r.raw))
                  : "";
          }
          debugLog(
            "XHR",
            `done ${this.method} ${targetUrl} status=${r.status} in ${Date.now() - sendStarted}ms rawBytes=${r.raw && r.raw.byteLength !== undefined ? r.raw.byteLength : "none"} bodyChars=${r.body ? r.body.length : 0} assigned=${Object.prototype.toString.call(this.response)} responseHeaders=${JSON.stringify(
              Object.keys(this.headers).reduce((acc, key) => {
                acc[key] = /set-cookie|cookie/i.test(key) ? "<redacted>" : this.headers[key];
                return acc;
              }, {}),
            )}`,
          );
          this.responseURL = this.url;
          this.readyState = 4;
          this.onreadystatechange?.();
          this.onload?.();
          this.onloadend?.();
        })
        .catch((error) => {
          debugLog(
            "XHR",
            `FAILED ${this.method} ${targetUrl} in ${Date.now() - sendStarted}ms err=${errorText(error)}`,
          );
          this.onerror?.(error);
          this.onloadend?.();
        });
    }
  }
  class Response {
    constructor(body, init = {}) {
      debugLog(
        "DECRYPT",
        `ResponseShim construct body=${Object.prototype.toString.call(body)} status=${init.status ?? 200} headers=${JSON.stringify(init.headers ?? {})}`,
      );
      this._body = body;
      this.status = init.status ?? 200;
      this.statusText = init.statusText ?? "";
      this.ok = this.status >= 200 && this.status < 300;
      this.headers = init.headers ?? {};
      this.bodyUsed = false;
    }
    async arrayBuffer() {
      const b = this._body;
      debugLog("DECRYPT", `ResponseShim.arrayBuffer body=${Object.prototype.toString.call(b)}`);
      if (b instanceof ArrayBuffer) {
        debugLog("DECRYPT", `ResponseShim.arrayBuffer raw ArrayBuffer bytes=${b.byteLength}`);
        return b;
      }
      if (ArrayBuffer.isView(b)) {
        debugLog("DECRYPT", `ResponseShim.arrayBuffer view bytes=${b.byteLength}`);
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      }
      if (typeof b === "string") {
        const encoded = new TextEncoderShim().encode(b).buffer;
        debugLog(
          "DECRYPT",
          `ResponseShim.arrayBuffer string chars=${b.length} encodedBytes=${encoded.byteLength}`,
        );
        return encoded;
      }
      if (b && typeof b.getReader === "function") {
        const reader = b.getReader();
        const chunks = [];
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const u8 = value instanceof Uint8Array ? value : new Uint8Array(value);
          chunks.push(u8);
          total += u8.length;
        }
        const out = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) {
          out.set(c, off);
          off += c.length;
        }
        debugLog(
          "DECRYPT",
          `ResponseShim.arrayBuffer stream chunks=${chunks.length} bytes=${total} preview=${JSON.stringify(debugPreview(new TextDecoderShim("utf-8", { ignoreBOM: true }).decode(out), 180))}`,
        );
        return out.buffer;
      }
      if (b && typeof b.arrayBuffer === "function") {
        debugLog("DECRYPT", "ResponseShim.arrayBuffer delegating to body.arrayBuffer()");
        return b.arrayBuffer();
      }
      debugLog(
        "DECRYPT",
        `ResponseShim.arrayBuffer unsupported body type=${typeof b}, returning empty`,
      );
      return new ArrayBuffer(0);
    }
    async text() {
      return new TextDecoderShim("utf-8", { ignoreBOM: true }).decode(
        new Uint8Array(await this.arrayBuffer()),
      );
    }
    async json() {
      return JSON.parse(await this.text());
    }
    clone() {
      return new Response(this._body, { status: this.status, headers: this.headers });
    }
  }
  const win = {
    document: {
      cookie: "",
      baseURI: DOMAIN + "/",
      URL: DOMAIN + "/",
      readyState: "complete",
      visibilityState: "visible",
      hidden: false,
      referrer: "",
      title: "Comix",
      body: element(),
      head: element(),
      documentElement: element(),
      createElement: element,
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: (selector) => {
        if (selector === "meta") {
          return (metaTags || []).map((tag) => {
            const meta = element();
            meta.getAttribute = (name) =>
              name === "name" ? tag.name : name === "content" ? tag.content : null;
            return meta;
          });
        }
        return [];
      },
      getElementsByTagName: () => [],
      addEventListener: noop,
      removeEventListener: noop,
    },
    navigator: {
      appCodeName: "Mozilla",
      userAgent: UA,
      language: "en-US",
      languages: ["en-US"],
      cookieEnabled: true,
      webdriver: false,
      product: "Gecko",
      platform: "iPhone",
      onLine: true,
    },
    location: {
      href: DOMAIN + "/",
      origin: DOMAIN,
      protocol: "https:",
      host: HOST,
      hostname: HOST,
      port: "",
      pathname: "/",
      search: "",
      hash: "",
      reload: noop,
      assign: noop,
      replace: noop,
    },
    history: { pushState: noop, replaceState: noop, back: noop },
    screen: { width: 390, height: 844 },
    Response,
    JSON,
    Object,
    RegExp,
    Array,
    String,
    Number,
    Boolean,
    Error,
    TypeError,
    Date,
    Math,
    Promise,
    Symbol,
    Map,
    Set,
    WeakMap,
    WeakSet,
    ArrayBuffer,
    DataView,
    EventTarget: typeof globalThis.EventTarget === "function" ? globalThis.EventTarget : class {},
    fetch: undefined,
    Request: undefined,
    Headers: undefined,
    FormData: undefined,
    AbortController: undefined,
    XMLHttpRequest: XHR,
    localStorage: storage(),
    sessionStorage: storage(),
    // No timers: apicore's delayed work (WAF reload checks, retries) never runs.
    setTimeout: () => 0,
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    queueMicrotask: (f) => {
      Promise.resolve().then(f);
    },
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: () => true,
    postMessage: noop,
    reportError: noop,
    Blob: BlobShim,
    Uint8Array: U8,
    Proxy: ProxyWatch,
    TextEncoder: TextEncoderShim,
    TextDecoder: TextDecoderShim,
    URL: URLShim,
    URLSearchParams: URLSearchParamsShim,
    atob: atobShim,
    btoa: btoaShim,
    crypto: {
      getRandomValues: (b) => {
        for (let i = 0; i < b.length; i++) b[i] = (Math.random() * 256) | 0;
        return b;
      },
    },
    // `Function("return this")()` must find the fake window, not the source's global.
    Function: new RealProxy(Function, {
      apply(target, thisArg, args) {
        return /return this/.test(String(args[args.length - 1]))
          ? () => win
          : Reflect.apply(target, thisArg, args);
      },
      construct(target, args) {
        return /return this/.test(String(args[args.length - 1]))
          ? () => win
          : Reflect.construct(target, args);
      },
    }),
  };
  try {
    if (typeof globalThis.TextDecoder === "function") win.TextDecoder = globalThis.TextDecoder;
    if (typeof globalThis.TextEncoder === "function") win.TextEncoder = globalThis.TextEncoder;
    if (typeof globalThis.atob === "function") win.atob = globalThis.atob;
    if (typeof globalThis.btoa === "function") win.btoa = globalThis.btoa;
    if (typeof globalThis.URL === "function") win.URL = globalThis.URL;
    if (typeof globalThis.URLSearchParams === "function")
      win.URLSearchParams = globalThis.URLSearchParams;
  } catch {}
  win.window = win.self = win.globalThis = win;
  const missingGlobals = GLOBALS.filter((g) => win[g] === undefined);
  debugLog(
    "BOOT",
    `fake globals ready; undefined globals=${missingGlobals.join(",") || "none"} responseCtor=${win.Response ? win.Response.name : "undefined"} blobCtor=${win.Blob ? win.Blob.name : "undefined"} xmlCtor=${win.XMLHttpRequest ? win.XMLHttpRequest.name : "undefined"}`,
  );
  const loaded = /* @__PURE__ */ Object.create(null);
  const loading = /* @__PURE__ */ new Set();
  if (Object.keys(graph.modules).length > 12) throw new Error("apicore resource limit: modules");
  const load = (id) => {
    if (loading.has(id)) throw new Error("apicore: cyclic module imports are unsupported");
    if (Object.prototype.hasOwnProperty.call(loaded, id)) return loaded[id];
    const module = graph.modules[id];
    if (!module) throw new Error("apicore: missing module dependency");
    loading.add(id);
    debugLog(
      "BOOT",
      `load module ${id} sourceChars=${module.source ? module.source.length : 0} declarations=${module.imports ? Object.keys(module.imports).length : 0}`,
    );
    const getImport = (specifier) => {
      if (!Object.prototype.hasOwnProperty.call(module.imports, specifier))
        throw new Error("apicore: unresolved module import");
      return load(module.imports[specifier]);
    };
    try {
      for (const specifier of apicoreImports(module.source)) getImport(specifier);
      const body = moduleBody(module.source, "__imports", true);
      const factory = new Function("__imports", ...GLOBALS, `"use strict";${body}`);
      loaded[id] = factory(getImport, ...GLOBALS.map((g) => win[g]));
      debugLog(
        "BOOT",
        `loaded module ${id} exports=${loaded[id] && typeof loaded[id] === "object" ? Object.keys(loaded[id]).slice(0, 30).join(",") : typeof loaded[id]}`,
      );
    } catch (error) {
      debugLog("BOOT", `module load FAILED ${id} err=${errorText(error)}`);
      throw error;
    }
    loading.delete(id);
    return loaded[id];
  };
  for (const id of preload) load(id);
  load(graph.entry);
  debugLog("BOOT", `done apis=${apis.length} loadedModules=${Object.keys(loaded).length}`);
  return { apis };
}
async function settle(p, turns = 5e3) {
  const state = { done: false };
  p.then(
    (v) => {
      state.done = true;
      state.value = v;
    },
    () => {
      state.done = true;
    },
  );
  for (let i = 0; i < turns && !state.done; i++) await Promise.resolve();
  return state;
}
var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function bytesToB64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out +=
      B64[(n >> 18) & 63] +
      B64[(n >> 12) & 63] +
      (i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=") +
      (i + 2 < bytes.length ? B64[n & 63] : "=");
  }
  return out;
}
var words = (b, off) => {
  const out = [];
  for (let i = 0; i < 8; i++)
    out.push(
      ((b[off + 4 * i] << 24) |
        (b[off + 4 * i + 1] << 16) |
        (b[off + 4 * i + 2] << 8) |
        b[off + 4 * i + 3]) >>>
        0,
    );
  return out;
};
async function extractApicoreModuleKeys(graph, preload = []) {
  const candidates = [];
  const requests = [];
  let respond = null;
  const { apis } = boot(
    graph,
    (url, method) => {
      requests.push({ url, method });
      return respond?.(url);
    },
    (u) => {
      if (candidates.length >= 256) throw new Error("apicore resource limit: key buffers");
      candidates.push(u);
    },
    preload,
  );
  const probe = "/manga/__probe__";
  let get2 = null;
  let attempts = 0;
  for (const table of apis) {
    for (const key of Object.keys(table)) {
      const f = table[key];
      if (get2 || typeof f !== "function") continue;
      if (++attempts > 256) throw new Error("apicore resource limit: client probes");
      requests.length = 0;
      try {
        await settle(Promise.resolve().then(() => f(probe)));
      } catch {}
      const r2 = requests[0];
      if (
        r2 &&
        r2.method === "GET" &&
        r2.url.split("?")[0] === API_BASE + probe &&
        /[?&]_=/.test(r2.url)
      )
        get2 = f;
    }
    if (get2) break;
  }
  if (!get2) throw new Error("apicore layout changed (no signing client found)");
  const probes = [
    ["/manga/abc12"],
    ["/manga/abc12/chapters", { page: 1, limit: 20, order: { number: "desc" } }],
    ["/chapters/12345678"],
    ["/manga", { keyword: "caf\xE9", genres_ex: [8, 9], page: 2 }],
  ];
  const signed = [];
  for (const [path, params] of probes) {
    requests.length = 0;
    const r2 = await settle(get2(path, params ? { params } : void 0));
    if (!r2.done || !requests[0]) throw new Error("apicore did not issue its request");
    signed.push(requests[0].url);
  }
  const tokenOf = (url) => /[?&]_=([^&]*)/.exec(url)?.[1] ?? "";
  const first = tokenOf(signed[0]);
  const sepIndex = first.search(/[.~]/);
  if (sepIndex < 1) throw new Error("apicore token has an unexpected shape");
  const prefix = first.slice(0, sepIndex + 1);
  const macBytes = Math.floor(((first.length - prefix.length) * 6) / 8);
  let keys = null;
  for (const buf of candidates) {
    if (buf.length < 64 + 1024) continue;
    const k = {
      prefix,
      macBytes,
      istate: words(buf, 0),
      ostate: words(buf, 32),
      table: Array.from(buf.subarray(64, 64 + 1024)),
    };
    if (signed.every((u) => fastGenerateHash(u.replace(/[?&]_=[^&]*/, ""), k) === tokenOf(u))) {
      keys = k;
      break;
    }
  }
  if (!keys)
    throw new Error(
      `no buffer reproduces apicore's tokens (${candidates.length} candidates: ${candidates.map((c) => c.length).join(",")}) - storage or algorithm changed`,
    );
  const marker = "probe-" + Math.floor(Math.random() * 1e9).toString(36);
  const plain = JSON.stringify({
    status: "ok",
    result: { probe: marker, text: "h\xE9llo \u2713" },
  });
  const pt = Array.from(new TextEncoderShim().encode(plain));
  const h0 = (Math.random() * 256) | 0,
    h1 = (Math.random() * 256) | 0;
  const K = keys.table;
  let off = ((h0 << 8) | h1) % K.length;
  const ct = [h0, h1];
  for (let i = 0; i < pt.length; i++) {
    ct.push(pt[i] ^ K[off]);
    if (++off === K.length) off = 0;
  }
  respond = () => ({
    status: 200,
    headers: { "content-type": "application/json", "x-enc": "2" },
    body: JSON.stringify({ e: bytesToB64(ct) }),
  });
  const r = await settle(get2("/manga/abc12"));
  respond = null;
  const got = r.value?.data ?? r.value;
  const result = got?.result ?? got;
  if (!r.done || result?.probe !== marker || result?.text !== "h\xE9llo \u2713")
    throw new Error("apicore did not decrypt our test body with the extracted table");
  return keys;
}

var COMIX_KEYS_CACHE = "comix_live_keys_v1";
var ORIGIN = DOMAIN;
function assetUrl(ref, base) {
  if (/[\\\s?#%]/.test(ref) || ref.startsWith("//"))
    throw new Error("Comix key asset URL is not allowed");
  let path;
  if (/^https?:/i.test(ref)) {
    if (!ref.startsWith(ORIGIN + "/")) {
      const host = /^https?:\/\/(?:[^/]*@)?([^/]+)/i.exec(ref)?.[1] ?? "unknown";
      throw new Error(`Comix key asset origin is not allowed: ${host.slice(0, 128)}`);
    }
    path = ref.slice(ORIGIN.length);
  } else if (ref.startsWith("/")) path = ref;
  else path = base.slice(ORIGIN.length).replace(/[^/]*$/, "") + ref;
  const parts = [];
  for (const p of path.split("/")) {
    if (!p || p === ".") continue;
    if (p === "..") parts.pop();
    else parts.push(p);
  }
  path = "/" + parts.join("/");
  if (!/^\/assets\/[A-Za-z0-9_./-]+\.js$/.test(path))
    throw new Error("Comix key asset path is not allowed");
  return ORIGIN + path;
}
function validApicoreKeys(k) {
  const dense = (v, length, max) => {
    if (!Array.isArray(v) || v.length !== length) return false;
    for (let i = 0; i < length; i++) {
      if (
        !Object.prototype.hasOwnProperty.call(v, i) ||
        !Number.isInteger(v[i]) ||
        v[i] < 0 ||
        v[i] > max
      )
        return false;
    }
    return true;
  };
  return (
    !!k &&
    typeof k.prefix === "string" &&
    /^[A-Za-z0-9_-]{1,32}[.~]$/.test(k.prefix) &&
    Number.isInteger(k.macBytes) &&
    k.macBytes >= 1 &&
    k.macBytes <= 32 &&
    dense(k.istate, 8, 4294967295) &&
    dense(k.ostate, 8, 4294967295) &&
    dense(k.table, 1024, 255)
  );
}
function validRecord(r) {
  if (
    !r ||
    r.schema !== 1 ||
    !Number.isFinite(r.fetchedAt) ||
    r.fetchedAt < 0 ||
    !validApicoreKeys(r.keys) ||
    typeof r.assetUrl !== "string"
  )
    return false;
  try {
    return assetUrl(r.assetUrl, ORIGIN + "/") === r.assetUrl;
  } catch {
    return false;
  }
}
var ComixKeyManager = class {
  constructor(state, now = () => Date.now()) {
    this.state = state;
    this.now = now;
  }
  async current() {
    if (!this.loaded)
      this.loaded = (async () => {
        try {
          const raw = await this.state.retrieve(COMIX_KEYS_CACHE);
          const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
          if (validRecord(parsed)) this.active = parsed;
        } catch {}
      })();
    await this.loaded;
    return this.active;
  }
  async discover(fetchText) {
    if (this.flight) return this.flight;
    this.flight = this.discoverOnce(async (url) => {
      const text = await fetchText(url);
      if (typeof text !== "string" || text.length > 3 * 1024 * 1024)
        throw new Error("Comix key asset is too large");
      return text;
    });
    try {
      return await this.flight;
    } finally {
      this.flight = void 0;
    }
  }
  async discoverOnce(fetchText) {
    const html = await fetchText(ORIGIN + "/");
    const scripts = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
    let match;
    const mains = [];
    let rejectedScript;
    while ((match = scripts.exec(html))) {
      if (!(/\btype\s*=\s*["']module["']/i.test(match[0]) || /(?:main|index)[.-]/.test(match[1])))
        continue;
      try {
        const url = assetUrl(match[1], ORIGIN + "/");
        if (!mains.includes(url)) mains.push(url);
      } catch (error) {
        rejectedScript = error;
      }
    }
    if (!mains.length && rejectedScript) throw rejectedScript;
    if (!mains.length || mains.length > 4)
      throw new Error("Comix key discovery: expected a site module script");
    let apicore;
    for (const main of mains) {
      const text = await fetchText(main);
      const ref = /["']([^"'\s]*apicore-[A-Za-z0-9_-]+\.js)["']/.exec(text)?.[1];
      if (ref) {
        apicore = assetUrl(ref, main);
        break;
      }
    }
    if (!apicore)
      throw new Error("Comix key discovery: apicore module not found; update the extension");
    const graph = { entry: apicore, modules: /* @__PURE__ */ Object.create(null) };
    const visiting = /* @__PURE__ */ new Set();
    let totalChars = 0;
    const visit = async (url) => {
      if (visiting.has(url))
        throw new Error("Comix key discovery: cyclic module imports are unsupported");
      if (graph.modules[url]) return;
      if (Object.keys(graph.modules).length >= 12)
        throw new Error("Comix key discovery: module count limit exceeded");
      visiting.add(url);
      const source = await fetchText(url);
      totalChars += source.length;
      if (totalChars > 8 * 1024 * 1024)
        throw new Error("Comix key discovery: module graph is too large");
      const imports = /* @__PURE__ */ Object.create(null);
      graph.modules[url] = { source, imports };
      for (const specifier of apicoreImports(source)) {
        const dependency = assetUrl(specifier, url);
        imports[specifier] = dependency;
        await visit(dependency);
      }
      visiting.delete(url);
    };
    await visit(apicore);
    const keys = await extractApicoreModuleKeys(graph);
    if (!validApicoreKeys(keys))
      throw new Error("Comix key extraction returned invalid key material");
    return { schema: 1, assetUrl: apicore, fetchedAt: this.now(), keys };
  }
  // The caller must first obtain and decode a successful API response using
  // this candidate. A retired/invalid key must never replace the last good one.
  async activate(record) {
    if (!validRecord(record)) throw new Error("Invalid Comix key cache record");
    await this.current();
    this.active = record;
    try {
      await this.state.store(COMIX_KEYS_CACHE, JSON.stringify(record));
    } catch {}
  }
};

export { ComixKeyManager, extractApicoreModuleKeys, validApicoreKeys };
export type { ApicoreKeys };

export interface ComixModuleResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  raw: ArrayBuffer;
}

export type ComixModuleFetch = (
  url: string,
  method: string,
  headers: Record<string, string>,
) => Promise<ComixModuleResponse>;

export type ComixTextFetch = (url: string) => Promise<string>;

function parseMetaTags(html: string): { name: string; content: string }[] {
  const tags: { name: string; content: string }[] = [];
  const metaRe = /<meta\b[^>]*>/gi;
  let match;
  while ((match = metaRe.exec(html))) {
    const name = /\bname\s*=\s*["']([^"']+)["']/i.exec(match[0])?.[1];
    const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(match[0])?.[1];
    if (name && content !== undefined) tags.push({ name, content });
  }
  return tags;
}

function resolveModuleUrl(ref: string, base: string): string {
  if (/^https?:\/\//i.test(ref)) return ref;
  if (ref.startsWith("//")) return "https:" + ref;
  let path: string;
  if (ref.startsWith("/")) {
    path = ref;
  } else {
    const basePath =
      base.startsWith("https://") || base.startsWith("http://")
        ? base.replace(/^https?:\/\/[^/]+/, "")
        : base;
    path = basePath.slice(0, basePath.lastIndexOf("/") + 1) + ref;
  }
  const parts: string[] = [];
  for (const p of path.split("/")) {
    if (!p || p === ".") continue;
    if (p === "..") parts.pop();
    else parts.push(p);
  }
  return DOMAIN + "/" + parts.join("/");
}

export async function loadComixModuleClient(
  fetchText: ComixTextFetch,
  fetchHttp: ComixModuleFetch,
): Promise<{
  request<T>(path: string, params?: Record<string, unknown>): Promise<T>;
  prefetch(): Promise<void>;
}> {
  const discoveryStarted = Date.now();
  debugLog("DISCOVERY", `start home=${DOMAIN}/`);
  const findApicoreRef = (text: string, base: string): string => {
    const ref = /["']([^"'\s]*apicore-[A-Za-z0-9_-]+\.js)["']/.exec(text)?.[1];
    const result = ref ? resolveModuleUrl(ref, base) : "";
    debugLog(
      "DISCOVERY",
      `apicore lookup base=${base} chars=${text.length} match=${result || "none"}`,
    );
    return result;
  };
  let html = await fetchText(DOMAIN + "/");
  debugLog(
    "DISCOVERY",
    `home fetched chars=${html.length} preview=${JSON.stringify(debugPreview(html, 220))} firstCodes=${Array.from(
      html.slice(0, 16),
    )
      .map((c) => c.charCodeAt(0))
      .join(",")}`,
  );
  let apicore = findApicoreRef(html, DOMAIN + "/");
  if (!apicore) {
    debugLog("DISCOVERY", "no apicore in home HTML; trying /browse");
    const browseHtml = await fetchText(DOMAIN + "/browse");
    debugLog(
      "DISCOVERY",
      `browse fetched chars=${browseHtml.length} preview=${JSON.stringify(debugPreview(browseHtml, 220))}`,
    );
    if (browseHtml) {
      html = browseHtml;
      apicore = findApicoreRef(html, DOMAIN + "/");
    }
  }
  const metaTags = parseMetaTags(html);
  debugLog(
    "DISCOVERY",
    `metaTags=${metaTags.map((t) => t.name).join(",") || "none"} metaCfgLen=${metaTags.find((t) => t.name === "cfg")?.content.length ?? 0}`,
  );
  const scripts = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
  let match;
  const mains: string[] = [];
  while ((match = scripts.exec(html))) {
    if (/\btype\s*=\s*["']module["']/i.test(match[0]) || /(?:main|index)[.-]/.test(match[1]!)) {
      const url = resolveModuleUrl(match[1]!, DOMAIN + "/");
      if (!mains.includes(url)) mains.push(url);
    }
  }
  debugLog("DISCOVERY", `main scripts=${mains.join(", ") || "none"}`);
  if (!apicore) {
    for (const main of mains) {
      debugLog("DISCOVERY", `fetching main script ${main}`);
      const text = await fetchText(main);
      apicore = findApicoreRef(text, main);
      if (apicore) break;
    }
  }
  if (!apicore) {
    if (
      /captcha_required|\/@waf\/challenge|__cf_chl|Just a moment|turnstile|<title>\s*Security check\s*<\/title>/i.test(
        html,
      )
    ) {
      debugLog("DISCOVERY", "failure: security check HTML detected");
      throw new UserFacingError(
        `Comix sent a security-check page instead of its normal site. ${SOLVE_SECURITY_CHECK}`,
      );
    }
    debugLog(
      "DISCOVERY",
      `failure: no apicore. htmlChars=${html.length} mains=${mains.length} preview=${JSON.stringify(debugPreview(html, 400))}`,
    );
    throw new UserFacingError(
      "Comix's site layout changed and the extension couldn't find its API module. Check for an extension update.",
    );
  }
  debugLog("DISCOVERY", `apicore entry=${apicore} found in ${Date.now() - discoveryStarted}ms`);
  const graph: any = { entry: apicore, modules: Object.create(null) };
  const visit = async (url: string) => {
    if (graph.modules[url]) return;
    const source = await fetchText(url);
    const imports = Object.create(null);
    graph.modules[url] = { source, imports };
    const specifiers = apicoreImports(source);
    debugLog(
      "DISCOVERY",
      `module graph ${url} chars=${source.length} imports=${specifiers.join(",") || "none"} preview=${JSON.stringify(debugPreview(source, 120))}`,
    );
    for (const specifier of specifiers) {
      const dep = resolveModuleUrl(specifier, url);
      imports[specifier] = dep;
      await visit(dep);
    }
  };
  await visit(apicore);
  const graphChars = Object.values(graph.modules).reduce(
    (sum, m) => sum + String(m.source).length,
    0,
  );
  debugLog(
    "DISCOVERY",
    `module graph complete modules=${Object.keys(graph.modules).length} totalChars=${String(graphChars)} in ${Date.now() - discoveryStarted}ms`,
  );
  const requests: { url: string; method: string }[] = [];
  let probing = true;
  const { apis } = boot(
    graph,
    async (url: string, method: string, headers: Record<string, string>) => {
      requests.push({ url, method });
      if (probing) {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ status: "ok", result: {} }),
        };
      }
      return fetchHttp(url, method, headers ?? {});
    },
    () => {},
    [],
    metaTags,
  );
  debugLog("DISCOVERY", `boot complete apiTables=${apis.length}`);
  let get2: any = null;
  let probeLabel = "";
  for (const [tableIndex, table] of apis.entries()) {
    for (const key of Object.keys(table)) {
      const f = (table as any)[key];
      if (get2 || typeof f !== "function") continue;
      requests.length = 0;
      try {
        await settle(Promise.resolve().then(() => f("/manga/__probe__")));
      } catch (error) {
        debugLog(
          "DISCOVERY",
          `probe function table=${tableIndex} key=${key} threw err=${errorText(error)}`,
        );
      }
      const r2 = requests[0];
      if (r2) {
        debugLog(
          "DISCOVERY",
          `probe function table=${tableIndex} key=${key} request=${r2.method} ${r2.url}`,
        );
      }
      if (r2 && r2.method === "GET" && /[?&]_=/.test(r2.url)) {
        get2 = f;
        probeLabel = `table=${tableIndex} key=${key}`;
        break;
      }
    }
    if (get2) break;
  }
  if (!get2) {
    debugLog("DISCOVERY", "failure: no signing client found among api tables");
    throw new Error("Comix: apicore signing client not found");
  }
  debugLog("DISCOVERY", `signing client selected ${probeLabel}`);
  probing = false;
  return {
    async request<T>(path: string, params?: Record<string, unknown>): Promise<T> {
      debugLog("CLIENT", `request path=${path} params=${JSON.stringify(params ?? null)}`);
      const started = Date.now();
      try {
        const result = await get2(path, params ? { params } : undefined);
        debugLog(
          "CLIENT",
          `result path=${path} in ${Date.now() - started}ms type=${Object.prototype.toString.call(result)} preview=${JSON.stringify(debugPreview(JSON.stringify(result), 260))}`,
        );
        return result as T;
      } catch (error) {
        debugLog(
          "CLIENT",
          `FAILED path=${path} in ${Date.now() - started}ms err=${errorText(error)}`,
        );
        throw error;
      }
    },
    async prefetch(): Promise<void> {},
  };
}
