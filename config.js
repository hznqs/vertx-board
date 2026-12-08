/* VertX Board — configuração do Supabase (projeto NOVO, só para o quadro)
 *
 * Projeto já criado pelo Caio: https://lrbjesrusjkqjzgznxjt.supabase.co
 * (ref: lrbjesrusjkqjzgznxjt). A URL já está preenchida abaixo.
 *
 * FALTA SÓ A ANON KEY — ver README.md, passo 3:
 *   Supabase Dashboard → Settings → API → "anon public" → copiar e colar
 *   no lugar de "SUA-ANON-KEY-AQUI" abaixo.
 *
 * A anon key é pública por design (ela só vale junto com as regras RLS do
 * schema.sql). Mesmo assim, não coloque aqui a service_role key nem
 * senhas — aqui vai só a anon key.
 *
 * Não use a connection string Postgres: ela veio com a senha como
 * placeholder ([YOUR-DATABASE-PASSWORD]) e não é uma senha real.
 */
window.VERTX_BOARD_CONFIG = {
  SUPABASE_URL: "https://lrbjesrusjkqjzgznxjt.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_8G22mnNiZtrbE5pRcyH-2Q_z-zsdHAX"
};
