// Shared utilities for Aroi! Cloudflare Pages Functions

export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
    },
  });
}

export function checkPin(request, env) {
  const expected = (env.FAMILY_PIN || "").trim();
  if (!expected) return { ok: true };
  const provided = (request.headers.get("X-Family-Pin") || "").trim();
  if (provided !== expected) {
    return {
      ok: false,
      response: jsonResponse({ error: "PIN_REQUIRED", message: "Bitte Familien-PIN eingeben." }, 401),
    };
  }
  return { ok: true };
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
      "User-Agent": "Aroi-Family-Cookbook/1.0",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });

  if (res.status === 404) {
    return {
      sha: null,
      data: { version: 1, updatedAt: new Date().toISOString(), recipes: [] },
    };
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GitHub GET Fehler (${res.status}): ${errText.slice(0, 200)}`);
  }

  const fileObj = await res.json();
  const rawJson = base64ToUtf8(fileObj.content || "");
  const parsed = rawJson ? JSON.parse(rawJson) : { version: 1, recipes: [] };
  if (!Array.isArray(parsed.recipes)) parsed.recipes = [];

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
      "User-Agent": "Aroi-Family-Cookbook/1.0",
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
