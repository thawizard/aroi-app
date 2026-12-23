import {
  checkPin,
  fetchRecipesFromGitHub,
  commitRecipesToGitHub,
  jsonResponse,
} from "./_helpers.js";

function sanitizeRecipe(r) {
  const id = (r.id || "")
    .toString()
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, "-")
    .replace(/-+/g, "-") || `recipe-${Date.now()}`;

  const ensureLang = (obj, fallback = "") => ({
    de: (obj?.de ?? fallback).toString().trim(),
    en: (obj?.en ?? fallback).toString().trim(),
    th: (obj?.th ?? fallback).toString().trim(),
  });

  const validSafety = new Set(["kid", "adult", "hot", "sharp", "appliance"]);

  return {
    id,
    category: ["baking", "main", "thai", "breakfast", "snacks"].includes(r.category)
      ? r.category
      : "main",
    image: (r.image || "").toString().trim(),
    stepImages: Array.isArray(r.stepImages)
      ? r.stepImages
          .filter((si) => si && si.url)
          .slice(0, 8)
          .map((si) => ({
            url: si.url.toString().trim(),
            caption: ensureLang(si.caption, ""),
          }))
      : [],
    prepMinutes: Math.max(0, Number(r.prepMinutes) || 0),
    cookMinutes: Math.max(0, Number(r.cookMinutes) || 0),
    ovenTemp: (r.ovenTemp || "").toString().trim(),
    servings: Math.max(1, Number(r.servings) || 4),
    servingsUnit: ensureLang(r.servingsUnit, "Portionen"),
    sourceUrl: (r.sourceUrl || "").toString().trim(),
    title: ensureLang(r.title, "Neues Rezept"),
    subtitle: ensureLang(r.subtitle, ""),
    ingredients: Array.isArray(r.ingredients)
      ? r.ingredients
          .filter((ing) => ing && (ing.name?.de || ing.name?.en || ing.name?.th))
          .map((ing) => ({
            amount:
              ing.amount === null || ing.amount === "" || isNaN(Number(ing.amount))
                ? null
                : Number(ing.amount),
            unit: ensureLang(ing.unit, ""),
            name: ensureLang(ing.name, ""),
          }))
      : [],
    steps: Array.isArray(r.steps)
      ? r.steps
          .filter((st) => st && (st.text?.de || st.text?.en || st.text?.th || st.title?.de))
          .map((st) => ({
            title: ensureLang(st.title, ""),
            text: ensureLang(st.text, ""),
            safety: Array.isArray(st.safety)
              ? [...new Set(st.safety.filter((s) => validSafety.has(s)))]
              : ["kid"],
            timerMinutes: Math.max(0, Number(st.timerMinutes) || 0),
          }))
      : [],
  };
}

async function mutateWithRetry(env, mutator, commitMessage) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { sha, data } = await fetchRecipesFromGitHub(env);
    const updated = mutator(data);
    try {
      await commitRecipesToGitHub(env, updated, sha, commitMessage);
      return updated;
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

  const recipeInput = body.recipe || body;
  if (!recipeInput || (!recipeInput.title?.de && !recipeInput.title?.en && !recipeInput.title?.th)) {
    return jsonResponse({ error: "INVALID_RECIPE", message: "Titel fehlt." }, 400);
  }

  const recipe = sanitizeRecipe(recipeInput);

  try {
    const updated = await mutateWithRetry(
      env,
      (data) => {
        const idx = data.recipes.findIndex((x) => x.id === recipe.id);
        if (idx >= 0) data.recipes[idx] = recipe;
        else data.recipes.unshift(recipe);
        return data;
      },
      `Aroi!: Rezept "${recipe.title.de || recipe.title.en}" gespeichert`
    );
    return jsonResponse(
      { ok: true, recipe, recipes: updated.recipes },
      200,
      pinCheck.setCookie ? { "Set-Cookie": pinCheck.setCookie } : {}
    );
  } catch (err) {
    return jsonResponse({ error: "GITHUB_WRITE_ERROR", message: err.message }, 500);
  }
}

export async function onRequestDelete(context) {
  const { request, env } = context;

  const pinCheck = checkPin(request, env);
  if (!pinCheck.ok) return pinCheck.response;

  const url = new URL(request.url);
  let id = (url.searchParams.get("id") || "").trim();
  if (!id) {
    try {
      const body = await request.json();
      id = (body.id || "").trim();
    } catch {
      // ignore
    }
  }
  if (!id) {
    return jsonResponse({ error: "MISSING_ID", message: "Rezept-ID fehlt." }, 400);
  }

  try {
    const updated = await mutateWithRetry(
      env,
      (data) => {
        data.recipes = data.recipes.filter((x) => x.id !== id);
        return data;
      },
      `Aroi!: Rezept "${id}" gelöscht`
    );
    return jsonResponse({ ok: true, recipes: updated.recipes });
  } catch (err) {
    return jsonResponse({ error: "GITHUB_DELETE_ERROR", message: err.message }, 500);
  }
}
