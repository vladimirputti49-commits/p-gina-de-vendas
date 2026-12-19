// Copie para js/config.js e preencha depois de criar o projeto Supabase
// e ativar o produto na Cakto. NÃO coloque segredos aqui:
// - supabaseAnonKey é a chave publicável (publishable/anon), feita para o frontend.
// - Nunca coloque service_role/secret key, nem o secret do webhook, neste arquivo.
window.APP_CONFIG = {
  supabaseUrl: "",        // ex.: "https://SEU-PROJETO.supabase.co"
  supabaseAnonKey: "",    // chave publishable/anon do projeto
  caktoCheckoutUrl: "",   // link real do checkout do produto principal (R$ 37), só após ativar na Cakto
  supportEmail: "",       // e-mail de suporte exibido no app (opcional)
};
