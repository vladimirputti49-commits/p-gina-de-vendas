// Edge Function: webhook da Cakto -> libera/revoga acesso vitalício por e-mail.
// Eventos tratados: purchase_approved (libera), refund e chargeback (revoga).
// Só o produto principal (CAKTO_MAIN_PRODUCT_ID) mexe no acesso do app;
// order bumps têm entrega própria e são ignorados aqui.
//
// Secrets necessários (supabase secrets set ...):
//   CAKTO_WEBHOOK_SECRET   secret gerado ao criar o webhook na Cakto
//   CAKTO_MAIN_PRODUCT_ID  id do produto principal "Aplicativo de Calistenia e Nutrição"
// SUPABASE_URL e a chave service role são injetados pelo Supabase.
//
// Contrato do payload: https://docs.cakto.com.br/conceitos/webhooks
// - corpo { secret, event, data }; data pode ser objeto (V1) ou lista (V2)
// - data.id = id do pedido (deduplicação), data.customer.email, data.product.id,
//   data.offer_type ('main' | 'orderbump' | ...), datas paidAt/refundedAt/chargedbackAt

import { createClient } from "npm:@supabase/supabase-js@2";
import { verifyCaktoSignature } from "./verify.ts";

function serviceRoleKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  try {
    const map = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    return map.default ?? "";
  } catch {
    return "";
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type Order = Record<string, any>;

function occurredAt(event: string, order: Order): string {
  const raw =
    (event === "purchase_approved" && order.paidAt) ||
    (event === "refund" && order.refundedAt) ||
    (event === "chargeback" && order.chargedbackAt) ||
    order.createdAt ||
    new Date().toISOString();
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const secret = Deno.env.get("CAKTO_WEBHOOK_SECRET") ?? "";
  const mainProductId = Deno.env.get("CAKTO_MAIN_PRODUCT_ID") ?? "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = serviceRoleKey();
  if (!secret || !mainProductId || !supabaseUrl || !serviceKey) {
    // Configuração incompleta: não processa nada. Resposta não-2xx não é
    // reenviada automaticamente pela Cakto; corrija e reenvie pelo painel.
    console.error("cakto-webhook: secrets/configuração faltando");
    return json({ error: "not_configured" }, 500);
  }

  const rawBody = new Uint8Array(await req.arrayBuffer());
  const valid = await verifyCaktoSignature(
    rawBody,
    req.headers.get("x-cakto-timestamp"),
    req.headers.get("x-cakto-signature"),
    secret,
  );
  if (!valid) return json({ error: "invalid_signature" }, 401);

  let payload: { event?: string; data?: Order | Order[] };
  try {
    payload = JSON.parse(new TextDecoder().decode(rawBody));
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const event = payload.event ?? "";
  if (!["purchase_approved", "refund", "chargeback"].includes(event)) {
    return json({ ok: true, ignored: event || "unknown" });
  }

  const orders: Order[] = Array.isArray(payload.data)
    ? payload.data
    : payload.data
      ? [payload.data]
      : [];

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const results: Record<string, string> = {};

  for (const order of orders) {
    const orderId = String(order.id ?? "");
    const email = String(order.customer?.email ?? "").trim().toLowerCase();
    const productId = String(order.product?.id ?? "");
    if (!orderId || !email) {
      results[orderId || "?"] = "missing_order_or_email";
      continue;
    }
    if (productId !== mainProductId) {
      // Order bump ou outro produto: não altera o acesso do app.
      results[orderId] = "ignored_other_product";
      continue;
    }

    const at = occurredAt(event, order);

    // Idempotência por pedido + evento + instante do fato.
    const { error: insertError } = await supabase.from("webhook_events").insert({
      cakto_order_id: orderId,
      event,
      occurred_at: at,
      email,
      product_id: productId,
      offer_type: order.offer_type ?? null,
      // Só o necessário para auditoria: sem documento, telefone ou endereço.
      raw: {
        id: orderId,
        refId: order.refId ?? null,
        status: order.status ?? null,
        offer_type: order.offer_type ?? null,
        product: order.product ?? null,
        offer: order.offer ?? null,
        currency: order.currency ?? null,
        amount: order.amount ?? null,
        baseAmount: order.baseAmount ?? null,
        paidAt: order.paidAt ?? null,
        refundedAt: order.refundedAt ?? null,
        chargedbackAt: order.chargedbackAt ?? null,
        createdAt: order.createdAt ?? null,
      },
    });
    if (insertError) {
      if (insertError.code === "23505") {
        results[orderId] = "duplicate";
        continue;
      }
      console.error("cakto-webhook: erro ao registrar evento", insertError.message);
      return json({ error: "db_error" }, 500);
    }

    let status = event === "purchase_approved" ? "paid" : "revoked";

    if (status === "revoked") {
      // Se o mesmo e-mail tem outra compra do produto principal aprovada e
      // sem reembolso/chargeback, o acesso continua valendo por ela.
      const { data: approved } = await supabase
        .from("webhook_events")
        .select("cakto_order_id")
        .eq("email", email)
        .eq("product_id", productId)
        .eq("event", "purchase_approved");
      const otherOrderIds = [...new Set((approved ?? []).map((r) => r.cakto_order_id))]
        .filter((id) => id !== orderId);
      if (otherOrderIds.length) {
        const { data: revoked } = await supabase
          .from("webhook_events")
          .select("cakto_order_id")
          .in("cakto_order_id", otherOrderIds)
          .in("event", ["refund", "chargeback"]);
        const revokedIds = new Set((revoked ?? []).map((r) => r.cakto_order_id));
        if (otherOrderIds.some((id) => !revokedIds.has(id))) status = "paid";
      }
    }

    const { error: entitlementError } = await supabase
      .from("entitlements")
      .upsert(
        {
          email,
          status,
          cakto_order_id: orderId,
          cakto_product_id: productId,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "email" },
      );
    if (entitlementError) {
      console.error("cakto-webhook: erro em entitlements", entitlementError.message);
      return json({ error: "db_error" }, 500);
    }

    // Se já existe conta com esse e-mail, atualiza o perfil na hora.
    // Se não existe, o trigger de cadastro lê entitlements e já nasce pago.
    const profileUpdate: Record<string, unknown> = { access_status: status };
    if (event === "purchase_approved") {
      profileUpdate.cakto_order_id = orderId;
      profileUpdate.paid_at = at;
    }
    const { error: profileError } = await supabase
      .from("profiles")
      .update(profileUpdate)
      .eq("email", email);
    if (profileError) {
      console.error("cakto-webhook: erro em profiles", profileError.message);
      return json({ error: "db_error" }, 500);
    }

    results[orderId] = status;
  }

  return json({ ok: true, event, results });
});
