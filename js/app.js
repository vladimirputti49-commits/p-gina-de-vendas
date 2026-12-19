import { getAccessState, calcTargets, formatBRL, PRICE_BRL } from "./access.js";
import { EXERCISES, ROUTINES, FOODS, MOTIVATION, MEAL_IDEAS } from "./data.js";

const config = window.APP_CONFIG || {};
const configured = Boolean(config.supabaseUrl && config.supabaseAnonKey);
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const LEVEL_LABEL = { iniciante: "Iniciante", intermediario: "Intermediário", avancado: "Avançado" };
const GOAL_LABEL = { emagrecer: "Emagrecer", manter: "Manter e ganhar força", ganhar_massa: "Ganhar massa" };

let supabase = null;
let user = null;          // { id, email }
let profile = null;       // linha de profiles (ou objeto demo)
let diary = [];           // refeições de hoje
let workouts = [];        // treinos concluídos
let weights = [];         // pesagens
let routineLevel = "todos";
let exerciseQuery = "";
let foodQuery = "";

/* ---------------- Modo demonstração local ----------------
   Sem Supabase configurado, tudo fica no localStorage deste navegador.
   Isto NÃO é um paywall seguro: qualquer pessoa pode apagar os dados
   e recomeçar o teste. Serve só para testar a interface localmente. */
const DEMO_KEY = "cali_demo_v1";
function demoLoad() {
  try { return JSON.parse(localStorage.getItem(DEMO_KEY)) || null; } catch { return null; }
}
function demoSave(state) { localStorage.setItem(DEMO_KEY, JSON.stringify(state)); }
function demoState() {
  return demoLoad() || { user: null, profile: null, diary: [], workouts: [], weights: [] };
}

/* ---------------- Inicialização ---------------- */
async function init() {
  if (!configured) {
    const banner = $("#demo-banner");
    banner.textContent = "Modo de demonstração local: o Supabase ainda não foi configurado, os dados ficam só neste navegador e o paywall não é seguro nesta versão.";
    banner.classList.remove("hidden");
    const s = demoState();
    user = s.user; profile = s.profile; diary = s.diary; workouts = s.workouts; weights = s.weights;
    route();
    return;
  }
  const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
  supabase = createClient(config.supabaseUrl, config.supabaseAnonKey);
  const { data } = await supabase.auth.getSession();
  await handleSession(data.session);
  supabase.auth.onAuthStateChange(async (_event, session) => { await handleSession(session); });
}

async function handleSession(session) {
  if (!session?.user) { user = null; profile = null; route(); return; }
  user = { id: session.user.id, email: session.user.email };
  await loadRemote();
  route();
}

async function loadRemote() {
  // O trigger handle_new_user cria o perfil no cadastro; pode levar um instante.
  for (let i = 0; i < 5; i++) {
    const { data } = await supabase.from("profiles").select("*").eq("id", user.id).maybeSingle();
    if (data) { profile = data; break; }
    await new Promise((r) => setTimeout(r, 600));
  }
  const [meals, logs, ws] = await Promise.all([
    supabase.from("meal_logs").select("*").eq("log_date", todayStr()).order("created_at"),
    supabase.from("workout_logs").select("*").order("log_date", { ascending: false }).limit(200),
    supabase.from("weight_logs").select("*").order("log_date", { ascending: false }).limit(100),
  ]);
  diary = (meals.data || []).map((m) => ({ id: m.id, date: m.log_date, food: m.food_name, grams: m.grams, kcal: m.kcal, protein: m.protein_g, carbs: m.carbs_g, fat: m.fat_g }));
  workouts = (logs.data || []).map((w) => ({ id: w.id, date: w.log_date, routine: w.routine_name }));
  weights = (ws.data || []).map((w) => ({ id: w.id, date: w.log_date, weightKg: Number(w.weight_kg) }));
}

function persistDemo() {
  if (configured) return;
  demoSave({ user, profile, diary, workouts, weights });
}

/* ---------------- Roteamento de telas ---------------- */
function show(id) {
  for (const v of ["#auth-view", "#onboarding-view", "#paywall-view", "#main-view", "#tabs"]) {
    $(v).classList.toggle("hidden", v !== id && !(id === "#main-view" && v === "#tabs"));
  }
}

