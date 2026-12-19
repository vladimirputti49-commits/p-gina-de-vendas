// Testes locais: node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { getAccessState, trialEndsAt, calcImc, calcTargets, TRIAL_DAYS } from "../js/access.js";
import { EXERCISES, ROUTINES, FOODS, MOTIVATION } from "../js/data.js";
import { verifyCaktoSignature } from "../supabase/functions/cakto-webhook/verify.ts";

const start = "2026-12-18T12:00:00.000Z";
const trialProfile = { access_status: "trial", trial_started_at: start };

test("trial dura exatamente 3 dias a partir do cadastro", () => {
  assert.equal(TRIAL_DAYS, 3);
  assert.equal(trialEndsAt(start).toISOString(), "2026-12-21T12:00:00.000Z");
});

test("dentro do trial tem acesso e conta os dias restantes", () => {
  const s = getAccessState(trialProfile, new Date("2026-12-18T13:00:00Z"));
  assert.equal(s.state, "trial");
  assert.equal(s.hasAccess, true);
  assert.equal(s.daysLeft, 3);
  const last = getAccessState(trialProfile, new Date("2026-12-21T11:59:59Z"));
  assert.equal(last.hasAccess, true);
  assert.equal(last.daysLeft, 1);
});

test("no instante em que completam 3 dias, o acesso bloqueia", () => {
  const s = getAccessState(trialProfile, new Date("2026-12-21T12:00:00Z"));
  assert.equal(s.state, "expired");
  assert.equal(s.hasAccess, false);
  const later = getAccessState(trialProfile, new Date("2027-01-10T00:00:00Z"));
  assert.equal(later.hasAccess, false);
});

test("conta paga tem acesso vitalício, mesmo anos depois", () => {
  const s = getAccessState(
    { access_status: "paid", trial_started_at: start },
    new Date("2035-01-01T00:00:00Z"),
  );
  assert.equal(s.state, "paid");
  assert.equal(s.hasAccess, true);
});

test("reembolso/chargeback (revoked) bloqueia mesmo dentro do trial", () => {
  const s = getAccessState(
    { access_status: "revoked", trial_started_at: start },
    new Date("2026-12-19T12:00:00Z"),
  );
  assert.equal(s.state, "revoked");
  assert.equal(s.hasAccess, false);
});

test("perfil ausente ou data inválida não libera acesso", () => {
  assert.equal(getAccessState(null).hasAccess, false);
  assert.equal(getAccessState({ access_status: "trial", trial_started_at: "lixo" }).hasAccess, false);
});

test("IMC e metas são coerentes", () => {
  assert.ok(Math.abs(calcImc(72, 175) - 23.51) < 0.01);
  const t = calcTargets({ weightKg: 72, heightCm: 175, goal: "manter", activity: "leve" });
  assert.equal(t.imc, 23.5);
  assert.ok(t.kcal > 1800 && t.kcal < 3000, `kcal=${t.kcal}`);
  assert.ok(t.protein >= 100 && t.protein <= 160, `proteina=${t.protein}`);
  assert.ok(t.carbs > 0 && t.fat > 0 && t.waterMl === 2520);
  const cut = calcTargets({ weightKg: 72, heightCm: 175, goal: "emagrecer", activity: "leve" });
  const bulk = calcTargets({ weightKg: 72, heightCm: 175, goal: "ganhar_massa", activity: "leve" });
  assert.ok(cut.kcal < t.kcal && t.kcal < bulk.kcal);
});

test("biblioteca tem volume e rotinas só citam exercícios existentes", () => {
  assert.ok(EXERCISES.length >= 40, `exercicios=${EXERCISES.length}`);
  assert.ok(ROUTINES.length >= 15, `rotinas=${ROUTINES.length}`);
  assert.ok(FOODS.length >= 50, `alimentos=${FOODS.length}`);
  assert.ok(MOTIVATION.length >= 10);
  const names = new Set(EXERCISES.map((e) => e.name));
  for (const r of ROUTINES) {
    for (const n of r.exercises) assert.ok(names.has(n), `rotina ${r.name} cita exercício inexistente: ${n}`);
  }
  for (const f of FOODS) assert.ok(f.kcal >= 0 && f.protein >= 0 && f.carbs >= 0 && f.fat >= 0, f.name);
});

test("assinatura HMAC da Cakto: válida passa, adulterada/expirada falha", async () => {
  const secret = "segredo-de-teste";
  const body = new TextEncoder().encode(JSON.stringify({ event: "purchase_approved", data: { id: "pedido-1" } }));
  const ts = "1797642000";
  const now = Number(ts);
  const hex = createHmac("sha256", secret).update(`${ts}.`).update(body).digest("hex");
  assert.equal(await verifyCaktoSignature(body, ts, `v1=${hex}`, secret, now), true);
  // corpo adulterado
  const tampered = new TextEncoder().encode(JSON.stringify({ event: "purchase_approved", data: { id: "pedido-2" } }));
  assert.equal(await verifyCaktoSignature(tampered, ts, `v1=${hex}`, secret, now), false);
  // segredo errado
  assert.equal(await verifyCaktoSignature(body, ts, `v1=${hex}`, "outro-segredo", now), false);
  // timestamp fora da tolerância de 5 minutos (replay)
  assert.equal(await verifyCaktoSignature(body, ts, `v1=${hex}`, secret, now + 301), false);
  // sem headers
  assert.equal(await verifyCaktoSignature(body, null, null, secret, now), false);
  // header com outra versão junto (transição v1+v2)
  assert.equal(await verifyCaktoSignature(body, ts, `v2=abc, v1=${hex}`, secret, now), true);
});
