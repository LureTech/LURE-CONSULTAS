# Lure Consultas

Aplicativo (PWA) de consulta de crédito por CNPJ. Você digita o CNPJ e o resultado aparece em um painel com abas, tanto no computador quanto no celular. O visual segue o tema claro do Lure GPT.

## O que é consultado

| Aba | Fonte | Custo |
|---|---|---|
| Negativações (credor, valor, data, protestos, cheques) | Dabra `detalhamento-negativo` | R$ 2,83 |
| Score de crédito (0 a 1000, motivos) | Dabra `score-credito-quod` | R$ 2,34 |
| Processos judiciais (total, como réu, áreas, tribunais) | Dabra `processos-agrupada` | R$ 1,65 |
| Dívida com a União (PGFN) | Dabra `pgfn-devedores` | R$ 0,43 |
| Empresa: cadastro da Receita, CNAEs, endereço, contato | BrasilAPI (reserva: Minha Receita) | grátis |
| Sócios (quadro societário) | BrasilAPI | grátis |
| Fiscal: Simples/MEI, tributação por ano, inscrições estaduais | BrasilAPI + CNPJ.ws | grátis |
| Localização (mapa, Google Maps, Street View, Waze) | BrasilAPI CEP + Google Maps | grátis |
| Sanções: CEIS, CNEP, CEPIM, acordos de leniência | Portal da Transparência (CGU) | grátis, precisa de chave |
| Certidões (CND federal, CNDT, FGTS, Sintegra, Reclame Aqui) | Links para o site oficial | grátis |

**Total pago por CNPJ: R$ 7,25.**

O cadastro na Receita é consultado primeiro, porque é grátis. Se o CNPJ não existir, nenhuma consulta paga é feita.

## Como rodar

Precisa do Node 20.12 ou mais novo. Não tem nenhum pacote para instalar.

```bash
cp .env.example .env      # preencha as chaves
npm start                 # http://localhost:3333
```

O arquivo `.env` tem três configurações:

- `DABRA_API_KEY`: com uma chave `dabra_live_` os dados são reais e cada consulta é cobrada. Com `dabra_test_` vem o exemplo da Dabra, sem custo.
- `TRANSPARENCIA_API_KEY`: é gratuita e liga a aba Sanções. Gere em https://portaldatransparencia.gov.br/api-de-dados/cadastrar-email
- `DEMO=1`: força o modo demonstração.
- `CONSULTAS_PAGAS`: escolhe quais consultas da Dabra rodam, separadas por vírgula (`negativacoes,score,processos,pgfn`). Vazio = todas. As que ficam de fora não são feitas nem cobradas.

- `LOGIN_EMAIL`, `LOGIN_SENHA_HASH`, `SESSAO_SEGREDO`: o login do app (veja abaixo).

## Login e equipe

Ninguém vê nem consulta nada sem entrar. O login fica salvo por 30 dias no aparelho.

- O **administrador principal** vem do `.env`: `LOGIN_EMAIL` + `LOGIN_SENHA_HASH`. O nome dele vem de `LOGIN_NOME`, que por padrão é "Lure Digital Equipe". Para gerar o hash de uma senha: `node senha.js "senha"`.
- No rodapé do menu fica o **perfil**. Por ele você abre as **Configurações**:
  - **Meu perfil:** muda o nome de exibição e troca a própria senha (pede a senha atual).
  - **Equipe** (só administradores): adiciona pessoas com e-mail e senha, troca a senha de quem esqueceu e remove o acesso. Depois de criar ou trocar uma senha, aparece um botão para copiar o acesso e mandar para a pessoa.
- Trocar a senha desloga a pessoa dos outros aparelhos. Remover uma pessoa corta o acesso na hora.
- As pessoas ficam na tabela `usuarios` do Supabase. Sem o Supabase, ficam em `data/usuarios.json`. Na Vercel, cadastrar pessoas exige o Supabase.
- Depois de 8 senhas erradas em 15 minutos, o IP fica bloqueado por 15 minutos.
- Trocar `SESSAO_SEGREDO` desloga todo mundo.

### Modo demonstração

Sem uma chave Dabra válida, o app roda em **demonstração**. Negativações, score, processos e PGFN mostram dados fictícios, e o mesmo CNPJ sempre gera o mesmo cenário (gerado em `demo.js`). Todo o resto (empresa, sócios, fiscal, mapa) é real. A tela avisa que está em demonstração.

## Celular e PWA

