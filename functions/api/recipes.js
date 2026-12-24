import { fetchRecipesFromGitHub, jsonResponse, normalizeChefs, verifyPinStatus } from "./_helpers.js";

export async function onRequestGet(context) {
  const { request, env } = context;

  const pinStatus = verifyPinStatus(request, env);

  try {
    const { data } = await fetchRecipesFromGitHub(env);
    return jsonResponse(
      {
        ok: true,
        pinProtected: pinStatus.pinProtected,
        authenticated: pinStatus.authenticated,
        updatedAt: data.updatedAt || null,
        chefs: normalizeChefs(data.chefs),
        recipes: data.recipes || [],
      },
      200,
      pinStatus.setCookie ? { "Set-Cookie": pinStatus.setCookie } : {}
    );
  } catch (err) {
    return jsonResponse({ error: "GITHUB_READ_ERROR", message: err.message }, 500);
  }
}
