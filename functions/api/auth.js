import { clearPinCookie, jsonResponse, verifyPinStatus } from "./_helpers.js";

export async function onRequestPost(context) {
  const { request, env } = context;

  let bodyPin = "";
  try {
    const body = await request.json();
    bodyPin = (body?.pin || "").toString().trim();
  } catch {
    // allow header-only pin check
  }

  const status = verifyPinStatus(request, env, bodyPin);
  if (!status.authenticated) {
    return jsonResponse(
      { ok: false, error: "PIN_INVALID", message: "Die PIN stimmt leider nicht." },
      401
    );
  }

  return jsonResponse(
    { ok: true, pinProtected: status.pinProtected, authenticated: true },
    200,
    status.setCookie ? { "Set-Cookie": status.setCookie } : {}
  );
}

export async function onRequestDelete(context) {
  const { request } = context;
  return jsonResponse(
    { ok: true, authenticated: false },
    200,
    { "Set-Cookie": clearPinCookie(request) }
  );
}