- No celular, o topo mostra a empresa e o veredito. Logo abaixo ficam as abas (Resumo, Negativações, Score…), que deslizam para o lado.
- Para instalar no Android ou no Chrome, use o botão **Instalar aplicativo** no menu.
- Para instalar no iPhone, abra no Safari, toque em Compartilhar e depois em **Adicionar à Tela de Início**.
- Para instalar como app, o celular precisa acessar por **HTTPS**, ou seja, com o app publicado num servidor ou num túnel. Pela rede local, por exemplo `http://192.168.x.x:3333`, ele abre normalmente, mas não instala.

## Critério do veredito

- **Alto risco**: há negativação ou protesto, dívida ativa na PGFN, score até 600, sanção federal, ou o CNPJ não está ativo.
- **Atenção**: score de 601 a 700, processos como réu, empresa com menos de 1 ano, ou alguma consulta de crédito falhou.
- **Baixo risco**: nenhum dos itens acima.

Os critérios ficam em `analisar()` no arquivo `public/index.html` e em `nivelRisco()` no `server.js`.

## Histórico e backup

As consultas ficam salvas em `data/historico.json`, com busca por nome ou CNPJ. Não tem banco de dados nem limite: nada é apagado sozinho.

- Abrir uma consulta pelo histórico não cobra de novo. Uma consulta que falha por inteiro não entra no histórico.
- O botão de lixeira no resultado exclui do histórico todas as consultas daquele CNPJ, depois de pedir confirmação.
- A cada gravação, o app guarda uma cópia do dia em `data/backups/` e mantém os últimos 60 dias.
- O arquivo é gravado de forma segura: primeiro num arquivo temporário, depois trocado. Uma queda no meio não corrompe o histórico.

### Banco Supabase

Com `SUPABASE_URL` e `SUPABASE_SECRET_KEY` no `.env`, o histórico vai para a tabela `consultas` do Supabase. O arquivo local continua sendo gravado como cópia de segurança.

- Para criar a tabela, rode `supabase/schema.sql` no SQL Editor do Supabase. É uma vez só.
- A chave tem que ser a **secreta** (`service_role` ou `sb_secret_...`). A tabela não aceita a chave pública.
- Ao iniciar, o servidor manda para o banco as consultas do arquivo que ainda não estão lá. Se o banco cair, o app lê do arquivo e sobe tudo depois.

## Publicar no GitHub e na Vercel

O projeto já está pronto para a Vercel: as rotas `/api/*` rodam em `api/index.js`, que usa o mesmo código do `server.js`, e as telas saem da pasta `public/`. Não tem build.

1. Suba o repositório no GitHub. O `.env` e a pasta `data/` não vão, de propósito.
2. Na Vercel, clique em **Add New → Project**, escolha o repositório e deixe o Framework Preset como **Other**.
3. Em **Settings → Environment Variables**, cole o conteúdo do seu `.env`. A Vercel aceita colar tudo de uma vez. Obrigatórias:
   - `DABRA_API_KEY`
   - `LOGIN_EMAIL`, `LOGIN_SENHA_HASH`, `SESSAO_SEGREDO`
   - `SUPABASE_URL`, `SUPABASE_SECRET_KEY`. **Na Vercel o histórico só é salvo no Supabase**, porque o disco dela é apagado a cada deploy.
   - Opcionais: `CONSULTAS_PAGAS`, `TRANSPARENCIA_API_KEY`. `PORT` não é usada lá.
4. Faça o deploy e, em **Settings → Domains**, ligue o seu domínio. O HTTPS é automático, e o app já instala como aplicativo no celular.

5. Abra `https://SEU-DOMINIO/api/saude` para conferir a configuração. Tem que aparecer `"ok": true` e `"banco": "ok"`. Essa rota não mostra nenhuma chave, só diz o que está ligado.

Antes do primeiro deploy, rode o app uma vez no computador com o Supabase configurado. Assim o histórico que já existe no arquivo sobe para o banco.

## Publicar na VPS

1. Copie a pasta do projeto **junto com a pasta `data/`** (é ela que tem o histórico) e o arquivo `.env`.
2. Rode com `npm start` dentro de um gerenciador que reinicia sozinho, por exemplo `pm2 start server.js --name lure-consultas`.
3. Coloque o domínio na frente com HTTPS (Nginx ou Caddy) apontando para a porta 3333. O proxy precisa mandar o cabeçalho `X-Forwarded-Proto`, para o login usar cookie seguro.
4. Faça de vez em quando uma cópia da pasta `data/` para fora da VPS.
