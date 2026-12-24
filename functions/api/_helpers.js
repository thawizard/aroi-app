// Shared utilities for Aroi! Cloudflare Pages Functions

export function parseCookies(request) {
  const header = request.headers.get("Cookie") || "";
  const out = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function makePinCookie(request, env) {
  const expected = (env.FAMILY_PIN || "").trim();
  if (!expected) return null;
  const isHttps = request.url.startsWith("https://");
  const secureFlag = isHttps ? "; Secure" : "";
  return `aroi_pin=${encodeURIComponent(expected)}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=31536000${secureFlag}`;
}

export function clearPinCookie(request) {
  const isHttps = request.url.startsWith("https://");
  const secureFlag = isHttps ? "; Secure" : "";
  return `aroi_pin=; Path=/api; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`;
}

export function verifyPinStatus(request, env, explicitPin = "") {
  const expected = (env.FAMILY_PIN || "").trim();
  if (!expected) {
    return { pinProtected: false, authenticated: true, setCookie: null };
  }

  const headerPin = (explicitPin || request.headers.get("X-Family-Pin") || "").trim();
  const cookies = parseCookies(request);
  const cookiePin = (cookies.aroi_pin || "").trim();

  const authenticated = headerPin === expected || cookiePin === expected;
  const setCookie = authenticated && cookiePin !== expected ? makePinCookie(request, env) : null;
  return { pinProtected: true, authenticated, setCookie };
}

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store, no-cache, must-revalidate",
  });
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (v) headers.append(k, v);
  }
  return new Response(JSON.stringify(data), { status, headers });
}

export function checkPin(request, env) {
  const expected = (env.FAMILY_PIN || "").trim();
  if (!expected) return { ok: true, setCookie: null };

  const headerPin = (request.headers.get("X-Family-Pin") || "").trim();
  const cookies = parseCookies(request);
  const cookiePin = (cookies.aroi_pin || "").trim();

  if (headerPin !== expected && cookiePin !== expected) {
    return {
      ok: false,
      response: jsonResponse({ error: "PIN_REQUIRED", message: "Bitte Familien-PIN eingeben." }, 401),
    };
  }

  // Refresh/set HttpOnly cookie so <img> tags (/api/image?file=...) authenticate seamlessly
  const setCookie = cookiePin !== expected ? makePinCookie(request, env) : null;
  return { ok: true, setCookie };
}

export function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToUtf8(b64) {
  const binary = atob((b64 || "").replace(/\s/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

export function getGitHubConfig(env) {
  const token = (env.GITHUB_TOKEN || "").trim();
  const owner = (env.GITHUB_OWNER || "").trim();
  const repo = (env.GITHUB_REPO || "").trim();
  const branch = (env.GITHUB_BRANCH || "main").trim();
  const path = (env.GITHUB_PATH || "recipes.json").trim();

  if (!token || !owner || !repo) {
    throw new Error("GitHub-Konfiguration unvollständig (GITHUB_TOKEN, GITHUB_OWNER, GITHUB_REPO in Cloudflare Pages prüfen).");
  }
  return { token, owner, repo, branch, path };
}

export async function fetchRecipesFromGitHub(env) {
  const { token, owner, repo, branch, path } = getGitHubConfig(env);
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${path}?ref=${encodeURIComponent(branch)}`;

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "Aroi-Family-Cookbook/2.0",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });

  if (res.status === 404) {
    return {
      sha: null,
      data: { version: 1, updatedAt: new Date().toISOString(), chefs: [...DEFAULT_CHEFS], recipes: [] },
    };
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GitHub GET Fehler (${res.status}): ${errText.slice(0, 200)}`);
  }

  const fileObj = await res.json();
  const rawJson = base64ToUtf8(fileObj.content || "");
  const parsed = rawJson ? JSON.parse(rawJson) : { version: 1, chefs: [...DEFAULT_CHEFS], recipes: [] };
  if (!Array.isArray(parsed.recipes)) parsed.recipes = [];
  if (!Array.isArray(parsed.chefs)) parsed.chefs = [...DEFAULT_CHEFS];

  return { sha: fileObj.sha, data: parsed };
}

export async function commitRecipesToGitHub(env, data, sha, commitMessage) {
  const { token, owner, repo, branch, path } = getGitHubConfig(env);
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${path}`;

  data.version = data.version || 1;
  data.updatedAt = new Date().toISOString();

  const payload = {
    message: commitMessage || "Update recipes.json via Aroi!",
    content: utf8ToBase64(JSON.stringify(data, null, 2)),
    branch,
  };
  if (sha) payload.sha = sha;

  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "Aroi-Family-Cookbook/2.0",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text();
    const err = new Error(`GitHub PUT Fehler (${res.status}): ${errText.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }

  return await res.json();
}

export async function uploadBinaryFileToGitHub(env, repoFilePath, base64Content, commitMessage) {
  const { token, owner, repo, branch } = getGitHubConfig(env);
  const encodedPath = repoFilePath.split("/").map(encodeURIComponent).join("/");
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`;

  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "Aroi-Family-Cookbook/2.0",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify({
      message: commitMessage || `Aroi!: Foto ${repoFilePath} hochgeladen`,
      content: base64Content,
      branch,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GitHub Foto-Upload Fehler (${res.status}): ${errText.slice(0, 200)}`);
  }

  return await res.json();
}