function route() {
  $("#account-email").textContent = user ? user.email : "";
  if (!user) { $("#status-banner").classList.add("hidden"); show("#auth-view"); return; }
  if (!profile) {
    $("#status-banner").textContent = "Sua conta foi criada, mas o perfil ainda não apareceu. Aguarde alguns segundos e recarregue a página.";
    $("#status-banner").classList.remove("hidden");
    show("#auth-view");
    return;
  }
  const access = getAccessState(profile);
  if (!access.hasAccess) { renderPaywall(access); show("#paywall-view"); return; }
  if (!profile.height_cm || !profile.weight_kg) { show("#onboarding-view"); return; }
  show("#main-view");
  renderAll();
  updateStatusBanner(access);
}

function updateStatusBanner(access) {
  const banner = $("#status-banner");
  if (access.state === "trial") {
    banner.innerHTML = `Teste grátis: ${access.daysLeft} ${access.daysLeft === 1 ? "dia restante" : "dias restantes"}. Depois, continue com acesso vitalício por ${formatBRL(PRICE_BRL)} em pagamento único.` +
      (config.caktoCheckoutUrl
        ? ` <a href="${esc(config.caktoCheckoutUrl)}" target="_blank" rel="noopener noreferrer">Quero liberar o acesso vitalício agora</a>`
        : "");
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }
}

function renderPaywall(access) {
  $("#paywall-text").textContent = access.state === "revoked"
    ? "Seu acesso foi revogado após reembolso ou chargeback da compra. Seus dados continuam salvos. Para voltar a usar, faça uma nova compra."
    : "Os 3 dias de teste grátis acabaram. Seus dados continuam salvos na sua conta.";
  const area = $("#checkout-area");
  if (config.caktoCheckoutUrl) {
    area.innerHTML = `<a class="btn" href="${esc(config.caktoCheckoutUrl)}" target="_blank" rel="noopener noreferrer">Pagar ${formatBRL(PRICE_BRL)} e liberar acesso vitalício</a>`;
  } else {
    area.innerHTML = `<button class="btn" disabled>Checkout ainda não configurado</button>
      <p class="small muted">O link de pagamento da Cakto ainda não foi ligado nesta versão. Nenhuma cobrança é feita aqui.</p>`;
  }
  if (!configured) {
    area.innerHTML += `<p class="small"><button class="btn secondary" id="demo-pay" type="button">Demonstração: simular pagamento aprovado</button></p>`;
    $("#demo-pay")?.addEventListener("click", () => {
      profile.access_status = "paid"; profile.paid_at = new Date().toISOString();
      persistDemo(); route();
    });
  }
  area.innerHTML += `<p class="small"><button class="btn secondary" id="btn-logout-paywall" type="button">Sair da conta</button></p>`;
  $("#btn-logout-paywall")?.addEventListener("click", logout);
}

/* ---------------- Autenticação ---------------- */
function authError(msg) { $("#auth-error").textContent = msg || ""; }

$("#btn-signup").addEventListener("click", async (e) => { e.preventDefault(); await signUp(); });
$("#btn-login").addEventListener("click", async () => { await signIn(); });
$("#auth-form").addEventListener("submit", async (e) => { e.preventDefault(); await signUp(); });
$("#btn-reset").addEventListener("click", async () => {
  const email = $("#auth-email").value.trim();
  if (!email) { authError("Informe seu e-mail para receber o link de redefinição."); return; }
  if (!configured) { authError("No modo demonstração não há e-mail de recuperação."); return; }
  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: location.href });
  authError(error ? "Não foi possível enviar o e-mail de redefinição." : "Se o e-mail tiver conta, o link de redefinição foi enviado.");
});

