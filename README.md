# VertX Board — quadro multiusuário do Caio e do Bruno

Quadro branco estilo Miro, com a identidade da VertX, onde os dois editam
**os mesmos quadros ao vivo**: o que um mexe aparece na tela do outro na
hora, e tudo fica salvo no banco — fechar e abrir de novo não apaga nada.

Base: o Miro Local (clone de Miro feito no Muse), exportado com a interface
igual à do Miro de verdade, mais uma camada de sincronização com Supabase.

## Arquivos

| Arquivo | O que é |
| --- | --- |
| `index.html` | O quadro completo (canvas, ferramentas, templates, tema claro/escuro, cores em popover, ligações com bolinhas, ramificações curvas com ponto fixo). |
| `config.js` | URL e anon key do Supabase. A URL já está preenchida; falta só a anon key (passo 2). |
| `supabase-sync.js` | Sincronização: salva os quadros, escuta mudanças em tempo real, mostra o cursor da outra pessoa com o nome dela. |
| `schema.sql` | Tabelas, Realtime e regras de acesso — para rodar no SQL Editor do Supabase (passo 1). |

## O que falta para funcionar com os dois

1. **Rodar o `schema.sql`** no projeto novo (passo 1 abaixo).
2. **Colar a anon key** no `config.js` (passo 2 abaixo).
3. **Publicar no GitHub Pages** (passo 3 abaixo) e mandar o link para o Bruno.

Sem a anon key, o quadro abre normalmente, mas em **modo local**: cada um
salva só no próprio navegador (localStorage) e não vê o outro.

## Passo 1 — criar as tabelas no projeto novo (5 min)

O projeto já foi criado: **ref `lrbjesrusjkqjzgznxjt`**, URL
`https://lrbjesrusjkqjzgznxjt.supabase.co`. É um projeto só para o quadro —
não é o projeto do CRMVERTX, não mexa no outro.

1. Abra o [dashboard do Supabase](https://supabase.com/dashboard) e entre no
   projeto `lrbjesrusjkqjzgznxjt`.
2. No menu da esquerda, clique em **SQL Editor** → **New query**.
3. Abra o arquivo `schema.sql` desta pasta, copie **tudo** e cole na query.
4. Clique em **Run**. Se aparecer "Success. No rows returned", deu certo.
5. Pode rodar de novo sem medo: o script é idempotente (não duplica nada).

O que ele cria: tabela `boards` (quadros), tabela `board_elements`
(elementos de cada quadro), `updated_at` automático, Realtime habilitado
nas duas tabelas e acesso liberado para a anon key (ver "Segurança").

> ⚠️ Não use a connection string Postgres que aparece no dashboard: ela
> veio com a senha como `[YOUR-DATABASE-PASSWORD]`, que é um placeholder e
> não uma senha real. O app não precisa dela — só da URL e da anon key.

## Passo 2 — pegar a anon key e colar no `config.js`

1. No projeto `lrbjesrusjkqjzgznxjt`, vá em **Settings** (engrenagem, embaixo
   à esquerda) → **API**.
2. Em **Project API keys**, copie a chave **`anon` `public`**.
   É a chave que começa com `eyJ...`. **Não** copie a `service_role` —
   ela é secreta e nunca vai para este app.
3. Abra o arquivo `config.js` e troque `SUA-ANON-KEY-AQUI` pela chave copiada.
   A linha fica assim (exemplo, não use esta):
   `SUPABASE_ANON_KEY: "eyJhbGciOi..."`

Pronto: ao recarregar a página, a pílula no canto inferior esquerdo mostra
"Sincronizado ✓" em verde.

## Passo 3 — publicar no GitHub Pages

1. Crie o repositório **`hznqs/vertx-board`** no GitHub (público; pode ser
   privado também, o Pages funciona nos dois no plano atual).
2. Suba todos os arquivos desta pasta (`index.html`, `config.js`,
   `supabase-sync.js`, `schema.sql`, `README.md`) na branch `main`, na raiz.
3. No repositório, vá em **Settings → Pages** → **Build and deployment** →
   **Source: Deploy from a branch** → branch `main`, pasta **/(root)** →
   **Save**.
4. Aguarde 1–2 minutos. O link fica:
   `https://hznqs.github.io/vertx-board/`
5. Mande esse link para o Bruno. Os dois abrem o mesmo link e editam juntos.

> A anon key fica visível no `config.js` publicado — isso é esperado: ela é
> pública por design e só vale junto com as regras do `schema.sql`.

## Como funciona

- **Primeiro acesso:** o app pergunta o nome ("Quem está mexendo no
  quadro?"). O nome aparece junto do seu cursor para a outra pessoa.
  Para trocar o nome depois, clique na pílula de status no canto inferior
  esquerdo.
- **Salvar:** toda mudança é salva com debounce (~0,6 s) — quadro em
  `boards`, cada elemento em `board_elements`. Também fica uma cópia de
  segurança no localStorage do navegador.
- **Tempo real:** o app escuta `postgres_changes` nas duas tabelas. Quando
  o outro cria, move, edita ou apaga algo, a mudança chega e o quadro
  redesenha na hora.
- **Conflito (os dois mexem no mesmo elemento):** vale o **last-write-wins
  por elemento** — ganha quem salvou por último, comparando `updated_at`.
  Elementos diferentes nunca se atrapalham.
- **Cursor ao vivo:** o cursor de cada um aparece no quadro do outro, com
  uma cor e o nome (roxo, rosa, azul, etc.).
- **Sem internet / sem Supabase:** a pílula avisa ("Offline — salvo
  local") e o quadro continua funcionando, salvando no navegador até a
  conexão voltar.

## Segurança — leia isto

As regras do `schema.sql` liberam leitura e escrita para a anon key
(`using (true)`). Isso significa: **quem tiver o link do quadro consegue
ler e alterar os quadros**. Como o link só vai para você e o Bruno, é um
risco aceitável para começar — mas saiba que existe.

Para restringir depois (quando quiser), os caminhos são:

1. **Senha do quadro (mais simples):** guardar um `room_key` na tabela
   `boards` e mudar as políticas para só liberar linhas com aquela chave,
   com o app enviando a chave em cada consulta. Exige mudar `schema.sql`
   e `supabase-sync.js` juntos.
2. **Login com Supabase Auth:** criar usuários para Caio e Bruno e trocar
   as políticas de `anon` para `authenticated`. Mais trabalhoso, mas é o
   certo no longo prazo.

## Limitações conhecidas

- **Não testado ao vivo com duas pessoas ainda.** O código foi validado
  por sintaxe e a lógica segue o padrão do Supabase Realtime, mas o teste
  real (Caio e Bruno ao mesmo tempo) ainda falta.
- **Edição simultânea do mesmo elemento:** ganha o último a salvar; não há
  mesclagem de texto letra a letra nem "trava" de elemento.
- **Histórico (desfazer/refazer) é local:** cada navegador tem o seu; o
  desfazer não desfaz o que o outro fez.
- **Versões do quadro** (recurso do Miro Local) são salvas no banco junto
  com o quadro, mas restaurar uma versão é uma ação local de quem clicou.
- **Imagens enviadas** para o quadro ficam como `data:image/...` dentro do
  elemento — funcionam, mas deixam o quadro mais pesado para sincronizar.
- **A primeira carga da nuvem substitui os quadros locais** (se a nuvem
  estiver vazia, os quadros locais são enviados para ela na primeira vez).
