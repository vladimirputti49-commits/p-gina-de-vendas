// Validação da assinatura do webhook da Cakto.
// Documentação oficial: https://docs.cakto.com.br/conceitos/webhooks
// Headers: X-Cakto-Timestamp (Unix em segundos) e
//          X-Cakto-Signature: v1=<hmac-sha256 hex>
// Digest: HMAC-SHA256(secret, "{timestamp}.{corpo cru}") — corpo byte a byte,
// antes de qualquer parse. Tolerância recomendada: 5 minutos.

export const TOLERANCE_SECONDS = 5 * 60;

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyCaktoSignature(
  rawBody: Uint8Array,
  timestamp: string | null,
  signatureHeader: string | null,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!timestamp || !signatureHeader || !secret) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  if (Math.abs(nowSeconds - ts) > TOLERANCE_SECONDS) return false;

  // O header pode trazer mais de uma versão separada por vírgula numa transição.
  const v1 = signatureHeader
    .split(",")
    .map((part) => part.trim())
    .find((part) => part.startsWith("v1="));
  if (!v1) return false;

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const prefix = encoder.encode(`${timestamp}.`);
  const signed = new Uint8Array(prefix.length + rawBody.length);
  signed.set(prefix, 0);
  signed.set(rawBody, prefix.length);
  const digest = await crypto.subtle.sign("HMAC", key, signed);
  const hex = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return timingSafeEqual(v1, `v1=${hex}`);
}