async function signUp() {
  const email = $("#auth-email").value.trim().toLowerCase();
  const password = $("#auth-password").value;
  if (!email || password.length < 6) { authError("Informe um e-mail válido e uma senha com pelo menos 6 caracteres."); return; }
  authError("");
  if (!configured) {
    user = { id: "demo", email };
    profile = { email, height_cm: null, weight_kg: null, goal: "manter", level: "iniciante", activity: "leve",
      access_status: "trial", trial_started_at: new Date().toISOString() };
    diary = []; workouts = []; weights = [];
    persistDemo(); route(); return;
  }
  const { data, error } = await supabase.auth.signUp({ email, password });
  if (error) { authError(traduzErro(error.message)); return; }
  if (!data.session) {
    authError("Conta criada. Confirme seu e-mail pelo link enviado e depois entre. Atenção: o teste de 3 dias começa no cadastro.");
  }
}

async function signIn() {
  const email = $("#auth-email").value.trim().toLowerCase();
  const password = $("#auth-password").value;
  if (!email || !password) { authError("Informe e-mail e senha."); return; }
  authError("");
  if (!configured) {
    const s = demoState();
    if (s.user?.email === email) {
      user = s.user; profile = s.profile; diary = s.diary; workouts = s.workouts; weights = s.weights;
      route();
    } else {
      authError("Nenhuma conta de demonstração com esse e-mail neste navegador. Crie a conta primeiro.");
    }
    return;
  }
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) authError(traduzErro(error.message));
}

async function logout() {
  if (configured) await supabase.auth.signOut();
  else { const s = demoState(); s.user = null; demoSave(s); }
  user = null; profile = null;
  route();
}

function traduzErro(msg = "") {
  if (/invalid login/i.test(msg)) return "E-mail ou senha incorretos.";
  if (/already registered/i.test(msg)) return "Este e-mail já tem conta. Use “Já tenho conta, entrar”.";
  if (/email not confirmed/i.test(msg)) return "Confirme seu e-mail pelo link enviado antes de entrar.";
  return "Algo deu errado. Confira os dados e tente de novo.";
}

$("#btn-refresh-access").addEventListener("click", async () => {
  if (configured && user) await loadRemote();
  route();
});

/* ---------------- Onboarding ---------------- */
$("#onboarding-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const height = parseFloat($("#ob-height").value.replace(",", "."));
  const weight = parseFloat($("#ob-weight").value.replace(",", "."));
  const err = $("#onboarding-error");
  if (!(height >= 100 && height <= 250) || !(weight >= 30 && weight <= 350)) {
    err.textContent = "Confira altura (100 a 250 cm) e peso (30 a 350 kg).";
    return;
  }
  err.textContent = "";
  const fields = {
    height_cm: height, weight_kg: weight,
    goal: $("#ob-goal").value, level: $("#ob-level").value, activity: $("#ob-activity").value,
  };
  if (configured) {
    const { data, error } = await supabase.from("profiles").update(fields).eq("id", user.id).select().single();
    if (error) { err.textContent = "Não foi possível salvar. Tente de novo."; return; }
    profile = data;
    await supabase.from("weight_logs").insert({ user_id: user.id, weight_kg: weight, log_date: todayStr() });
    await loadRemote();
  } else {
    Object.assign(profile, fields);
    weights.unshift({ id: crypto.randomUUID(), date: todayStr(), weightKg: weight });
    persistDemo();
  }
  route();
});

/* ---------------- Abas ---------------- */
$("#tabs").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-tab]");
  if (!btn) return;
  for (const b of $("#tabs").querySelectorAll("button")) b.setAttribute("aria-selected", String(b === btn));
  for (const p of document.querySelectorAll(".tab-panel")) p.classList.add("hidden");
  $(`#tab-${btn.dataset.tab}`).classList.remove("hidden");
});

function targets() {
  return calcTargets({ weightKg: Number(profile.weight_kg), heightCm: Number(profile.height_cm), goal: profile.goal, activity: profile.activity });
}
function diaryTotals() {
  return diary.reduce((a, m) => ({
    kcal: a.kcal + Number(m.kcal), protein: a.protein + Number(m.protein),
    carbs: a.carbs + Number(m.carbs), fat: a.fat + Number(m.fat),
  }), { kcal: 0, protein: 0, carbs: 0, fat: 0 });
}
function motivationOfDay() {
  const now = new Date();
  const day = Math.floor((now - new Date(now.getFullYear(), 0, 0)) / 86400000);
  return MOTIVATION[day % MOTIVATION.length];
}
function suggestedRoutine() {
  const list = ROUTINES.filter((r) => r.level === profile.level);
  const pool = list.length ? list : ROUTINES;
  const day = Math.floor(Date.now() / 86400000);
  return pool[day % pool.length];
}

