import { checkPin, fetchRecipesFromGitHub, jsonResponse } from "./_helpers.js";

export async function onRequestGet(context) {
  const { request, env } = context;

  const pinCheck = checkPin(request, env);
  if (!pinCheck.ok) return pinCheck.response;

  try {
    const { data } = await fetchRecipesFromGitHub(env);
    return jsonResponse(
      {
        ok: true,
        pinProtected: Boolean((env.FAMILY_PIN || "").trim()),
        updatedAt: data.updatedAt || null,
        recipes: data.recipes || [],
      },
      200,
      pinCheck.setCookie ? { "Set-Cookie": pinCheck.setCookie } : {}
    );
  } catch (err) {
    return jsonResponse({ error: "GITHUB_READ_ERROR", message: err.message }, 500);
  }
}