export async function searchOnlineFoodPhotos(query) {
  const cleanQ = (query || "").trim();
  if (!cleanQ) return [];

  const results = [];
  const seen = new Set();
  const add = (url) => {
    if (!url || typeof url !== "string") return;
    if (seen.has(url)) return;
    if (/\.(svg|tif|tiff|pdf|ico)(\?|$)/i.test(url)) return;
    seen.add(url);
    results.push(url);
  };

  // Source 1: Openverse (Creative Commons photos, great for food)
  const openverseTask = (async () => {
    const params = new URLSearchParams({
      q: cleanQ,
      page_size: "8",
      mature: "false",
    });
    const res = await fetch(`https://api.openverse.org/v1/images/?${params.toString()}`, {
      headers: {
        "User-Agent": "AroiFamilyCookbook/2.0 (https://cloudflare.com)",
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data?.results || [])
      .filter((item) => (item.width || 600) >= 350)
      .map((item) => item.thumbnail || item.url)
      .filter(Boolean);
  })();

  // Source 2: Wikimedia Commons (reliable, high-res, properly encoded params)
  const wikimediaTask = (async () => {
    const params = new URLSearchParams({
      action: "query",
      generator: "search",
      gsrsearch: `${cleanQ} food`,
      gsrnamespace: "6",
      gsrlimit: "10",
      prop: "imageinfo",
      iiprop: "url|mime|size",
      iiurlwidth: "900",
      format: "json",
    });
    const res = await fetch(`https://commons.wikimedia.org/w/api.php?${params.toString()}`, {
      headers: {
        "User-Agent": "AroiFamilyCookbook/2.0 (https://cloudflare.com)",
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return [];
    const data = await res.json();
    const pages = Object.values(data?.query?.pages || {});
    return pages
      .map((p) => p?.imageinfo?.[0])
      .filter((info) => info && /^image\/(jpeg|png|webp)$/i.test(info.mime || "") && (info.width || 0) >= 350)
      .map((info) => info.thumburl || info.url)
      .filter(Boolean);
  })();

  const [ov, wm] = await Promise.allSettled([openverseTask, wikimediaTask]);
  if (ov.status === "fulfilled") ov.value.forEach(add);
  if (wm.status === "fulfilled") wm.value.forEach(add);

  // If still empty, retry Wikimedia without appending "food" (helps for German/Thai queries)
  if (results.length === 0) {
    try {
      const params = new URLSearchParams({
        action: "query",
        generator: "search",
        gsrsearch: cleanQ,
        gsrnamespace: "6",
        gsrlimit: "8",
        prop: "imageinfo",
        iiprop: "url|mime|size",
        iiurlwidth: "900",
        format: "json",
      });
      const res = await fetch(`https://commons.wikimedia.org/w/api.php?${params.toString()}`, {
        headers: {
          "User-Agent": "AroiFamilyCookbook/2.0 (https://cloudflare.com)",
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const data = await res.json();
        const pages = Object.values(data?.query?.pages || {});
        pages
          .map((p) => p?.imageinfo?.[0])
          .filter((info) => info && /^image\/(jpeg|png|webp)$/i.test(info.mime || "") && (info.width || 0) >= 300)
          .forEach((info) => add(info.thumburl || info.url));
      }
    } catch {
      // ignore
    }
  }

  return results.slice(0, 12);
}

export function extractRepoImagePath(urlOrPath) {
  if (!urlOrPath || typeof urlOrPath !== "string") return null;
  const trimmed = urlOrPath.trim();
  let file = "";
  if (trimmed.startsWith("/api/image?")) {
    try {
      const parsed = new URL(trimmed, "https://aroi.local");
      file = (parsed.searchParams.get("file") || "").trim();
    } catch {
      return null;
    }
  } else if (trimmed.startsWith("images/")) {
    file = trimmed;
  } else {
    return null;
  }
  if (!/^images\/[a-zA-Z0-9._-]+$/.test(file) || file.includes("..")) {
    return null;
  }
  return file;
}

export function collectRecipeImagePaths(recipe) {
  const paths = new Set();
  if (!recipe || typeof recipe !== "object") return paths;
  const mainPath = extractRepoImagePath(recipe.image);
  if (mainPath) paths.add(mainPath);
  if (Array.isArray(recipe.stepImages)) {
    for (const si of recipe.stepImages) {
      const p = extractRepoImagePath(si?.url);
      if (p) paths.add(p);
    }
  }
  return paths;
}

export async function deleteFileFromGitHub(env, repoFilePath, commitMessage) {
  if (!/^images\/[a-zA-Z0-9._-]+$/.test(repoFilePath) || repoFilePath.includes("..")) {
    throw new Error("Ungültiger Dateipfad zum Löschen.");
  }

  const { token, owner, repo, branch } = getGitHubConfig(env);
  const encodedPath = repoFilePath.split("/").map(encodeURIComponent).join("/");
  const getUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`;

  const metaRes = await fetch(getUrl, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "Aroi-Family-Cookbook/2.1",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });

  if (metaRes.status === 404) {
    return { deleted: false, reason: "already_missing" };
  }
  if (!metaRes.ok) {
    const errText = await metaRes.text();
    throw new Error(`GitHub Meta-Fehler (${metaRes.status}): ${errText.slice(0, 180)}`);
  }

  const meta = await metaRes.json();
  if (!meta.sha) {
    return { deleted: false, reason: "no_sha" };
  }

  const delUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`;
  const delRes = await fetch(delUrl, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "Aroi-Family-Cookbook/2.1",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify({
      message: commitMessage || `Aroi!: Foto ${repoFilePath} gelöscht`,
      sha: meta.sha,
      branch,
    }),
  });

  if (delRes.status === 404) {
    return { deleted: false, reason: "already_missing" };
  }
  if (!delRes.ok) {
    const errText = await delRes.text();
    throw new Error(`GitHub DELETE Fehler (${delRes.status}): ${errText.slice(0, 180)}`);
  }

  return { deleted: true };
}

export const DEFAULT_CHEFS = ["Patrick", "Par", "Jake", "Nate"];

export function normalizeChefs(raw) {
  if (!Array.isArray(raw)) {
    return [...DEFAULT_CHEFS];
  }
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const name = (item ?? "").toString().trim().slice(0, 40);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}