function renderAll() {
  renderHoje(); renderTreinos(); renderNutricao(); renderProgresso(); renderConta();
}

function renderHoje() {
  const t = targets();
  const tot = diaryTotals();
  const routine = suggestedRoutine();
  const pct = Math.min(100, Math.round((tot.kcal / t.kcal) * 100));
  $("#tab-hoje").innerHTML = `
    <h2>Hoje</h2>
    <div class="card"><p style="margin:0"><strong>Motivação do dia:</strong> ${esc(motivationOfDay())}</p></div>
    <div class="stat-grid">
      <div class="stat"><span class="muted small">IMC</span><b>${t.imc ?? "—"}</b><span class="small muted">${esc(t.imcLabel)}</span></div>
      <div class="stat"><span class="muted small">Meta de calorias</span><b>${t.kcal} kcal</b><span class="small muted">estimativa diária</span></div>
      <div class="stat"><span class="muted small">Proteína</span><b>${t.protein} g</b><span class="small muted">meta diária</span></div>
      <div class="stat"><span class="muted small">Água</span><b>${(t.waterMl / 1000).toFixed(1).replace(".", ",")} L</b><span class="small muted">referência diária</span></div>
    </div>
    <div class="card">
      <h3>Treino sugerido: ${esc(routine.name)}</h3>
      <p class="muted">${esc(LEVEL_LABEL[routine.level])} · ${esc(routine.focus)} · cerca de ${routine.minutes} min</p>
      <ul class="clean">${routine.exercises.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>
      <button class="btn" data-complete="${esc(routine.name)}" type="button">Marcar treino como concluído</button>
    </div>
    <div class="card" style="margin-top:18px">
      <h3>Alimentação de hoje</h3>
      <p>${Math.round(tot.kcal)} de ${t.kcal} kcal · Proteína ${Math.round(tot.protein)} de ${t.protein} g</p>
      <div class="progressbar" aria-label="Progresso de calorias"><i style="width:${pct}%"></i></div>
      <p class="small muted">Metas são estimativas gerais a partir do seu perfil, não prescrição médica ou nutricional.</p>
    </div>`;
  bindCompleteButtons($("#tab-hoje"));
}

function bindCompleteButtons(root) {
  root.querySelectorAll("[data-complete]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      await logWorkout(btn.dataset.complete);
      btn.textContent = "Treino registrado ✓";
      renderProgresso();
    });
  });
}

async function logWorkout(routineName) {
  const entry = { id: crypto.randomUUID(), date: todayStr(), routine: routineName };
  if (configured) {
    const { data, error } = await supabase.from("workout_logs")
      .insert({ user_id: user.id, routine_name: routineName, log_date: todayStr() }).select().single();
    if (!error && data) entry.id = data.id;
  }
  workouts.unshift(entry);
  persistDemo();
}

function renderTreinos() {
  $("#tab-treinos").innerHTML = `
    <h2>Treinos de calistenia</h2>
    <p class="muted">${ROUTINES.length} rotinas prontas e ${EXERCISES.length} exercícios explicados. Aqueça antes e pare se sentir dor aguda.</p>
    <div class="chips" role="group" aria-label="Filtrar por nível">
      ${["todos", "iniciante", "intermediario", "avancado"].map((l) =>
        `<button class="chip" type="button" data-level="${l}" aria-pressed="${routineLevel === l}">${l === "todos" ? "Todos" : LEVEL_LABEL[l]}</button>`).join("")}
    </div>
    <div id="routine-list" class="grid"></div>
    <h2 style="margin-top:40px">Biblioteca de exercícios</h2>
    <label for="exercise-search">Buscar exercício</label>
    <input id="exercise-search" type="search" placeholder="Ex.: barra, flexão, prancha" value="${esc(exerciseQuery)}">
    <div id="exercise-list" style="margin-top:8px"></div>`;
  $("#tab-treinos").querySelectorAll("[data-level]").forEach((chip) => {
    chip.addEventListener("click", () => { routineLevel = chip.dataset.level; renderTreinos(); });
  });
  $("#exercise-search").addEventListener("input", (e) => { exerciseQuery = e.target.value; updateExerciseList(); });
  updateRoutineList();
  updateExerciseList();
}

