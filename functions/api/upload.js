import { checkPin, jsonResponse, uploadBinaryFileToGitHub } from "./_helpers.js";

const MIME_TO_EXT = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export async function onRequestPost(context) {
  const { request, env } = context;

  const pinCheck = checkPin(request, env);
  if (!pinCheck.ok) return pinCheck.response;

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "BAD_JSON", message: "Ungültige Upload-Daten." }, 400);
  }

  const dataUrl = (body.dataUrl || "").trim();
  const match = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    return jsonResponse(
      { error: "INVALID_IMAGE", message: "Nur JPG, PNG oder WebP Bilder werden unterstützt." },
      400
    );
  }

  const mime = match[1].toLowerCase();
  const ext = MIME_TO_EXT[mime] || "jpg";
  const base64Data = match[2].replace(/\s/g, "");

  // Limit to ~3 MB base64 (~2.2 MB binary)
  if (base64Data.length > 3_000_000) {
    return jsonResponse(
      { error: "TOO_LARGE", message: "Das Foto ist zu groß (max. 2 MB nach Komprimierung)." },
      413
    );
  }

  const rawPrefix = (body.prefix || "photo")
    .toString()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32) || "photo";

  const rand = Math.random().toString(36).slice(2, 6);
  const stamp = Date.now().toString(36);
  const repoFilePath = `images/${rawPrefix}-${stamp}-${rand}.${ext}`;

  try {
    await uploadBinaryFileToGitHub(
      env,
      repoFilePath,
      base64Data,
      `Aroi!: Foto ${repoFilePath} hochgeladen`
    );

    const imageUrl = `/api/image?file=${encodeURIComponent(repoFilePath)}`;
    return jsonResponse(
      { ok: true, file: repoFilePath, url: imageUrl },
      200,
      pinCheck.setCookie ? { "Set-Cookie": pinCheck.setCookie } : {}
    );
  } catch (err) {
    return jsonResponse({ error: "UPLOAD_ERROR", message: err.message }, 500);
  }
}
