// Lógica pura de acesso e cálculos. Sem dependência de DOM ou Supabase,
// para poder ser testada em Node (tests/access.test.mjs) e usada no navegador.

export const TRIAL_DAYS = 3;
export const PRICE_BRL = 37;

export function trialEndsAt(trialStartedAt) {
  const start = new Date(trialStartedAt).getTime();
  if (!Number.isFinite(start)) return null;
  return new Date(start + TRIAL_DAYS * 24 * 60 * 60 * 1000);
}

/**
 * profile: { access_status: 'trial'|'paid'|'revoked', trial_started_at: string }
 * Retorna { state: 'paid'|'trial'|'expired'|'revoked'|'unknown', hasAccess,
 *           trialEndsAt, msLeft, daysLeft }
 */
export function getAccessState(profile, now = new Date()) {
  if (!profile) return { state: "unknown", hasAccess: false, trialEndsAt: null, msLeft: 0, daysLeft: 0 };
  if (profile.access_status === "paid") {
    return { state: "paid", hasAccess: true, trialEndsAt: null, msLeft: Infinity, daysLeft: Infinity };
  }
  if (profile.access_status === "revoked") {
    return { state: "revoked", hasAccess: false, trialEndsAt: null, msLeft: 0, daysLeft: 0 };
  }
  const end = trialEndsAt(profile.trial_started_at);
  if (!end) return { state: "unknown", hasAccess: false, trialEndsAt: null, msLeft: 0, daysLeft: 0 };
  const msLeft = end.getTime() - new Date(now).getTime();
  if (msLeft > 0) {
    return {
      state: "trial",
      hasAccess: true,
      trialEndsAt: end,
      msLeft,
      daysLeft: Math.ceil(msLeft / (24 * 60 * 60 * 1000)),
    };
  }
  return { state: "expired", hasAccess: false, trialEndsAt: end, msLeft: 0, daysLeft: 0 };
}

export function calcImc(weightKg, heightCm) {
  const h = heightCm / 100;
  if (!weightKg || !h) return null;
  return weightKg / (h * h);
}

export function imcLabel(imc) {
  if (imc == null) return "";
  if (imc < 18.5) return "abaixo do peso";
  if (imc < 25) return "faixa considerada saudável";
  if (imc < 30) return "sobrepeso";
  return "obesidade";
}

const ACTIVITY_FACTOR = { sedentario: 1.2, leve: 1.375, moderado: 1.55, alto: 1.725 };

/**
 * Metas diárias estimadas (não é prescrição médica/nutricional).
 * Usa ~30 kcal/kg ajustado por atividade e objetivo, proteína por kg.
 */
export function calcTargets({ weightKg, heightCm, goal, activity }) {
  const imc = calcImc(weightKg, heightCm);
  const factor = ACTIVITY_FACTOR[activity] ?? 1.375;
  // Base simples e transparente: manutenção aproximada por peso x atividade.
  let kcal = weightKg * 24 * factor;
  if (goal === "emagrecer") kcal *= 0.85;
  if (goal === "ganhar_massa") kcal *= 1.1;
  kcal = Math.round(kcal / 10) * 10;
  const proteinPerKg = goal === "emagrecer" ? 2.0 : goal === "ganhar_massa" ? 1.8 : 1.6;
  const protein = Math.round(weightKg * proteinPerKg);
  const fat = Math.round((kcal * 0.25) / 9);
  const carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4));
  const waterMl = Math.round(weightKg * 35);
  return { imc: imc ? Math.round(imc * 10) / 10 : null, imcLabel: imcLabel(imc), kcal, protein, carbs, fat, waterMl };
}

export function formatBRL(value) {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}
