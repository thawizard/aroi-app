import { checkPin, deleteFileFromGitHub, getGitHubConfig, jsonResponse } from "./_helpers.js";

const EXT_TO_MIME = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

function validateImageFile(raw) {
  const file = (raw || "").trim();
  if (!/^images\/[a-zA-Z0-9._-]+$/.test(file) || file.includes("..")) {
    return null;
  }
  return file;
}

// Public read for recipe photos stored in aroi-data/images/ (path strictly restricted to images/)
export async function onRequestGet(context) {
  const { request, env } = context;

  const url = new URL(request.url);
  const file = validateImageFile(url.searchParams.get("file"));
  if (!file) {
    return jsonResponse({ error: "INVALID_PATH", message: "Ungültiger Bildpfad." }, 400);
  }

  try {
    const { token, owner, repo, branch } = getGitHubConfig(env);
    const encodedPath = file.split("/").map(encodeURIComponent).join("/");
    const ghUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`;

    const res = await fetch(ghUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github.raw",
        "User-Agent": "Aroi-Family-Cookbook/2.2",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });

    if (res.status === 404) {
      return new Response("Not Found", { status: 404 });
    }
    if (!res.ok) {
      return new Response("Image fetch error", { status: 502 });
    }

    const ext = file.split(".").pop().toLowerCase();
    const contentType = EXT_TO_MIME[ext] || "image/jpeg";

    return new Response(res.body, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=86400",
      },
    });
  } catch (err) {
    return jsonResponse({ error: "IMAGE_ERROR", message: err.message }, 500);
  }
}

// Deleting images remains strictly PIN-protected
export async function onRequestDelete(context) {
  const { request, env } = context;

  const pinCheck = checkPin(request, env);
  if (!pinCheck.ok) return pinCheck.response;

  const url = new URL(request.url);
  let rawFile = url.searchParams.get("file") || "";
  if (!rawFile) {
    try {
      const body = await request.json();
      rawFile = body?.file || "";
    } catch {
      // ignore
    }
  }

  const file = validateImageFile(rawFile);
  if (!file) {
    return jsonResponse({ error: "INVALID_PATH", message: "Ungültiger Bildpfad." }, 400);
  }

  try {
    const result = await deleteFileFromGitHub(env, file, `Aroi!: Foto ${file} gelöscht`);
    return jsonResponse(
      { ok: true, file, ...result },
      200,
      pinCheck.setCookie ? { "Set-Cookie": pinCheck.setCookie } : {}
    );
  } catch (err) {
    return jsonResponse({ error: "IMAGE_DELETE_ERROR", message: err.message }, 500);
  }
}
