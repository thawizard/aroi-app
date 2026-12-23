import { checkPin, jsonResponse } from "./_helpers.js";

function resolveUrl(raw, base) {
  if (!raw || typeof raw !== "string") return "";
  const cleaned = raw.trim();
  if (!cleaned || cleaned.startsWith("data:")) return "";
  try {
    return new URL(cleaned, base).href;
  } catch {
    return "";
  }
}

function extractImagesAndJsonLd(html, pageUrl) {
  const images = [];
  const seen = new Set();
  const addImg = (u) => {
    const resolved = resolveUrl(u, pageUrl);
    if (!resolved || seen.has(resolved)) return;
    if (/\.(svg|ico)(\?|$)/i.test(resolved)) return;
    if (/logo|avatar|icon|gravatar|pixel|spacer|badge/i.test(resolved)) return;
    seen.add(resolved);
    images.push(resolved);
  };

  // 1. og:image & twitter:image
  const metaRegex = /<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image|og:image:secure_url)["'][^>]+content=["']([^"']+)["'][^>]*>/gi;
  const metaRegexRev = /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image|twitter:image|og:image:secure_url)["'][^>]*>/gi;
  for (const re of [metaRegex, metaRegexRev]) {
    let m;
    while ((m = re.exec(html)) !== null) addImg(m[1]);
  }

  // 2. JSON-LD Recipe blocks
  const jsonLdBlocks = [];
  const ldRegex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let ldMatch;
  while ((ldMatch = ldRegex.exec(html)) !== null) {
    const raw = ldMatch[1].trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      const collectImages = (node) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          node.forEach(collectImages);
          return;
        }
        const typeStr = Array.isArray(node["@type"]) ? node["@type"].join(",") : String(node["@type"] || "");
        if (/Recipe/i.test(typeStr)) {
          jsonLdBlocks.push(JSON.stringify(node));
          const imgs = node.image;
          if (typeof imgs === "string") addImg(imgs);
          else if (Array.isArray(imgs)) {
            imgs.forEach((item) => addImg(typeof item === "string" ? item : item?.url));
          } else if (imgs && typeof imgs === "object") {
            addImg(imgs.url);
          }
        }
        if (node["@graph"]) collectImages(node["@graph"]);
      };
      collectImages(parsed);
    } catch {
      // ignore malformed JSON-LD
    }
  }

  // 3. Fallback <img> tags
  const imgRegex = /<img[^>]+(?:src|data-src|data-lazy-src)=["']([^"']+)["'][^>]*>/gi;
  let im;
  while ((im = imgRegex.exec(html)) !== null && images.length < 10) {
    addImg(im[1]);
  }

  // 4. Clean readable text
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

  return {
    candidateImages: images.slice(0, 8),
    jsonLdText: jsonLdBlocks.join("\n").slice(0, 12000),
    cleanText: text.slice(0, 14000),
  };
}

