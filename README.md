# Aplicativo de Calistenia e Nutrição — sistema de vendas

Projeto web completo, pronto para publicar depois: página de vendas + aplicativo
com cadastro por e-mail, **3 dias de teste grátis** e paywall de **R$ 37 em
pagamento único** (acesso vitalício), com checkout da **Cakto** e backend no
**Supabase**. Order bumps aprovados: Cardápio Prático de 14 Dias + Lista de
Compras (R$ 12,90) e Desafio Calistenia de 30 Dias (R$ 19,90), desmarcados no
checkout.

> **Estado atual: nada publicado, nada ativado.** Os produtos na Cakto estão em
> rascunho (“Aguardando Configuração”), o repositório
> `vladimirputti49-commits/p-gina-de-vendas` ainda não está acessível e nenhum
> link de checkout foi inventado — o botão de pagamento só aparece quando
> `caktoCheckoutUrl` for preenchido em `js/config.js`.

## Arquitetura

```
GitHub Pages (estático)          Supabase (backend)              Cakto
-----------------------          ------------------              -----
index.html  página de vendas     Auth (e-mail/senha)             Checkout R$ 37
app.html    aplicativo     -->   Postgres + RLS            <--   + 2 order bumps
js/config.js (público)           Edge Function cakto-webhook     webhook assinado
                                 (service role, secrets)
```

- **Trial**: começa no cadastro (trigger `handle_new_user` grava
  `trial_started_at = now()`, `access_status = 'trial'`). Dura 3 dias corridos.
- **Paywall**: depois dos 3 dias, o app mostra a tela de pagamento e o banco
  bloqueia escrita nos diários/logs (RLS com `has_active_access`). Os dados da
  pessoa ficam preservados.
- **Liberação**: compra aprovada na Cakto → webhook → `entitlements` (por
  e-mail) + `profiles.access_status = 'paid'` (vitalício). Se a pessoa pagou
  antes de se cadastrar, o cadastro já nasce pago.
- **Revogação**: `refund` ou `chargeback` → `access_status = 'revoked'`.
- **GitHub Pages sozinho não é trava**: ele só serve arquivos. A trava real é
  conta + banco + webhook. Sem Supabase configurado, o app roda em
  **demonstração local** (localStorage), com aviso na tela de que o paywall
  não é seguro nesse modo.
- Limitação conhecida: a biblioteca de treinos/alimentos vai no JavaScript do
  frontend, então quem inspecionar o código consegue vê-la. O paywall protege
  conta, dados e uso do app. Se um dia for preciso esconder o conteúdo em si,
  ele precisa sair do frontend e ser servido pelo backend só para pagantes.

## Estrutura

```
index.html                  página de vendas (pt-BR, minimalista)
app.html                    aplicativo (auth, onboarding, abas, paywall)
css/styles.css              sistema visual único
js/config.js                configuração pública (vazia = demonstração)
js/config.example.js        modelo de configuração, sem segredos
js/access.js                lógica pura de trial/paywall, IMC e metas
js/data.js                  exercícios, rotinas, alimentos, motivação, refeições
js/app.js                   interface + Supabase Auth/dados ou demo local
supabase/schema.sql         tabelas, trigger, RLS e grants
supabase/config.toml        verify_jwt = false para o webhook
supabase/functions/cakto-webhook/
  index.ts                  webhook: libera/revoga por e-mail, idempotente
  verify.ts                 validação HMAC da assinatura da Cakto
  .env.example              modelo de secrets locais (sem valores)
tests/access.test.mjs       testes de trial/paywall, cálculos, dados e HMAC
```

## Testar localmente (sem conta nenhuma)

```bash
cd app-calistenia-vendas
node --test tests/access.test.mjs
python3 -m http.server 8000
# abra http://localhost:8000/        (página de vendas)
# abra http://localhost:8000/app.html (app em demonstração local)
```

No modo demonstração: crie uma conta qualquer, preencha altura/peso, use as
abas e, em **Conta → Controles de demonstração local**, simule o fim do teste
para ver o paywall e o botão “simular pagamento aprovado”.

## Passo a passo para colocar no ar (quando o Ian autorizar)

### 1. Criar o projeto Supabase

1. Crie uma conta/projeto em supabase.com (região mais perto do Brasil, se houver).
2. Em **SQL Editor**, rode todo o conteúdo de `supabase/schema.sql`.
3. Em **Authentication → Providers → Email**, deixe e-mail/senha ligado.
   Decida sobre “Confirm email”: o trial começa no cadastro, então, se a
   confirmação ficar ligada, a pessoa perde tempo de teste até confirmar.
   Para o teste valer a partir do primeiro uso, considere desligar a
   confirmação ou deixar claro na tela (o app já avisa).
4. Em **Authentication → URL Configuration**, cadastre a URL final do app
   (GitHub Pages) como Site URL e nas Redirect URLs (recuperação de senha).
5. Copie **Project URL** e a chave **publishable/anon** para `js/config.js`
   (`supabaseUrl`, `supabaseAnonKey`). Essa chave é pública por desenho; a
   proteção vem do RLS. **Nunca** coloque `service_role`/secret key no frontend.

