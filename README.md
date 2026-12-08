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
| `schema.sql` | Tabelas, Realtime e regras de acesso — para rodar no SQL Editor do Supabase (passo 1). Já inclui o endurecimento de segurança; instalações novas só precisam dele. |
| `migrations/002-security.sql` | Migração de segurança para quem já rodou o `schema.sql` antigo: adiciona `archived_at`, CHECKs, triggers de validação/tetos/travas e troca as políticas RLS. Pode rodar mais de uma vez sem medo. |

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

**Se o quadro já estava rodando com o `schema.sql` antigo** (tabelas já
criadas), rode também a migração `migrations/002-security.sql` no SQL
Editor, do mesmo jeito: copie tudo e clique em **Run**. Ela adiciona a
coluna `archived_at`, os CHECKs, os triggers de validação e troca as
políticas RLS — sem apagar nenhum quadro nem elemento. Pode rodar de novo
sem medo: também é idempotente.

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

1. Crie o repositório **`hznqs/vertx-board`** no GitHub (público — no plano
   gratuito o Pages só funciona em repositório público).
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

O quadro **não tem login** (foi escolha do Caio): qualquer pessoa com o
link consegue ler e alterar os quadros, porque a anon key é pública por
design e as políticas liberam o acesso. Isso não dá pra mudar sem login —
o que foi feito aqui é **limitar o dano** que alguém (ou um bug) pode
causar, sem atrapalhar o uso normal do Caio e do Bruno.

### O que foi endurecido

| Limite | Onde | Valor |
| --- | --- | --- |
| Nome do quadro | CHECK `boards_name_len` | ≤ 120 caracteres |
| Nome do espaço | CHECK `boards_space_len` | ≤ 40 caracteres |
| Nota do quadro | CHECK `boards_note_len` | ≤ 5000 caracteres |
| Zoom do quadro | CHECK `boards_scale_range` | 0.1 a 4 |
| Posição (pan) | CHECK `boards_pan_range` | ±100000 |
| Texto / descrição do elemento | trigger `vertx_board_element_validate` | ≤ 5000 caracteres |
| Título / tag / rótulo | mesmo trigger | ≤ 200 / 40 / 120 |
| URL de link | mesmo trigger | ≤ 2000, só `http(s)://` ou `mailto:` (nada de `javascript:`) |
| Imagem no elemento | mesmo trigger | só `data:image/`, ≤ ~2 MB |
| Tamanho do elemento | mesmo trigger | ≤ 4 MB (jsonb) |
| Versões do quadro | trigger `vertx_board_validate` | ≤ 200 KB |
| Tipo de elemento | mesmo trigger | só os 15 tipos válidos do app |
| Posição / tamanho / fonte | mesmo trigger | x/y ±100000, w/h 0–10000, fonte 8–96 |
| Quadros por conta | trigger `vertx_boards_cap` | máx. 100 (não arquivados) |
| Elementos por quadro | trigger `vertx_board_elements_cap` | máx. 2000 |
| Exclusão de elementos | trigger `vertx_board_elements_mass_delete_guard` | máx. 100 por instrução |
| Arquivamento de quadros | trigger `vertx_boards_mass_archive_guard` | máx. 5 por instrução |

**Exclusão de quadro virou exclusão suave (soft delete):** excluir um
quadro não apaga mais nada do banco — o app marca `archived_at` (UPDATE)
e o quadro some da lista. Os elementos continuam no banco. Para recuperar
um quadro arquivado, rode no SQL Editor:

```sql
update public.boards set archived_at = null where id = 'ID-DO-QUADRO';
```

**No app:** imagens acima de 2 MB são recusadas na hora do envio (e tipos
que não são imagem também); o quadro trava em 2000 elementos; textos e
URLs vindos da nuvem passam por validação antes de entrar na tela
(`sanitizeObject`); o app só usa a anon key — `service_role` não aparece
em nenhum arquivo do app.

**RLS por operação:** `boards` tem SELECT/INSERT/UPDATE, **sem DELETE** —
ninguém com a anon key consegue apagar a tabela de quadros nem por
engano. `board_elements` tem SELECT/INSERT/UPDATE/DELETE (apagar elemento
é uso normal), limitado a 100 por instrução pelo trigger.

### O que continua aberto (honestidade)

- **Qualquer pessoa com o link ainda pode ler, editar e arquivar
  quadros.** Não há login, então não existe "só Caio e Bruno" no banco —
  existe "quem tiver o link". Não compartilhe o link fora da VertX.
- **Qualquer pessoa com a URL do Supabase + a anon key** (visíveis no
  `config.js` publicado) pode chamar a API direto, respeitando os mesmos
  limites acima. Os limites seguram abuso em massa, mas não impedem uma
  edição individual maliciosa.
- **Não há autenticação de quem fez o quê:** `updated_by` é só um id
  aleatório gerado no navegador, não prova de identidade.

Para restringir de verdade (quando quiser), os caminhos são:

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
- **Excluir um quadro é exclusão suave:** o quadro some da lista, mas
  fica arquivado no banco (`archived_at`) e pode ser recuperado pelo SQL
  Editor (ver "Segurança"). Apagar um elemento continua sendo definitivo.
- **A primeira carga da nuvem substitui os quadros locais** (se a nuvem
  estiver vazia, os quadros locais são enviados para ela na primeira vez).