function updateRoutineList() {
  const byName = Object.fromEntries(EXERCISES.map((e) => [e.name, e]));
  const list = ROUTINES.filter((r) => routineLevel === "todos" || r.level === routineLevel);
  $("#routine-list").innerHTML = list.map((r) => `
    <details class="card">
      <summary>${esc(r.name)} <span class="tag">${esc(LEVEL_LABEL[r.level])}</span>
        <span class="muted small"> · ${esc(r.focus)} · ${r.minutes} min</span></summary>
      ${r.exercises.map((n) => {
        const e = byName[n];
        return `<div class="list-item"><div><strong>${esc(n)}</strong>
          <div class="muted small">${e ? esc(e.how) : ""}</div></div>
          <span class="tag">${e ? esc(e.dose) : ""}</span></div>`;
      }).join("")}
      <p><button class="btn" data-complete="${esc(r.name)}" type="button">Concluir este treino</button></p>
    </details>`).join("") || `<p class="muted">Nenhuma rotina neste nível.</p>`;
  bindCompleteButtons($("#routine-list"));
}

function updateExerciseList() {
  const q = exerciseQuery.trim().toLowerCase();
  const list = EXERCISES.filter((e) => !q || `${e.name} ${e.group}`.toLowerCase().includes(q));
  $("#exercise-list").innerHTML = list.map((e) => `
    <div class="list-item"><div><strong>${esc(e.name)}</strong>
      <span class="tag">${esc(LEVEL_LABEL[e.level])}</span>
      <div class="muted small">${esc(e.group)} — ${esc(e.how)}</div></div>
      <span class="tag">${esc(e.dose)}</span></div>`).join("")
    || `<p class="muted">Nenhum exercício encontrado.</p>`;
}

function renderNutricao() {
  $("#tab-nutricao").innerHTML = `
    <h2>Nutrição</h2>
    <div id="diary-summary"></div>
    <label for="food-search">Buscar alimento</label>
    <input id="food-search" type="search" placeholder="Ex.: frango, arroz, banana" value="${esc(foodQuery)}">
    <p class="small muted">Valores aproximados por 100 g. Informe a quantidade em gramas e adicione ao diário de hoje.</p>
    <div id="food-list"></div>
    <h2 style="margin-top:40px">Ideias de refeições</h2>
    <div class="grid c2">
      ${MEAL_IDEAS.map((m) => `<article class="card"><h3>${esc(m.name)}</h3><p class="muted">${esc(m.items)}</p></article>`).join("")}
    </div>`;
  $("#food-search").addEventListener("input", (e) => { foodQuery = e.target.value; updateFoodList(); });
  updateDiarySummary();
  updateFoodList();
}

function updateDiarySummary() {
  const t = targets();
  const tot = diaryTotals();
  $("#diary-summary").innerHTML = `
    <div class="card">
      <h3>Diário de hoje</h3>
      <p><strong>${Math.round(tot.kcal)}</strong> de ${t.kcal} kcal ·
         Proteína <strong>${Math.round(tot.protein)}</strong> de ${t.protein} g ·
         Carboidrato <strong>${Math.round(tot.carbs)}</strong> de ${t.carbs} g ·
         Gordura <strong>${Math.round(tot.fat)}</strong> de ${t.fat} g</p>
      ${diary.length ? diary.map((m) => `
        <div class="list-item"><div><strong>${esc(m.food)}</strong>
          <div class="muted small">${m.grams} g · ${Math.round(m.kcal)} kcal · ${Math.round(m.protein)} g de proteína</div></div>
          <button class="chip" type="button" data-del-meal="${esc(m.id)}">Remover</button></div>`).join("")
        : `<p class="muted">Nada registrado hoje ainda.</p>`}
    </div>`;
  $("#diary-summary").querySelectorAll("[data-del-meal]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.delMeal;
      if (configured) await supabase.from("meal_logs").delete().eq("id", id);
      diary = diary.filter((m) => String(m.id) !== String(id));
      persistDemo();
      updateDiarySummary(); renderHoje();
    });
  });
}