### 2. Publicar a Edge Function do webhook

Com a Supabase CLI instalada e logada, na raiz do projeto:

```bash
supabase link --project-ref SEU-PROJECT-REF
supabase secrets set CAKTO_WEBHOOK_SECRET="..." CAKTO_MAIN_PRODUCT_ID="..."
supabase functions deploy cakto-webhook
```

- `CAKTO_MAIN_PRODUCT_ID`: id do produto principal na Cakto (o rascunho atual
  é `bf9d9812-bf94-4b1b-8d29-0411c4d20108`; confirme após ativar).
- A URL pública da função fica:
  `https://SEU-PROJECT-REF.supabase.co/functions/v1/cakto-webhook`
- `verify_jwt = false` já está em `supabase/config.toml`, porque a Cakto não
  envia JWT do Supabase; quem autentica é a assinatura HMAC validada no código.

### 3. Cadastrar o webhook na Cakto

1. No painel da Cakto, em **Integrações → Webhooks**, crie um webhook apontando
   para a URL da Edge Function acima.
2. Selecione **somente o produto principal** e os eventos
   `purchase_approved`, `refund` e `chargeback`.
3. Guarde o `secret` gerado e cadastre o mesmo valor como
   `CAKTO_WEBHOOK_SECRET` no Supabase (passo 2). Nunca versione esse secret.
4. Use o “Testar Webhook” da Cakto e confira a resposta 200 e o histórico de
   entregas. Lembrete da documentação: resposta não-2xx **não** é reenviada
   automaticamente; em caso de falha, reenvie manualmente pelo painel.

### 4. Ativar os produtos na Cakto (só com OK final do Ian)

Antes de compartilhar qualquer link de checkout:

- Concluir a configuração dos 3 produtos com as condições aprovadas: acesso
  vitalício; principal cartão até 3x, bumps 1x, Pix ligado; confirmação de
  e-mail ligada e campo de cupom desligado no principal; **desligar venda
  internacional**; categoria saúde/fitness, idioma português, garantia de
  7 dias, capas e canal de entrega definidos.
- Entrega: app por acesso liberado no e-mail do comprador (este sistema);
  bumps com o material digital criado separadamente.
- Ligar os dois order bumps no checkout do principal, **desmarcados**
  (pré-seleção desligada).
- Pegar o link real do checkout do produto principal e preencher
  `caktoCheckoutUrl` em `js/config.js`. Só então o botão de pagamento aparece.

### 5. Publicar o frontend no GitHub Pages

1. Liberar o acesso do Muse ao repositório
   `vladimirputti49-commits/p-gina-de-vendas` (selecionar o repositório no app
   do GitHub) ou criar o repositório, se ele ainda não existir.
2. Enviar estes arquivos para a branch principal (confirmar antes se já existe
   uma página de vendas no repositório que deva ser preservada; se existir,
   publicar o app numa subpasta).
3. Em **Settings → Pages**, publicar a partir da branch principal, raiz `/`.
4. Conferir a URL final no Supabase (passo 1.4) e testar cadastro, login e
   recuperação de senha já no endereço público.

## Checklist de teste antes de ativar vendas

- [ ] `node --test tests/access.test.mjs` passando.
- [ ] Cadastro novo nasce em trial e o banner mostra os dias restantes.
- [ ] Conta com trial vencido (ajustar `trial_started_at` no banco para 4 dias
      atrás) vê o paywall e não consegue gravar diário/treino/peso (RLS).
- [ ] Webhook de teste da Cakto responde 200; assinatura inválida responde 401.
- [ ] Compra aprovada de verdade (valor simbólico ou compra do próprio Ian,
      com autorização) libera o acesso no e-mail comprador em até ~1 minuto.
- [ ] Comprar antes de cadastrar: cadastro posterior com o mesmo e-mail já
      nasce com acesso vitalício.
- [ ] Reenviar o mesmo evento pelo painel não duplica nem quebra (idempotência).
- [ ] Reembolso de uma compra de teste revoga o acesso; chargeback idem.
- [ ] Order bumps aparecem desmarcados no checkout e a compra só de bump não
      libera o app.
- [ ] Nenhum secret no repositório: conferir `js/config.js`, `.env` ignorado e
      histórico do Git antes do primeiro push.
- [ ] Página de vendas e app conferidos no celular (390 px) e no desktop.

## Fontes

- Cakto — Guia de Webhooks (formato da entrega, campos do pedido, validação
  HMAC `{timestamp}.{corpo cru}`, tolerância de 5 min, retentativas e
  idempotência por `data.id`): https://docs.cakto.com.br/conceitos/webhooks
- Cakto — Criar um checkout / produto, oferta e order bumps:
  https://docs.cakto.com.br/comece-aqui/criar-checkout
- Supabase — Edge Functions: `verify_jwt` desligado para webhooks externos:
  https://supabase.com/docs/guides/functions/function-configuration e
  https://supabase.com/docs/guides/functions/auth-headers
- Supabase — Secrets das Edge Functions:
  https://supabase.com/docs/guides/functions/secrets
- Supabase — RLS e policies com `auth.uid()`:
  https://supabase.com/docs/guides/observability/advisors
