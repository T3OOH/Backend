# T3 OOH — Backend

API REST e WebSocket da **plataforma T3 LED** (T3 OOH e T3 Solution): painéis, orçamentos e pedidos, CRM,
chat, reuniões, relatórios, auditoria, conteúdo do site, autenticação e o balão de dúvidas (IA T3).
É a API de produção em **https://api.t3led.com.br**, usada pelo site ([Frontend](https://github.com/T3OOH/Frontend))
e pelo app desktop ([AppT3](https://github.com/T3OOH/AppT3)).

Documentação de todas as rotas: **https://docs.t3led.com.br** ([ApiDocs](https://github.com/T3OOH/ApiDocs)).
O [BackendJS](https://github.com/T3OOH/BackendJS) é a mesma API em NestJS + Rust, ainda não publicado: rota nova
muda nos dois e no ApiDocs.

## Arquitetura em produção

```mermaid
flowchart LR
    FE[Site<br/>t3led.com.br] --> PX
    APP[T3 Gestor] --> PX
    PX[Proxy central<br/>Caddy · HTTPS] -- "/" --> API[t3led-api<br/>este repositório]
    PX -- "/storage/v1" --> ST[t3led-storage<br/>Storage do Supabase]
    API --> DB[(t3led-db<br/>Postgres 17)]
    API --> ST
    ST --> IMG[imgproxy<br/>miniaturas]
    ST --> DB
```

Desde 2026-11-19 tudo roda na VPS da FBR.Dev, no projeto **T3Led** (`/opt/t3led`, Docker Compose):

| Serviço | O que é |
| --- | --- |
| `t3led-api` | Esta API (Node 22), em `127.0.0.1:8011` |
| `t3led-db` | Postgres 17 (imagem do Supabase), sem porta pública |
| `t3led-storage` + `t3led-imgproxy` | Storage do Supabase *self-hosted* (bucket `panels`) e miniaturas `/render/image` |
| `t3led-studio` | Painel do banco, só por painel.fbrdev.com.br (login + 2FA) |

O proxy publica `api.t3led.com.br` (DNS `A` → VPS): `/storage/v1` vai para o Storage, o resto para a API.
A infraestrutura é versionada em `FBR-Dev-Technology/Backend`, pasta `infra/t3led`. Os segredos ficam em
`/opt/t3led/api.env` na VPS (nunca no repositório). O Supabase cloud e o Render não são mais usados.

## Stack

- **Node.js 22** + **Express 5** (TypeScript)
- **Prisma 7** com adapter `pg` → **PostgreSQL 17**
- **Storage do Supabase** (API compatível, rodando na VPS) para fotos e documentos; **sharp** para imagens
- **Socket.IO** para o chat do CRM e a sinalização das reuniões (WebRTC)
- **JWT** (acesso de 15 min + refresh token por sessão) · **bcrypt** · **Zod** · **Helmet** · **express-rate-limit**
- **Resend** (e-mails), **Google** (login e reCAPTCHA v2), **API da Hostinger** (caixas `@t3led.com.br`),
  **Claude** (`@anthropic-ai/sdk`, perguntas livres da IA T3)

## Rodando localmente

O jeito mais simples é o [Ambiente](https://github.com/T3OOH/Ambiente) (Docker com banco e dados de exemplo).
Para rodar este repositório direto, com Node 22 (`.nvmrc`) e um Postgres local:

```bash
npm ci
cp .env.example .env   # preencha (banco local: DATABASE_SSL=false)
npx prisma generate
npx prisma migrate deploy
npm run dev            # http://localhost:3333
```

> Não aponte o `.env` para o banco de produção. O Postgres da VPS não tem porta pública.

### Variáveis de ambiente

Validadas em `src/config/env.ts` (a API não sobe com valor inválido).

| Variável | Obrigatória | Descrição |
| --- | --- | --- |
| `NODE_ENV` | não | `development` \| `test` \| `production` |
| `PORT` | não | Porta HTTP (padrão `3333`) |
| `DATABASE_URL` | sim | Conexão PostgreSQL |
| `DIRECT_URL` | migrações | Conexão usada pelo Prisma Migrate |
| `DATABASE_SSL` | não | `false` para banco local ou na mesma rede (padrão `true`) |
| `DATABASE_POOL_MAX` | não | Conexões simultâneas com o banco (padrão 20) |
| `JWT_SECRET` | sim | Mínimo de 32 caracteres aleatórios |
| `FRONTEND_URL` | não | Site (CORS e links dos e-mails); em produção `https://t3led.com.br` |
| `CORS_ORIGINS` | não | Origens extras, separadas por vírgula |
| `SUPABASE_URL` | sim | Endereço do Storage (em produção `https://api.t3led.com.br`) |
| `SUPABASE_SERVICE_ROLE_KEY` | sim | Chave de serviço do Storage (**só no backend**) |
| `SUPABASE_BUCKET` | não | Bucket de uploads (padrão `panels`) |
| `RECAPTCHA_SECRET_KEY` | sim | reCAPTCHA do login e do cadastro |
| `GOOGLE_CLIENT_ID` | não | Login com Google (sem ele, fica desligado) |
| `RESEND_API_KEY` / `RESEND_FROM` | e-mail | Envio de e-mails (sem a chave, nenhum e-mail sai) |
| `GITHUB_TOKEN` | não | Releases do app desktop (repositório privado) e registro de commits na auditoria |
| `DESKTOP_REPOSITORY` | não | Repositório das releases do T3 Gestor (padrão `T3OOH/AppT3`) |
| `LAUNCHER_DOWNLOAD_PASSWORD` / `LAUNCHER_RELEASE_TAG` | não | Download do T3 Launcher pelo site |
| `AUDIT_REPOSITORIES` | não | Repositórios mostrados no registro de auditoria |
| `MEETING_ICE_SERVERS` | não | Servidores STUN/TURN das reuniões, em JSON |
| `HOSTINGER_API_TOKEN` / `HOSTINGER_MAIL_ORDER_ID` / `MAIL_DOMAIN` | não | Criação das caixas `@t3led.com.br` |
| `ANTHROPIC_API_KEY` | não | IA T3; sem ela, o balão usa só respostas prontas e encaminhamento |
| `SUPORTE_TECNICO_EMAIL` | não | Destino dos pedidos técnicos do balão (sem ele, os administradores) |

### Criar o primeiro administrador

```bash
ADMIN_NAME="Seu Nome" ADMIN_EMAIL="voce@empresa.com" ADMIN_PASSWORD="senha-com-12+caracteres" npm run admin:create
```

## Banco de dados

- **Migrações** em `prisma/migrations` (`0_init` é a linha de base). Toda mudança no `schema.prisma` vira uma
  migração nova: `npx prisma migrate dev --name descricao-da-mudanca`.
- **Em produção o deploy não roda migração.** Aplique a migração no T3Led (pelo container `t3led-api` na VPS ou
  pelo SQL do painel) **antes** de publicar o código que usa a coluna nova.
- **Auditoria:** gatilhos no banco gravam em `audit_logs` quem mudou o quê, inclusive alterações feitas direto no
  banco; a API se identifica com `application_name` `t3-api`.
- **Segurança:** RLS ligado nas tabelas, sem políticas: só a API (usuário `postgres`) e o Storage (chave de
  serviço) acessam os dados.
- **Storage:** bucket público `panels` (fotos dos painéis e anexos), limite de 5 MB por arquivo na API.
- **Retenção (LGPD):** rotina diária em `services/retencao.service.ts` apaga ou anonimiza dados vencidos.
- **Diagnóstico:** `npm run db:check` testa banco, Storage, migrações e integrações.

Modelos: `User` · `UserSession` · `SecurityEvent` · `Company` · `Panel` · `Category` · `Order`/`OrderItem` ·
`CrmClient` · `CrmDeal`/`CrmDealItem`/`CrmDealEvent` · `CrmMessage` · `CrmActivity` · `CrmNote` · `CrmCoupon` ·
`AgendaTask` · `Meeting`/`MeetingParticipant`/`MeetingMessage` · `Banner` · `SolutionPortfolio` · `Institutional` ·
`Contact` · `SystemSetting` · `AnalyticsEvent` · `AuditLog`.

Perfis (`Role`): `ADMIN`, `MANAGER` (gestão), `COMERCIAL` (equipe), `USER` e `COMPANY` (clientes do site).

## Rotas

Lista completa, com exemplos, em **https://docs.t3led.com.br**. Resumo por área:

| Área | Prefixos |
| --- | --- |
| Saúde | `GET /health` (devolve o commit publicado) |
| Contas e sessões | `/auth` (login, Google, refresh, recuperação de senha, "Não fui eu") · `/profile` (dados, sessões, exportar e excluir conta) |
| Site público | `/panels` · `/pricing` · `/banners` · `/solution` · `/institutional` · `/contacts` · `/localidades` (IBGE e links do Google Maps) · `/assistente` (IA T3) · `/analytics/events` |
| Pedidos e CRM | `/crm/deals/checkout` (checkout do mapa) · `/orders` · `/crm` (clientes, negócios, funil, fila, propostas) · `/chat` · `/agenda` · `/coupons` |
| Gestão | `/users` · `/mail-accounts` · `/reports` (vendas, ocupação, indicadores e SLA) · `/analytics/summary` · `/audit` · `/upload` |
| Equipe | `/meetings` (reuniões) · `/downloads` (T3 Gestor e T3 Launcher) |
| IAs | `/mcp` (servidor MCP público, só leitura) |

Autenticação: `Authorization: Bearer <token>`. Sessões, alerta de aparelho novo, "Não fui eu" e resposta a
incidentes: **[docs/SEGURANCA.md](docs/SEGURANCA.md)**.

### WebSocket (Socket.IO)

| Evento | Direção | Payload |
| --- | --- | --- |
| `join_chat` / `leave_chat` | cliente → servidor | `chatId` (id do negócio) |
| `send_message` | cliente → servidor | `{ chatId, text?, isInternal?, mediaUrl?, mediaType? }` |
| `receive_message` | servidor → sala | mensagem salva |
| `update_sidebar` | servidor → todos | última mensagem |

A sinalização das reuniões (WebRTC) está em `src/meetings.socket.ts`.

## Scripts

| Script | Descrição |
| --- | --- |
| `npm run dev` | Servidor em modo watch (`tsx`) |
| `npm run typecheck` | Checagem de tipos |
| `npm run build` | Compila para `dist/` |
| `npm start` | Executa a build (`dist/src/server.js`) |
| `npm run prisma:generate` / `prisma:validate` | Prisma Client / validação do schema |
| `npm run admin:create` | Cria um usuário `ADMIN` |
| `npm run db:check` | Diagnóstico de banco, Storage e migrações |
| `npm run db:migrate` / `db:status` | Aplica / mostra as migrações |

## Estrutura

```
src/
├── app.ts               # Express: helmet, CORS, limites, rotas, handler de erros
├── server.ts            # HTTP + WebSocket + rotinas (retenção diária) + desligamento gracioso
├── websocket.ts         # Socket.IO (chat do CRM)
├── meetings.socket.ts   # Sinalização das reuniões
├── config/env.ts        # Validação das variáveis de ambiente (Zod)
├── routes/ controllers/ # Rotas e regras por recurso
├── services/            # Sessões, e-mail, relatórios, indicadores, reuniões, retenção, IA T3…
├── repositories/        # Acesso a dados de painéis e usuários
├── lib/                 # Localidades (IBGE), Google Maps, cache, assistente…
├── middlewares/         # Autenticação, perfis, upload
├── validators/          # Schemas Zod
├── database/ storage/   # Prisma e cliente do Storage
└── scripts/             # create-admin, check-connection, seed
prisma/
├── schema.prisma
└── migrations/
```

## Publicação

1. PR com o CI verde (typecheck e build) e *squash merge* na `main`.
2. **O merge não publica sozinho.** Rode, de um clone do `FBR-Dev-Technology/Backend`:
   `sh infra/t3led/deploy-api.sh <clone deste repositório>`. O script envia o código (`git archive`, sem `.env`),
   constrói a imagem na VPS e recria só o container `t3led-api`.
3. O workflow **Produção** confere se `/health` responde o commit novo.

Migração de banco: aplique antes do passo 2 (ver [Banco de dados](#banco-de-dados)).