function updateFoodList() {
  const q = foodQuery.trim().toLowerCase();
  const list = FOODS.map((f, i) => ({ ...f, i })).filter((f) => !q || `${f.name} ${f.category}`.toLowerCase().includes(q));
  $("#food-list").innerHTML = list.map((f) => `
    <div class="list-item">
      <div><strong>${esc(f.name)}</strong> <span class="tag">${esc(f.category)}</span>
        <div class="muted small">100 g: ${f.kcal} kcal · P ${f.protein} g · C ${f.carbs} g · G ${f.fat} g</div></div>
      <div style="display:flex;gap:8px;align-items:center">
        <input type="number" min="1" max="2000" value="100" style="width:92px" aria-label="Gramas de ${esc(f.name)}" id="grams-${f.i}">
        <button class="chip" type="button" data-add-food="${f.i}">Adicionar</button>
      </div>
    </div>`).join("") || `<p class="muted">Nenhum alimento encontrado.</p>`;
  $("#food-list").querySelectorAll("[data-add-food]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const f = FOODS[Number(btn.dataset.addFood)];
      const grams = Math.max(1, Number($(`#grams-${btn.dataset.addFood}`).value) || 100);
      const k = grams / 100;
      const entry = { id: crypto.randomUUID(), date: todayStr(), food: f.name, grams,
        kcal: f.kcal * k, protein: f.protein * k, carbs: f.carbs * k, fat: f.fat * k };
      if (configured) {
        const { data, error } = await supabase.from("meal_logs").insert({
          user_id: user.id, log_date: todayStr(), food_name: f.name, grams,
          kcal: entry.kcal, protein_g: entry.protein, carbs_g: entry.carbs, fat_g: entry.fat,
        }).select().single();
        if (!error && data) entry.id = data.id;
      }
      diary.push(entry);
      persistDemo();
      updateDiarySummary(); renderHoje();
    });
  });
}

function streakDays() {
  const days = new Set(workouts.map((w) => w.date));
  let streak = 0;
  const d = new Date();
  if (!days.has(todayStr())) d.setDate(d.getDate() - 1);
  while (true) {
    const s = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if (!days.has(s)) break;
    streak++; d.setDate(d.getDate() - 1);
  }
  return streak;
}

function renderProgresso() {
  const t = targets();
  $("#tab-progresso").innerHTML = `
    <h2>Progresso</h2>
    <div class="stat-grid">
      <div class="stat"><span class="muted small">Peso atual</span><b>${Number(profile.weight_kg).toLocaleString("pt-BR")} kg</b></div>
      <div class="stat"><span class="muted small">IMC</span><b>${t.imc ?? "—"}</b><span class="small muted">${esc(t.imcLabel)}</span></div>
      <div class="stat"><span class="muted small">Treinos registrados</span><b>${workouts.length}</b></div>
      <div class="stat"><span class="muted small">Sequência</span><b>${streakDays()} ${streakDays() === 1 ? "dia" : "dias"}</b></div>
    </div>
    <form id="weight-form" class="card">
      <h3>Registrar pesagem</h3>
      <label for="new-weight">Peso de hoje (kg)</label>
      <input id="new-weight" type="number" inputmode="decimal" min="30" max="350" step="0.1" required>
      <p><button class="btn" type="submit">Salvar pesagem</button></p>
    </form>
    <div class="card" style="margin-top:18px">
      <h3>Histórico de peso</h3>
      ${weights.length ? weights.map((w) => `<div class="list-item"><span>${esc(w.date.split("-").reverse().join("/"))}</span><strong>${Number(w.weightKg).toLocaleString("pt-BR")} kg</strong></div>`).join("") : `<p class="muted">Sem pesagens registradas.</p>`}
    </div>
    <div class="card" style="margin-top:18px">
      <h3>Últimos treinos</h3>
      ${workouts.length ? workouts.slice(0, 15).map((w) => `<div class="list-item"><span>${esc(w.routine)}</span><span class="muted">${esc(w.date.split("-").reverse().join("/"))}</span></div>`).join("") : `<p class="muted">Nenhum treino registrado ainda.</p>`}
    </div>`;
  $("#weight-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const weight = parseFloat($("#new-weight").value.replace(",", "."));
    if (!(weight >= 30 && weight <= 350)) return;
    if (configured) {
      await supabase.from("weight_logs").insert({ user_id: user.id, weight_kg: weight, log_date: todayStr() });
      const { data } = await supabase.from("profiles").update({ weight_kg: weight }).eq("id", user.id).select().single();
      if (data) profile = data;
      await loadRemote();
    } else {
      profile.weight_kg = weight;
      weights.unshift({ id: crypto.randomUUID(), date: todayStr(), weightKg: weight });
      persistDemo();
    }
    renderAll();
  });
}

