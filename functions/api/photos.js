import { checkPin, jsonResponse, searchOnlineFoodPhotos } from "./_helpers.js";

export async function onRequestGet(context) {
  const { request, env } = context;

  const pinCheck = checkPin(request, env);
  if (!pinCheck.ok) return pinCheck.response;

  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim();
  if (!q) {
    return jsonResponse({ ok: true, images: [] });
  }

  try {
    const images = await searchOnlineFoodPhotos(q);
    return jsonResponse(
      { ok: true, images },
      200,
      pinCheck.setCookie ? { "Set-Cookie": pinCheck.setCookie } : {}
    );
  } catch (err) {
    return jsonResponse({ error: "PHOTO_SEARCH_ERROR", message: err.message }, 500);
  }
}