async function searchWikimediaImages(query) {
  if (!query || !query.trim()) return [];
  try {
    const url =
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
      `&gsrsearch=filetype:bitmap+${encodeURIComponent(query.trim())}` +
      `&gsrnamespace=6&gsrlimit=6&prop=imageinfo&iiprop=url&iiurlwidth=800&format=json`;

    const res = await fetch(url, {
      headers: {
        "User-Agent": "AroiFamilyCookbook/1.0 (https://cloudflare.com)",
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return [];
    const data = await res.json();
    const pages = Object.values(data?.query?.pages || {});
    return pages
      .map((p) => p?.imageinfo?.[0]?.thumburl || p?.imageinfo?.[0]?.url)
      .filter((u) => u && !/\.(svg|tif|tiff|pdf)(\?|$)/i.test(u))
      .slice(0, 6);
  } catch {
    return [];
  }
}

async function callGeminiWithFallback({ apiKey, prompt, env }) {
  const primaryModel = (env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
  const thinkingLevel = (env.GEMINI_THINKING_LEVEL || "low").trim().toLowerCase();

  const modelQueue = [
    ...new Set([
      primaryModel,
      "gemini-3.5-flash-lite",
      "gemini-helium",
      "gemini-3.5-flash",
      "gemini-3.1-flash-lite",
      "gemini-2.5-flash",
    ]),
  ];

  let lastError = "";

  for (const currentModel of modelQueue) {
    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(currentModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const baseConfig = {
      temperature: 0.25,
      responseMimeType: "application/json",
    };

    const wantsThinking =
      thinkingLevel &&
      (currentModel.startsWith("gemini-helium") ||
        currentModel.startsWith("gemini-3") ||
        currentModel.startsWith("gemini-4"));

    const attemptConfigs = wantsThinking
      ? [{ ...baseConfig, thinkingConfig: { thinkingLevel } }, baseConfig]
      : [baseConfig];

    for (const generationConfig of attemptConfigs) {
      let gemRes;
      try {
        gemRes = await fetch(geminiUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig,
          }),
          signal: AbortSignal.timeout(25000),
        });
      } catch (err) {
        lastError = `${currentModel} (Timeout/Netzwerk): ${err.message}`;
        break; // Nächstes Modell probieren
      }

      if (gemRes.ok) {
        const gemData = await gemRes.json();
        return { gemData, usedModel: currentModel };
      }

      const errText = await gemRes.text();
      lastError = `${currentModel} (${gemRes.status}): ${errText.slice(0, 180)}`;

      // Bei 400 mit thinkingConfig nochmal ohne thinkingConfig probieren
      if (gemRes.status === 400 && generationConfig.thinkingConfig) {
        continue;
      }

      // Bei 404/429/500/503 nächstes Modell in der Liste probieren
      if ([404, 429, 500, 503].includes(gemRes.status)) {
        break;
      }

      // Bei echtem Auth-Fehler (401/403) direkt abbrechen
      if ([401, 403].includes(gemRes.status)) {
        throw new Error(lastError);
      }

      break;
    }
  }

  throw new Error(`Alle Gemini-Modelle aktuell ausgelastet oder nicht erreichbar (${lastError})`);
}

export async function onRequestPost(context) {
  const { request, env } = context;

  const pinCheck = checkPin(request, env);
  if (!pinCheck.ok) return pinCheck.response;

  const apiKey = (env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return jsonResponse(
      { error: "MISSING_GEMINI_KEY", message: "GEMINI_API_KEY fehlt in den Cloudflare-Umgebungsvariablen." },
      500
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "BAD_JSON", message: "Ungültige Anfrage." }, 400);
  }

  const rawInput = (body.input || "").trim();
  if (!rawInput) {
    return jsonResponse({ error: "EMPTY_INPUT", message: "Bitte einen Rezept-Link oder Rezept-Text einfügen." }, 400);
  }

  const urlOnlyMatch = rawInput.match(/^https?:\/\/\S+$/i);
  let sourceUrl = "";
  let extractedText = rawInput;
  let candidateImages = [];

  if (urlOnlyMatch) {
    sourceUrl = urlOnlyMatch[0];
    try {
      const pageRes = await fetch(sourceUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; AroiCookbookBot/1.0; +https://cloudflare.com)",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "de,en;q=0.9,th;q=0.8",
        },
        redirect: "follow",
        signal: AbortSignal.timeout(10000),
      });

      if (!pageRes.ok) {
        return jsonResponse(
          {
            error: "FETCH_BLOCKED",
            message: `Die Webseite konnte nicht direkt gelesen werden (HTTP ${pageRes.status}). Tipp: Markiere und kopiere einfach den Rezept-Text von der Seite und füge ihn hier ein!`,
          },
          422
        );
      }

      const html = await pageRes.text();
      const extracted = extractImagesAndJsonLd(html, sourceUrl);
      candidateImages = extracted.candidateImages;

      extractedText = extracted.jsonLdText
        ? `STRUCTURED RECIPE JSON-LD:\n${extracted.jsonLdText}\n\nPAGE EXCERPT:\n${extracted.cleanText.slice(0, 6000)}`
        : extracted.cleanText;

      if (extractedText.length < 80) {
        return jsonResponse(
          {
            error: "EMPTY_PAGE",
            message: "Auf dieser Seite wurde kein Rezept-Text gefunden. Kopiere am besten den Rezept-Text direkt hier rein.",
          },
          422
        );
      }
    } catch (err) {
      return jsonResponse(
        {
          error: "FETCH_ERROR",
          message: `Link konnte nicht geladen werden (${err.message}). Tipp: Rezept-Text einfach kopieren und einfügen!`,
        },
        422
      );
    }
  }

  const prompt = `Du bist der Redakteur für das Familien-Kochbuch "Aroi!".
Erstelle aus dem folgenden Rezept-Material ein vollständiges, sauber strukturiertes JSON-Rezept in DREI Sprachen:
- Deutsch ("de")
- Englisch ("en")
- Thailändisch ("th")

WICHTIGE REGELN FÜR DIE FAMILIE:
1. Zielgruppe sind eine Familie mit zwei Kindern (7 und 11 Jahre alt). Sie können schon gut mithelfen (Abwiegen, Rühren, Eier aufschlagen, Teig ausrollen, weiches Gemüse schneiden, Dekorieren), sollen aber klare, freundliche und motivierende Anleitungen bekommen – nicht babymäßig, sondern klar und kindgerecht.
2. Markiere JEDEN Schritt mit passenden "safety"-Tags aus dieser exakten Liste:
   - "kid": Diesen Schritt können Kinder (7–11 Jahre) gut selbst machen
   - "adult": Hier sollte Mama oder Papa dabei sein / helfen
   - "hot": Achtung heiß! (Backofen, Herd, Pfanne, Wok, kochendes Wasser)
   - "sharp": Vorsicht scharf! (Messer, Reibe, Schäler)
   - "appliance": Elektrogerät (Handrührgerät, Mixer, Pürierstab, Wasserkocher)
   Kombinationen sind ausdrücklich erwünscht, z. B. ["appliance", "kid"] oder ["hot", "adult"] oder ["sharp", "kid"].
3. Zutaten-Mengen:
   - "amount" MUSS eine Zahl (z. B. 225, 1.5, 0.25) oder null (z. B. bei "eine Prise" / "nach Geschmack") sein, damit der Portionsrechner sauber skalieren kann.
   - Rechne US-Cups nach Möglichkeit für "de" und "th" sinnvoll in Gramm/ml um (oder gib klare metrische Werte für alle an, damit die Zahl in allen Sprachen zur Einheit passt!).
4. Wenn ein Schritt eine konkrete Back-, Koch- oder Wartezeit in Minuten hat, trage diese Zahl in "timerMinutes" ein (sonst 0).
5. Wähle genau eine Kategorie aus: "baking", "main", "thai", "breakfast", "snacks".
6. Erzeuge ein kurzes, treffendes englisches Suchwort "imageSearchQuery" (2–4 Wörter, z. B. "chocolate chip cookies" oder "thai pad kra pao") für die automatische Fotosuche.

Antworte AUSSCHLIESSLICH mit validem JSON in exakt diesem Schema:
{
  "id": "kurzer-url-slug-auf-englisch",
  "category": "baking | main | thai | breakfast | snacks",
  "prepMinutes": 15,
  "cookMinutes": 20,
  "ovenTemp": "z.B. 180°C / 160°C Umluft oder leerer String",
  "servings": 4,
  "servingsUnit": { "de": "Portionen", "en": "servings", "th": "ที่" },
  "imageSearchQuery": "short english dish name",
  "title": { "de": "...", "en": "...", "th": "..." },
  "subtitle": { "de": "...", "en": "...", "th": "..." },
  "ingredients": [
    {
      "amount": 200,
      "unit": { "de": "g", "en": "g", "th": "กรัม" },
      "name": { "de": "...", "en": "...", "th": "..." }
    }
  ],
  "steps": [
    {
      "title": { "de": "...", "en": "...", "th": "..." },
      "text": { "de": "...", "en": "...", "th": "..." },
      "safety": ["kid"],
      "timerMinutes": 0
    }
  ]
}

REZEPT-MATERIAL:
${extractedText}`;

  try {
    const { gemData, usedModel } = await callGeminiWithFallback({ apiKey, prompt, env });
    const textOut = gemData?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const cleanedJson = textOut.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
    const parsed = JSON.parse(cleanedJson);

    const imageSearchQuery = (parsed.imageSearchQuery || parsed.title?.en || parsed.title?.de || "").trim();

    // Wenn kein Link-Bild vorhanden (z. B. bei kopiertem Text), automatisch Fotos suchen
    if (candidateImages.length === 0 && imageSearchQuery) {
      candidateImages = await searchWikimediaImages(imageSearchQuery);
    }

    const recipe = {
      id: `${(parsed.id || "recipe").toLowerCase().replace(/[^a-z0-9-]/g, "-")}-${Date.now().toString(36).slice(-4)}`,
      category: parsed.category || "main",
      image: candidateImages[0] || "",
      stepImages: [],
      prepMinutes: Number(parsed.prepMinutes) || 15,
      cookMinutes: Number(parsed.cookMinutes) || 15,
      ovenTemp: parsed.ovenTemp || "",
      servings: Number(parsed.servings) || 4,
      servingsUnit: parsed.servingsUnit || { de: "Portionen", en: "servings", th: "ที่" },
      sourceUrl,
      title: parsed.title || { de: "Neues Rezept", en: "New Recipe", th: "สูตรอาหารใหม่" },
      subtitle: parsed.subtitle || { de: "", en: "", th: "" },
      ingredients: Array.isArray(parsed.ingredients) ? parsed.ingredients : [],
      steps: Array.isArray(parsed.steps) ? parsed.steps : [],
    };

    return jsonResponse({
      ok: true,
      usedModel,
      recipe,
      candidateImages,
      imageSearchQuery,
    });
  } catch (err) {
    return jsonResponse(
      { error: "GEMINI_ERROR", message: `Rezept konnte nicht ausgewertet werden: ${err.message}` },
      502
    );
  }
}