function renderConta() {
  const access = getAccessState(profile);
  const statusText = access.state === "paid"
    ? "Acesso vitalício liberado."
    : access.state === "trial"
      ? `Teste grátis: ${access.daysLeft} ${access.daysLeft === 1 ? "dia restante" : "dias restantes"} (termina em ${access.trialEndsAt.toLocaleDateString("pt-BR")}).`
      : "Sem acesso ativo.";
  $("#tab-conta").innerHTML = `
    <h2>Conta</h2>
    <div class="card">
      <p><strong>E-mail:</strong> ${esc(user.email)}</p>
      <p><strong>Status:</strong> ${esc(statusText)}</p>
      <p><strong>Perfil:</strong> ${Number(profile.height_cm)} cm · ${Number(profile.weight_kg).toLocaleString("pt-BR")} kg ·
        ${esc(GOAL_LABEL[profile.goal] || profile.goal)} · ${esc(LEVEL_LABEL[profile.level] || profile.level)}</p>
      ${access.state === "trial" && config.caktoCheckoutUrl ? `<p><a class="btn" href="${esc(config.caktoCheckoutUrl)}" target="_blank" rel="noopener noreferrer">Pagar ${formatBRL(PRICE_BRL)} e liberar acesso vitalício</a></p>
      <p class="small muted">Use no pagamento o mesmo e-mail desta conta para o acesso ser liberado automaticamente.</p>` : ""}
      ${config.supportEmail ? `<p><strong>Suporte:</strong> <a href="mailto:${esc(config.supportEmail)}">${esc(config.supportEmail)}</a></p>` : ""}
      <p><button class="btn secondary" id="btn-edit-profile" type="button">Editar altura, peso e objetivo</button>
         <button class="btn secondary" id="btn-logout" type="button">Sair</button></p>
    </div>
    ${!configured ? `
    <div class="card" style="margin-top:18px">
      <h3>Controles de demonstração local</h3>
      <p class="muted small">Só existem neste modo, para testar o paywall sem Supabase/Cakto.</p>
      <p>
        <button class="chip" id="demo-expire" type="button">Simular fim do teste</button>
        <button class="chip" id="demo-reset" type="button">Apagar dados da demonstração</button>
      </p>
    </div>` : ""}`;
  $("#btn-logout").addEventListener("click", logout);
  $("#btn-edit-profile").addEventListener("click", () => {
    $("#ob-height").value = profile.height_cm;
    $("#ob-weight").value = profile.weight_kg;
    $("#ob-goal").value = profile.goal;
    $("#ob-level").value = profile.level;
    $("#ob-activity").value = profile.activity;
    show("#onboarding-view");
  });
  $("#demo-expire")?.addEventListener("click", () => {
    profile.trial_started_at = new Date(Date.now() - 4 * 86400000).toISOString();
    if (profile.access_status === "paid") profile.access_status = "trial";
    persistDemo(); route();
  });
  $("#demo-reset")?.addEventListener("click", () => {
    localStorage.removeItem(DEMO_KEY);
    user = null; profile = null; diary = []; workouts = []; weights = [];
    route();
  });
}

init().catch((err) => {
  console.error(err);
  const banner = $("#demo-banner");
  banner.textContent = "Não foi possível carregar o aplicativo. Recarregue a página e tente de novo.";
  banner.classList.remove("hidden");
});
