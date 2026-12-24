import {
  checkPin,
  commitRecipesToGitHub,
  fetchRecipesFromGitHub,
  jsonResponse,
  normalizeChefs,
} from "./_helpers.js";

async function mutateChefsWithRetry(env, chefsList, renamesMap) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { sha, data } = await fetchRecipesFromGitHub(env);
    data.chefs = chefsList;

    if (renamesMap && typeof renamesMap === "object" && Object.keys(renamesMap).length > 0) {
      for (const recipe of data.recipes || []) {
        const currentChef = (recipe.chef || "").toString().trim();
        if (currentChef && Object.prototype.hasOwnProperty.call(renamesMap, currentChef)) {
          recipe.chef = renamesMap[currentChef];
        }
      }
    }

    try {
      await commitRecipesToGitHub(env, data, sha, "Aroi!: Küchenchefs aktualisiert");
      return data;
    } catch (err) {
      if (err.status === 409 && attempt === 0) continue;
      throw err;
    }
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;

  const pinCheck = checkPin(request, env);
  if (!pinCheck.ok) return pinCheck.response;

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "BAD_JSON", message: "Ungültige JSON-Daten." }, 400);
  }

  if (!Array.isArray(body?.chefs)) {
    return jsonResponse({ error: "INVALID_CHEFS", message: "Liste der Personen fehlt." }, 400);
  }

  const chefsList = normalizeChefs(body.chefs);
  const renames = {};
  if (body.renames && typeof body.renames === "object") {
    for (const [oldName, newName] of Object.entries(body.renames)) {
      const o = oldName.toString().trim();
      const n = (newName ?? "").toString().trim().slice(0, 40);
      if (o && n && o !== n) {
        renames[o] = n;
      }
    }
  }

  try {
    const updated = await mutateChefsWithRetry(env, chefsList, renames);
    return jsonResponse(
      {
        ok: true,
        chefs: normalizeChefs(updated.chefs),
        recipes: updated.recipes || [],
      },
      200,
      pinCheck.setCookie ? { "Set-Cookie": pinCheck.setCookie } : {}
    );
  } catch (err) {
    return jsonResponse({ error: "GITHUB_WRITE_ERROR", message: err.message }, 500);
  }
}
