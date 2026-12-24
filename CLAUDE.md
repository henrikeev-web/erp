@AGENTS.md

# Banguelas ERP — Diretrizes do Projeto

Sistema integrado de **cardápio online + ERP** para a **Banguelas Papinhas e Nutrição Infantil** — alimentação infantil saudável e congelada.

---

## Stack e Versões

| Tecnologia | Versão | Notas importantes |
|------------|--------|-------------------|
| Next.js | 16.4.2 | App Router, Turbopack. Leia `node_modules/next/dist/docs/` antes de qualquer código |
| React | 19.2.4 | — |
| TypeScript | 5 | `noImplicitAny: false` necessário por causa do Prisma 7 |
| Tailwind CSS | 4 | CSS custom properties, sem `tailwind.config.js` |
| Prisma | 7.10 | **Breaking changes** — ver seção abaixo |
| PostgreSQL | 16 | Via Docker em dev, VPS em produção |
| next-auth | 4.24 | Dois CredentialsProviders: `credentials` (admin) e `customer-credentials`; JWT strategy (7 dias) com conferência no banco a cada request — ver "Autenticação" |
| Node.js | 22 | Dockerfile em `node:22-alpine` (Node 20 saiu de suporte); o app roda como usuário `node`, não root |
| Zod | 4 | Usa `.issues` (não `.errors` como v3) |
| Zustand | 5 | Carrinho persistido em localStorage |
| Recharts | 3 | Gráficos no dashboard e relatórios — componentes exigem `"use client"` |
| Sharp | 0.35 | Processamento de imagens no upload (resize + WebP) |

---

## Prisma 7 — Pontos Críticos

- **Client gerado em** `src/generated/prisma/client` — nunca `@prisma/client`
- **Sem `url =`** no `datasource db` do schema — a URL vai no `prisma.config.ts`
- **Adapter obrigatório** — `@prisma/adapter-pg` + `pg` para qualquer conexão direta
- **`noImplicitAny: false`** no `tsconfig.json` — arquivos gerados têm `// @ts-nocheck`
- Para executar seed: `npx tsx prisma/seed.ts` (não ts-node)
- **`prisma db push --accept-data-loss` é bloqueado pelo Prisma 7.10 quando chamado por um agente de IA** (exige consentimento explícito do dono). Em bancos novos/descartáveis use `prisma db push` simples; migração destrutiva em dado real só com autorização do dono.
- **Sempre rodar `npx prisma generate` após mudar o schema** — apagar `.next/` e reiniciar o servidor dev; sem isso o Next.js usa chunks em cache com o client antigo e todas as rotas que usam os novos modelos retornam 500
- **Nunca usar `$queryRaw`** para queries que retornam `COUNT(*)` — PostgreSQL retorna `bigint` que não serializa para JSON. Usar `findMany` + agrupamento no servidor.
- **`WhatsAppSession` e outros modelos novos** — acessar via `(prisma.whatsAppSession as any)` por causa do `// @ts-nocheck` no client gerado

```typescript
// src/lib/prisma.ts — padrão correto para Prisma 7
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL! });
const prisma = new (PrismaClient as any)({ adapter });
```

---

## Next.js 16 — Breaking Changes Relevantes

- **`params` em rotas dinâmicas é `Promise`** — sempre usar `await params`:
  ```typescript
  export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
  }
  ```
- **`searchParams` em Server Components também é `Promise`** — idem.
- **`images: { unoptimized: true }`** configurado em `next.config.ts` — `<Image>` renderiza como `<img>` direto sem passar pelo otimizador interno (`/_next/image`). Necessário porque o otimizador buscava arquivos internamente no Next.js (porta 3000), que não enxerga uploads novos sem restart. As imagens já chegam otimizadas (WebP via Sharp no upload).

---

## Segurança — regras do projeto

Auditoria completa em **`docs/seguranca.md`** (achados, medidas, pendências, runbook de deploy). Regras para todo código novo:

- **Nunca repasse o corpo da requisição ao Prisma.** Valide por **lista de campos permitidos**: `src/lib/sanitize.ts` (`parseProductBasics`, `parseCoupon`, `parseStockMove`) ou zod com `.max()` em todo texto. `usedCount`, `unitId`, `sourceProductId`, `priceCustom`, `kind` etc. nunca vêm do cliente.
- **Rota pública nunca devolve o registro inteiro** de cliente/pedido: monte a resposta campo a campo (ver `api/checkout`). `createOrder` já omite `passwordHash`.
- **Imagem/banner/arquivo**: URLs só por `src/lib/upload-url.ts` (`isImageUrl`, `isSafeLink`, `uploadFilePath`). Apagar arquivo só em caminho validado e sem outra referência (as franquias compartilham as fotos da matriz).
- **Rota pública que cria dados ou chama serviço externo tem rate limit** (`src/lib/rate-limit.ts`: `hit`, `clientIp`, `tooManyRequests`). O IP vem do `X-Forwarded-For` escrito pelo proxy confiável (`TRUSTED_PROXY_HOPS`, padrão 1 = Traefik).
- **Sessão**: `getServerSession` já devolve a sessão conferida no banco (usuário desativado/apagado ou `sessionVersion` diferente ⇒ sem `user`). Papel e unidade vêm do banco. Quem altera senha, perfil ou ativo de um usuário deve incrementar `User.sessionVersion`.
- **Dinheiro só com prova do gateway** (ver "Gateway de Pagamento").
- **Nunca monte URL absoluta/redirecionamento com `req.url` ou `req.nextUrl.origin`**: com o servidor ouvindo em `0.0.0.0` (Docker/Coolify) o Next devolve `localhost:<porta>` ignorando o Host. Use `publicOrigin(req.headers, …)` (`lib/google-login.ts`), que só aceita o `AUTH_HOST`/subdomínios de `BASE_DOMAIN`. Redirecionamento relativo (`redirect("/x")`, `Location: /x`) é seguro. Teste: `scripts/test-google-login.ts` e a seção "login Google atrás do proxy" do e2e.
- **Cabeçalhos/CSP** ficam em `next.config.ts`. O único recurso externo do front é o Google Fonts; novo domínio externo exige ajustar a CSP.
- **Testes**: `npx next build && bash scripts/e2e-security.sh` (banco descartável + servidor + Chromium/Firefox em container Playwright) deve terminar com `TUDO OK` antes de publicar mudança de auth, checkout, pagamento, upload ou cabeçalhos. Teste de navegador do checkout: `scripts/test-checkout-pagamento-ui.ts` (dentro do e2e). Zona de entrega: `scripts/test-delivery-zone.ts` (no e2e). Scripts unitários: `scripts/test-{sanitize,upload-url,rate-limit,infinitepay,password,combo,awards,order-messages}.ts`.

---

## Multi-unidade (matriz + franquias)

Uma instalação e um banco atendem todas as unidades. `Unit` (`HQ` | `FRANCHISE`, com `slug`) é o tenant.

- **Toda tabela de negócio tem `unitId` obrigatório**: User, Customer, Category, Product, DeliveryZone, Coupon, Order, ThematicMenu, BannerSlide, WhatsAppSession. O catálogo é **por unidade** (a franquia recebe uma cópia do catálogo da matriz); estoque continua 1:1 com o produto.
- **Unicidades são compostas por unidade**: `[unitId, phone]`, `[unitId, cpf]`, `[unitId, sku]`, `[unitId, slug]` (categoria), `[unitId, code]` (cupom), `[unitId, number]` (pedido). Nunca usar `findUnique({ where: { phone } })`.
- **A unidade vem do host** (`src/proxy.ts` → header `x-unit-slug`, sempre sobrescrito): `cidade.banguelas.com.br` → `cidade`; `cardapio.*`, `www.*` e `localhost` → `matriz`. Em dev use `cidade.localhost:3000`. Ler com `getCurrentUnit()` (`src/lib/unit.ts`).
- **TODA rota nova deve escopar por unidade.** O client Prisma é `any`, então o TypeScript **não avisa** de query sem `unitId`. Helpers em `src/lib/api-auth.ts`:
  - `requireStaff(roles?)` — painel: exige SUPER_ADMIN/ADMIN/STAFF **da unidade do host** (SUPER_ADMIN acessa qualquer uma). Retorna `{ unit }` ou `NextResponse` (401/403).
  - `resolveUnit()` — rotas públicas (cardápio, checkout).
  - `requireStaffOrAgent()` — só para leitura do print-agent (Bearer por unidade).
  - `whatsappAuthOk()` / `resolveUnitBySlugParam()` — bot n8n (`?unit=slug`, padrão `matriz`). Sem `WHATSAPP_API_KEY` só é aceito fora de produção.
  - Nunca repassar o body cru ao Prisma: remover `id`, `unitId`, `brandId`.
  - Update/delete: `where: { id, unitId: unit.id }`.
- **Marca e regras de fidelidade são da rede**: qualquer unidade lê, só a matriz (`unit.type === "HQ"`) edita. **Módulo Escola/NFS-e é exclusivo da matriz.**
- **Pedido**: criar SEMPRE por `createOrder()` (`src/lib/order-service.ts`). Ele valida posse (cliente/endereço/zona/produto/cupom da unidade), preço do servidor, cupom (regras + uso atômico), estoque (baixa atômica, sem negativo), lock consultivo por unidade para o número sequencial, fidelidade e evento SSE. Tudo numa transação.
- **Checkout público**: `POST /api/checkout` (cliente + endereço + pedido numa chamada). `POST /api/pedidos` é só do painel.
- **SSE** (`/api/admin/events`) entrega só eventos da unidade do painel (`AdminEvent.unitId`).
- **Sessão de cliente** (`getCustomerSession`) só vale na unidade do JWT (`session.user.unitId`).
- **print-agent**: `PRINT_AGENT_KEY` = HMAC(`PRINT_AGENT_SECRET`, slug). Gerar com `npx tsx scripts/print-agent-key.ts <slug>`.
- **Scripts**: `prisma/backfill-unit.ts` associa dados existentes à matriz (rodar entre os dois passos de `db push` ao migrar um banco antigo). `prisma/reset-catalog.ts [slug]` só apaga a unidade informada (padrão matriz).

- **Login único do painel** (em produção desde 2026-12-24, commits `68d127a` + `85698eb`): o staff pode entrar pelo link padrão (`cardapio…/admin/login`). Depois do login a tela vai a `/admin/entrar` (`src/app/admin/entrar/page.tsx`), que lê a unidade do usuário **no banco** e redireciona ao painel dela (`unitOrigin()` em `src/lib/admin-home.ts`: origem montada só com slug + `BASE_DOMAIN`/`AUTH_HOST`, nunca com o Host da request). Com `COOKIE_DOMAIN` a pessoa chega logada; sem ele, cai no login da unidade com o aviso `?unidade=`. Staff abrindo o painel de outra unidade é levado ao `/admin/entrar` (antes: loop no login). SUPER_ADMIN fica onde está. Unidade desativada ⇒ `/admin/login?erro=unidade-inativa`. Testes na seção "login único" do e2e.
- **Pop-up de unidades no cardápio** (em produção desde 2026-12-24): `Unit.listed` = "Aparece no site" (Admin → Franquias → Gerenciar; nasce **desligado**; a matriz aparece sempre). `GET /api/unidades` (público) devolve só `slug`, `city`, `state` e `url` da matriz + franquias ativas com `listed` (matriz sem cidade no banco ⇒ "São José do Rio Preto/SP"). `src/components/storefront/UnitPicker.tsx` (no topo do `MenuClient`): com **2+ unidades** mostra a faixa "Comprando em X · Trocar"; no domínio principal (matriz), 1ª visita ⇒ pop-up obrigatório; escolha salva em `localStorage` `bgl_unidade` **do domínio principal**, que na próxima visita redireciona direto à franquia escolhida. "Trocar" numa franquia volta a `cardapio…/cardapio?trocar=1`. Carrinho cheio ⇒ confirmação e o carrinho é esvaziado. Link próprio da franquia nunca mostra pop-up. Com 1 unidade nada aparece. Teste: `scripts/test-seletor-unidade-ui.ts` (no e2e). **Pendência antiga achada**: React #418 no cardápio sempre que há carrinho salvo (contador nasce 0 no servidor), independente do pop-up.
- **Login Google (só clientes)**: o callback do OAuth só existe no `AUTH_HOST` (`NEXTAUTH_URL`). Fluxo: `/api/minha-conta/google/start` (na unidade, redireciona ao `AUTH_HOST` levando o slug; no `AUTH_HOST` grava o cookie `bg_login` {unit, returnTo}) → `/minha-conta/login/google` (`signIn("google")`) → callback → `jwt` acha o cliente por `googleId` ou e-mail verificado **na unidade do cookie** → `/api/minha-conta/google/finish` devolve à origem da unidade (destino montado no servidor; `returnTo` só aceita caminho interno). Cliente novo fica com sessão `CUSTOMER_PENDING` até `/minha-conta/completar-cadastro` (telefone): o `update()` só promove se o cliente existir na mesma unidade com o **mesmo googleId** do token. Telefone de conta com senha/Google nunca é "assumido". Em produção `COOKIE_DOMAIN=.banguelas.com.br` compartilha a sessão entre subdomínios; sem ela, cada host tem sua sessão.
- **URIs no Google Cloud**: redirect `https://<AUTH_HOST>/api/auth/callback/google` (+ `http://localhost:3000/api/auth/callback/google` em dev).

- **Dados internos do produto** (`barcode`, `ncm`, `packWeightG`, `packLengthCm/WidthCm/HeightCm` — `src/lib/product-fields.ts`): **nunca no público.** Toda consulta pública de produto usa `omit: PUBLIC_PRODUCT_OMIT` (API `/api/produtos` sem login, página `/cardapio` — que serializa o produto inteiro para o navegador — e o cardápio temático). Ao criar nova consulta pública de `Product`, incluir o `omit`. POST/PUT validam com `parseInternalFields` (EAN/GTIN com dígito verificador, NCM de 8 dígitos). `weight` (antigo) é o peso do conteúdo; `packWeightG` é o da embalagem.

Variáveis: `BASE_DOMAIN`, `AUTH_HOST`, `COOKIE_DOMAIN` (prod, `.banguelas.com.br`), `PRINT_AGENT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.

---

## Revendedores, preço de revenda e pedido manual

**REGRA DE SIGILO (inegociável): o preço de revenda (`Product.resalePrice`) só pode chegar ao navegador de um REVENDEDOR cadastrado e logado. Nunca a outro cliente, visitante, WhatsApp ou API pública.**

- **Quem é revendedor**: `Customer.type = RESELLER`. **Só ADMIN cadastra** (`POST /api/clientes` com `type`) ou muda o tipo (`PUT`), e só ADMIN define/redefine a senha (`POST /api/clientes/[id]/senha`; a senha provisória é mostrada UMA vez). O revendedor **não se cadastra sozinho**: `register`, Google (`completar`) e checkout de visitante recusam qualquer conta que não seja `RETAIL` (mesma mensagem de "conta existente", para não revelar quem é revendedor).
- **Nível de preço é decidido no servidor** por `getSessionPricing()` (`src/lib/pricing.ts`): sessão de cliente da unidade + `Customer.type` lido **do banco a cada request** (revogar vale na hora). Nunca de body, query, cookie ou header.
- **Como o preço sai**: `resalePrice` está em `INTERNAL_PRODUCT_FIELDS` → **toda consulta pública de produto usa `omit: productOmitFor(tier)`** e passa por `applyTierPricing()`, que converte para `price` (revenda, ou o normal se o produto não tiver) e **remove** `resalePrice`/`priceOriginal`. Vale para `/api/produtos`, `/cardapio` (props serializadas no HTML), cardápio temático. WhatsApp é sempre varejo. Ao criar nova consulta pública de `Product`, incluir o omit.
- **Cobrança**: `createOrder({ pricing })` — o storefront passa o nível da sessão; `BY_CUSTOMER` só no painel (pedido manual segue o tipo do cliente escolhido); `RESELLER` exige cliente `RESELLER`. Revenda: sem cupom, sem pontos de fidelidade.
- **Faturado** (`paymentMethod: "INVOICE"`, só cliente não-varejo): prazo escolhido **por pedido**, contado da data do pedido. Loja: `RESELLER_INVOICE_DAYS` (7/14/21/28, `src/lib/invoice-terms.ts`); pedido manual: 1–120. Gera `FinancialEntry` RECEIVABLE (`source: ORDER`, `sourceKey: order:<id>`). Entregar **não** marca como pago; baixar a conta a receber atualiza o `Payment`; cancelar o pedido cancela a conta a receber. Total 0 (100% de desconto) não gera conta e nasce quitado.
- **Pedido manual** (`/admin/pedidos/novo`, `POST /api/pedidos`, qualquer staff): cliente existente ou novo, desconto em % (≤ 100) ou valor sobre o **pedido inteiro (itens + frete)** — não acumula com cupom —, já **entra em produção** (`initialStatus`), `createdBy` e `discountNote` gravados, opção "já recebido".
- **Carrinho** (localStorage): `syncPrices` realinha os preços a cada carga do cardápio e o carrinho é limpo ao sair — preços de revenda não ficam no navegador do próximo usuário. O servidor sempre recalcula.
- `passwordHash` nunca vai em respostas (`omit`).
- Testes que valem repetir ao mexer aqui: varrer `/api/produtos`, `/cardapio`, `/api/whatsapp/cardapio`, `/minha-conta/*` como visitante e cliente comum (com headers/cookies forjados) procurando o valor e `resalePrice`.

---

## Franquias (gestão da rede)

`/admin/franquias` — **só administrador da MATRIZ** (`requireHQAdmin`; a franquia recebe 403). Uma franquia é uma `Unit` `FRANCHISE`. **Cadastrar franqueado** (`POST /api/franquias`, também via Clientes → Novo → Franqueado) cria de uma vez, numa transação: a unidade (**link de acesso** = `slug`, em `slug.BASE_DOMAIN`), o franqueado como `Customer` `FRANCHISEE` da matriz (`franchiseUnitId`), os **usuários do painel da franquia** (ADMIN/STAFF, senha provisória exibida UMA vez; login em `slug.dominio/admin/login`) e — opcional — a cópia do catálogo. Se qualquer dado conflitar (link, e-mail, telefone, CPF/CNPJ) nada fica criado.

- **Link**: slug validado (`isValidSlug`) e não pode ser reservado (`RESERVED_SLUGS`: www, cardapio, admin, api, matriz…); não muda depois. Desativar a franquia derruba o link na hora (`clearUnitCache`); nada é apagado.
- **Usuários** (`/api/franquias/[id]/usuarios`): criar, redefinir senha, ativar/desativar, mudar perfil — só pela matriz. A franquia **nunca fica sem administrador ativo**. `User.email` é único na rede.
- **Catálogo** (`src/lib/catalog-sync.ts`): a franquia tem a sua **cópia** (`Product/Category` com `unitId` próprio, ligada por `sourceProductId`/`sourceCategoryId`). `syncCatalogToUnit` cria o que falta e atualiza conteúdo (nome, descrição, ingredientes, categoria, fotos, combos), **sem tocar** em estoque (nasce zerado), preço de revenda, nem preço personalizado (`priceCustom`). Matriz desativa → franquia desativa (reativar é da franquia). Dispara **sozinho** (`scheduleCatalogSync`, agrupa 2,5 s) após qualquer alteração de produto/categoria/combo/foto NA MATRIZ — toda rota nova que altere o catálogo da matriz deve chamá-lo — e manualmente em Gerenciar → Sincronizar.
- **Na franquia**: produto/combo copiado da rede só aceita **preço**, ativo e destaque (o resto vem da matriz e seria sobrescrito); mudar o preço marca `priceCustom`. Produtos criados localmente (sem `sourceProductId`) são livres. Estoque, pedidos, clientes, financeiro, entregadores e zonas são da franquia.
- **Visibilidade no menu**: Franquias e Escola/NFS-e só na matriz (`hqOnly`).

---

## Combos personalizados

Combo = `Product` com `kind: COMBO`: **preço fixo**, **quantidade EXATA** (`comboSize`, ex.: 20) e uma lista de produtos do cardápio (`ComboItem`, com `maxQty` opcional por produto). O cliente distribui a quantidade entre os produtos; sem limite indicado, vale qualquer quantidade até completar o total. Cadastro em `/admin/combos` (qualquer staff).

- **Regras** em `src/lib/combo.ts` (módulo puro, usado pelo servidor e pelo construtor da loja): `validatePicks` (soma exata, limite por produto, sem estoque, produto de fora), `isComboAvailable`, `validateComboDefinition` (os limites precisam permitir fechar a quantidade). Teste: `npx tsx scripts/test-combo.ts`.
- **Pedido** (`createOrder`): item de combo traz `combo: [{productId, quantity}]` (por unidade do combo). Cada combo é linha própria (não funde). Preço = `Product.price` do combo — **sem preço de revenda** (revendedor paga o preço do combo; `applyTierPricing` e o PUT de produto ignoram `resalePrice` em combo). O que foi escolhido fica em `OrderItemComponent` (já multiplicado pela quantidade da linha).
- **Estoque**: baixa dos produtos INDIVIDUAIS, **somando tudo que o pedido consome por produto** (avulsos + componentes de todos os combos) numa checagem atômica; combo não tem `StockItem`. Sem estoque suficiente → 409 e o pedido inteiro é desfeito.
- **Cardápio**: produtos COMBO recebem `combo: { size, available, options[] }` (`src/lib/combo-data.ts`) só com nome, limite, estoque e foto — **nenhum preço de componente**. Produto sem estoque aparece apagado com "sem estoque"; combo sem como ser montado fica "esgotado". WhatsApp não vende combo (fora do cardápio do bot; pedido é recusado).
- **Carrinho**: cada combo montado é uma linha (`lineId`, `combo`, `comboSummary`, quantidade fixa 1). Funções de produto simples ignoram linhas de combo.
- **Produção/expedição**: a cozinha prepara os **componentes**, não "o combo" — lista consolidada do kanban, romaneio, tela do pedido, impressora térmica e histórico do cliente mostram a composição. Ao criar telas que listem itens de pedido, incluir `components`.
- **Cancelar pedido devolve o estoque** (avulsos + componentes de combo) na mesma transação (`restoreOrderStock`), registra movimentação IN "Cancelamento do pedido #N", cancela o pagamento pendente e a conta a receber do faturado. A troca de status é reivindicada atomicamente: cancelamentos simultâneos devolvem uma vez. Pedido entregue não cancela; cancelado não reabre.

---

## Entregadores

Cadastro em `/admin/entregadores` (abas Relatório e Cadastro) — **só ADMIN**; o entregador **não acessa o sistema**. STAFF apenas escolhe o entregador no pedido (`GET /api/entregadores` sem PIX/CPF).

- **Pagamento**: por entrega, valor por **região** em `DeliveryZone.courierFee` (só ADMIN define; o custo já está dentro da taxa cobrada do cliente). Ao escolher o entregador o valor é **copiado para `Order.courierFee`** (snapshot: reajustar a zona depois não muda entregas passadas; trocar de entregador mantém o valor original).
- **Regra do servidor** (`PATCH /api/pedidos/[id]`, `createOrder`): pedido de **ENTREGA** não vai para `IN_PRODUCTION`/`READY`/`DISPATCHED`/`DELIVERED` sem entregador → 409 `code: "COURIER_REQUIRED"`. Retirada não usa (400 se informar). Pedido manual de entrega exige `courierId`. Não troca entregador de pedido entregue/cancelado. UI: `useOrderStatus` (`CourierPicker.tsx`) abre o seletor sozinho ao receber o `COURIER_REQUIRED` — usado na lista de pedidos, kanban de produção e página do pedido. Toda nova tela que mude status deve usá-lo.
- **Relatório**: entregas **ENTREGUES** por dia da entrega em **horário de Brasília** (`brDate`/`brRange` em `src/lib/courier.ts`; a coluna é `timestamp` sem fuso, guarda UTC). Sem dados do cliente (só bairro) — o relatório imprimível (`/api/entregadores/[id]/relatorio`) é entregue ao entregador. Mostra taxa cobrada × custo.
- **Financeiro diário**: `syncCourierPayables` fecha os dias **já encerrados**: uma conta a pagar por (entregador, dia) — `source COURIER`, `sourceKey courier:<id>:<dia>`, centro de custo "Entregadores", vencimento no dia. Dia corrente entra na virada. Idempotente, sob demanda (financeiro/relatório, no máx. a cada 30 s/unidade), **sem cron**, janela de 90 dias. Conta ABERTA é recalculada/removida se as entregas mudarem; **PAGA ou CANCELADA nunca é tocada**; valor/vencimento não são editáveis (vêm da origem); não exclui (cancela).
- **Terceirizados** (Logical, Uber…; `Courier.thirdParty`, 2026-10-23): botão **+ Novo terceirizado** ao lado de "+ Novo entregador" (`POST /api/entregadores` com `thirdParty: true`, só o **nome** — telefone/CPF/PIX enviados são ignorados; nome duplicado ⇒ 409). É um `Courier` comum para o resto do sistema: escolhido no pedido, custo pelo valor da **região** copiado para `Order.courierFee`, conta a pagar diária por (entregador, dia). Etiqueta "Terceirizado" na lista, no seletor do pedido e no relatório, que mostra o custo **separado** (próprios × terceirizados). `thirdParty` só nasce pelo POST (não está em `courierSchema`; o PATCH não troca o tipo). **Limitação**: o custo é o da região (estimativa), não o valor real de cada corrida; custo real por entrega foi proposto e não implementado.
- **SIGILO**: `courierFee`/`courierId`/`createdBy`/`discountNote` são internos. Zonas públicas e `/api/cep` usam `omit: { courierFee: true }`; `/api/zonas-entrega?todas=true` (painel) só devolve o custo a ADMIN; histórico do cliente e resposta do checkout removem os campos do pedido. Ao criar rota pública que devolva zona ou pedido, aplicar o `omit`.

---

## Financeiro (contas a pagar / a receber)

Tela `/admin/financeiro` (abas: Resumo, A pagar, A receber, Recorrentes, Fornecedores, Centros de custo). **Só ADMIN/SUPER_ADMIN** (`requireStaff(["SUPER_ADMIN","ADMIN"])` nas APIs e guarda no servidor na página); STAFF não vê. Tudo por unidade.

- **Modelos**: `FinancialEntry` (a pagar e a receber num só: `type` PAYABLE|RECEIVABLE; `status` OPEN|PAID|CANCELLED; "vencido" é calculado = OPEN com `dueDate` < hoje), `RecurringEntry` (modelo da recorrência), `Supplier`, `CostCenter`. `FinancialEntry.source` (MANUAL|RECURRING|ORDER|COURIER) + `sourceKey` (único por unidade) tornam a geração automática idempotente — usar para os repasses de entregador e pedidos faturados.
- **Datas** são "só data" (`@db.Date`), aritmética **em UTC** (`src/lib/financeiro.ts`), e "hoje" é o dia em **America/Sao_Paulo** (`BUSINESS_TZ`), não o do servidor. Filtros de período de pedidos usam `-03:00`.
- **Recorrência**: `every` + `period` (DAY|WEEK|MONTH|YEAR) — a UI expõe Semanal/Mensal/Anual/Personalizada (a cada N…). Cada cobrança é calculada a partir da data inicial (dia 31 mensal → último dia dos meses curtos, sem "grudar" no 28). `materializeRecurring(unitId)` gera até hoje + 60 dias, é idempotente (`@@unique([recurringId, dueDate])`) e roda em toda consulta de lançamentos/resumo — **não há cron**.
- **Editar recorrência**: mudar valor/descrição/vínculos atualiza as cobranças em aberto de hoje em diante (sobrescreve edição individual); mudar frequência/datas ou pausar remove só as **estritamente futuras** em aberto e regenera. Pagas, vencidas e a que vence hoje não são tocadas.
- **Regras**: lançamento pago fica travado (reabrir para editar); ocorrência de recorrência e lançamentos automáticos **não se excluem** (recriaria) — cancelar; só MANUAL não pago pode ser excluído. Fornecedor/centro de custo com histórico são desativados em vez de excluídos. Parcelamento: `amount` é o total, dividido igualmente com a última parcela absorvendo os centavos.
- **Pendente**: visão consolidada da matriz (todas as unidades) virá com o dashboard das franquias; integrar repasse de entregadores (item 4) e faturamento de revendedores (item 6) via `source`/`sourceKey`.

---

## Rede de franquias: reposição, avisos, premiações e dashboard

- **Reposição** (`/admin/reposicao`, só ADMIN de franquia; `/api/reposicao/*`): a franquia pede produtos à matriz. O pedido nasce **na matriz** (`unitId` da matriz) em nome do franqueado (`Customer FRANCHISEE.franchiseUnitId`), com `priceTier FRANCHISE`: preço `franchisePrice → resalePrice → price` (**franchisePrice é sigiloso**: está em `INTERNAL_PRODUCT_FIELDS` e nunca é copiado para a franquia nem devolvido em rota pública), sem cupom, sem pontos, sem combo. Pagamento faturado (7/14/21/28 dias → conta a receber na matriz) ou PIX. A matriz atende pelo fluxo normal (lista tem filtro/etiqueta "Reposição"). **Ao marcar ENTREGUE**, `receiveReplenishment` dá entrada no estoque da franquia (mapeia por `sourceProductId`; sincroniza o catálogo se o produto ainda não existir lá); idempotente via `Order.restockedAt` reivindicado na mesma transação; cancelar antes de entregar só devolve o estoque da matriz. Também há histórico, "repetir pedido", lançamentos (produtos da matriz com menos de 45 dias) e "mais pedidos pelas outras franquias" (só produto e nº de franquias — **nunca identifica a franquia**).
- **Avisos** (`/admin/avisos` na matriz; `Announcement`): `POPUP` abre ao entrar no painel da franquia (uma vez **por usuário**, até "Entendi") e `NOTICE` fica no sino (`AnnouncementsHost`, montado em `layout.tsx` só para franquias). Para todas as franquias ou só as escolhidas; janela de datas; "lido por X de Y". `/api/meus-avisos` devolve só o que a unidade pode ver.
- **Premiações** (`/admin/premiacoes`; `Award`/`AwardGrant`): meta por **nº de pedidos** ou **faturamento**, janela opcional, prêmio em texto. Conta pedidos da franquia **não cancelados**; a conquista é registrada uma vez por (premiação, franquia) no instante em que a meta foi cruzada (`computeProgress`, teste: `npx tsx scripts/test-awards.ts`) e gera **pop-up de parabéns** só para aquela franquia. Avaliada a cada pedido da franquia (`createOrder`, sem atrasar o pedido), ao criar/editar a premiação e em "Reavaliar agora". Editar a meta ou cancelar pedidos **não revoga**. A matriz marca "prêmio entregue". A franquia só vê o próprio progresso.
- **Dashboard da rede** (`/admin/rede`, só admin da matriz; `/api/rede/dashboard`): por unidade, no período e comparado ao anterior de mesmo tamanho — vendas, pedidos, ticket, cancelamento, clientes novos, estoque baixo, financeiro em aberto/vencido e série diária. **Venda = pedido de consumidor não cancelado; a reposição (`priceTier FRANCHISE`) fica à parte** e não conta como venda da matriz nem da franquia.

---

## Ambiente de demonstração (navegar por tudo sem tocar em produção)

`prisma/demo.ts` popula um banco **local de teste** com dados de todas as funcionalidades (revendedor, combo, entregadores com relatório, financeiro, pedido cancelado, franquia "Ribeirão Preto" com usuários). **Recusa rodar** se `DATABASE_URL` não for local com nome contendo demo/dev/test.

```bash
docker exec erp-dev-db psql -U postgres -c "create database erp_demo"      # container postgres local de teste (porta 5433)
export DATABASE_URL=postgresql://postgres:dev@localhost:5433/erp_demo
npx prisma db push && npx tsx prisma/seed.ts && npx tsx prisma/demo.ts      # imprime os logins (senha demo1234)
npx next build
env DATABASE_URL=$DATABASE_URL NEXTAUTH_URL=http://localhost:3000 NEXTAUTH_SECRET=demo BASE_DOMAIN= AUTH_HOST= COOKIE_DOMAIN= npx next start -H 127.0.0.1 -p 3000
```
Acesso de fora: túnel SSH `ssh -L 3000:127.0.0.1:3000 usuario@servidor` e abrir `http://localhost:3000` (matriz) e `http://ribeirao.localhost:3000` (franquia; Chrome/Edge/Firefox resolvem `*.localhost`). As variáveis `BASE_DOMAIN`/`AUTH_HOST`/`COOKIE_DOMAIN` ficam vazias no demo (localhost).

---

## Segunda etapa — em produção desde 2026-09-30

A "segunda etapa" (branch `feat/planejamento`, mergeada na `main` no commit `b3ad880`) entrou em produção em 2026-09-30. Antes dela a produção rodava o commit `d41e18c` (loja + ERP de UMA unidade). Tudo abaixo foi implementado e está no ar:

- **Multi-unidade** (matriz + franquias, um banco só) e links por cidade (`cidade.banguelas.com.br`).
- **Login Google** no domínio principal com retorno seguro.
- **Combos personalizados**, **pedido manual** com desconto, **financeiro** (a pagar/receber, recorrência, fornecedores, centros de custo), **entregadores** (pagos por entrega, relatório, conta a pagar diária), **campos internos do produto** (código de barras, NCM, peso/dimensões), **revendedores** (preço de revenda sigiloso, faturamento por pedido), **filtro por período** nos pedidos e **cancelamento devolvendo estoque**.
- **Franquias**: cadastro do franqueado com link e usuários, dashboard da rede, reposição (pedidos à matriz, histórico, repetir, lançamentos, mais pedidos), avisos/pop-ups, premiações, sincronização de catálogo e preço próprio.
- Detalhes de cada módulo estão nas seções acima (Multi-unidade, Revendedores, Franquias, Combos, Entregadores, Financeiro, Rede).
- **Pendente da etapa**: teste dos pop-ups em navegador real; DNS curinga + certificado para as franquias. (Webhook da InfinitePay verificado e integração de pagamento: feitos em 2026-10-17, ver abaixo.)

### Migração do banco de produção (2026-09-30)
O banco antigo não tinha `unitId`. Aplicada em 3 passos, numa única transação, com o app parado (scripts em `docs/migracao-multiunidade/`):
1. `1-adiciona-estrutura.sql` — tabelas/colunas novas, `unitId` ainda opcional.
2. `2-preenche-dados.sql` — cria a unidade `matriz` (HQ) e associa TODOS os dados existentes; aborta se sobrar linha sem unidade.
3. `3-torna-obrigatorio.sql` — `unitId` obrigatório + uniques compostos por unidade.
Foi ensaiada antes numa cópia restaurada do backup (resultado: schema idêntico ao final, 93 produtos/12 clientes/1 usuário/1 zona preservados). **Não use `prisma db push` para migrar um banco antigo**: ele pediria para apagar dados.
**Atenção**: o `CMD` do Dockerfile roda `npx prisma db push && npm start`. Se o schema mudar de forma destrutiva, o deploy pode falhar ou pedir confirmação — migre o banco à mão antes de subir.
**Rollback**: restaurar o dump `producao-pre-go-20260930-190159.dump` e redeployar o commit `d41e18c`.

---

## Atualização 2026-10-17 — segurança e pagamento online (em produção, commit `7848096`; depois `7cb10b6`)

Auditoria de segurança do sistema e integração da InfinitePay. Detalhes: **`docs/seguranca.md`** e **`docs/pagamentos-infinitepay.md`**.

- **Pagamento online (InfinitePay)** com **uma InfiniteTag por unidade** (`Unit.infinitepayHandle`, Admin → Configurações). Confirmação por `payment_check` (webhook e página `/pedido/retorno`), idempotente. Sem tag ⇒ só pagamento na entrega. **Tag da matriz cadastrada e checkout externo ativado em 2026-10-17; pagamento real funcionando.**
- **Correções críticas**: webhook que aceitava qualquer pedido como pago; checkout público que devolvia hash de senha/CPF/e-mail do cliente; exclusão arbitrária de arquivos por URL de imagem/banner.
- **Endurecimento**: dependências e Node 22; container sem root; rate limit; CSP e cabeçalhos; revogação imediata de sessão (`User.sessionVersion`); validação de entrada por lista de permitidos; NFS-e restrita ao domínio da GISS; compose sem senha embutida e portas só em `127.0.0.1`.
- **Cupons**: agora dá para **editar** (lápis na lista). Datas do cupom valem o dia inteiro em Brasília.
- **Produtos**: o botão **Novo produto** passou a funcionar (cria e segue em modo edição para adicionar fotos; estoque nasce em 0).
- **Pendente**: verificação de telefone/e-mail no cadastro de cliente (precisa de canal de envio: WhatsApp via n8n ou SMTP); teste manual do login Google; backup agendado do banco; trocar senhas padrão/confirmar `NEXTAUTH_SECRET` forte em produção; `node-forge` sem correção (não explorável).

### Correções de 2026-10-17 (tarde) — em produção, commit `93ef8bb`

- **Login Google atrás do proxy** (`5a2994d`): redirecionamentos usam `publicOrigin()` (nunca `req.url`), senão iam para `https://localhost:3000`.
- **"Sessão inválida" ao completar o cadastro Google** (`6ee3147`): `api/minha-conta/google/completar` lia o cookie `next-auth.session-token`, mas com `NEXTAUTH_URL` https o next-auth grava `__Secure-next-auth.session-token`. O nome agora segue a regra do next-auth (`COOKIE_DOMAIN` ou `NEXTAUTH_URL` https). `getToken` lê `req.cookies` (objeto), não o cabeçalho: passar um `Request` devolve `undefined`.
- **Checkout** (`93ef8bb`): botões selecionados (Delivery/Retirada/pagamento) em laranja sólido com anel e ✓; endereço salvo sem zona reconfere o CEP e mostra "Sem entrega para este endereço".
- **Pagamento: erros vistos em produção** (detalhes em `docs/pagamentos-infinitepay.md`): `404 external_checkout_not_enabled` (ligar o *Checkout externo* no app da InfinitePay) e `422 Total price must be greater than 1` (total do pedido abaixo de ~R$ 1,00, ex.: cupom de 99% em teste). A página da InfinitePay **não pode ser embutida em iframe** (`X-Frame-Options: SAMEORIGIN`, `frame-ancestors` só deles): o cliente é redirecionado.
- **Pendente novo**: ~~o servidor aceita delivery sem zona~~ (resolvido em 2026-12-21: zonas reais por raio cadastradas e `api/checkout` exige zona, ver "Taxa de Entrega por Distância"); avisar no checkout quando o pagamento online ficar abaixo de R$ 1,00; pedidos de teste #1–#3 (cupom TESTE99) ainda abertos.

---

## Atualização 2026-10-23 — impressão automática e terceirizados (em produção, commit `9632432`)

- **Impressão automática de pedidos** (`print-agent/`, Epson TM-T20, 80 mm): imprime em **2 vias** (`PRINT_COPIES`, padrão 2) no `order_new` se o pagamento não for online e no `order_confirmed` (online, após o gateway aprovar); sem duplicar, com fila de nova tentativa. Cupom no modelo do sistema anterior. Guia completo: **`docs/impressao-automatica.md`**; resumo técnico na seção "Impressora Térmica — Print Agent".
- **Terceirizados** no cadastro de entregadores — ver "Entregadores". Coluna nova `Courier.thirdParty` (padrão `false`, sem perda de dados; aplicada pelo `prisma db push` do deploy).
- `GET /api/pedidos/[id]` agora inclui `courier: { name }` (só o nome, sem PIX/CPF) para o cupom.
- **Deploy** feito pela API do Coolify (backup `pre-deploy-20261023-1719.dump` antes). Pelo mesmo motivo do runbook: **nunca encerrar processos do host por nome** (`next-server`) — o app de produção e o Supabase Studio aparecem no `ps` do host e um `kill` por padrão os derrubou (502 por minutos em 2026-10-23); mate só o PID que você iniciou.
- **Pendente**: reinstalar a máquina da loja com o zip novo (2 vias), pedido real imprimir sozinho + reinício do PC, conferir o visual do botão de terceirizados; custo real por entrega terceirizada (decisão do dono).

---

## Histórico do Goomer (importado em 2026-11-13, em produção no commit `5f2f90a`)

O Banguelas vendia pelo Goomer (loja 20863; o iFood não é mais ativo). Todo o histórico foi importado na produção: **12.957 pedidos** (jun/2020 → nov/2026), 69.993 itens, 2.433 clientes novos e os pagamentos. Cada mês foi conferido (pedidos, cancelados, faturamento) contra o relatório do próprio Goomer.

- **Campos novos** (`docs/migracao-goomer/1-adiciona-campos.sql`, só colunas/índices): `Order.source`, `Order.externalId`, `Order.historico` e `Customer.source`, `Customer.externalId`, com unique `[unitId, source, externalId]`. Têm de continuar no `schema.prisma`, senão o `db push` do deploy tenta removê-los.
- **Número do pedido legado é NEGATIVO** (-1 = mais antigo … -12957, ordem cronológica) e a tela mostra **"0.N"**: toda tela que exibir `order.number` deve usar `orderNo()` (`src/lib/utils.ts`). Pedidos novos seguem 1, 2, 3… (`createOrder` usa `Math.max(último, 0) + 1`).
- **Pedido importado** (`historico = true`, `source = "goomer"`): só INSERTs, sem estoque, fidelidade, impressão, SSE ou WhatsApp. Status DELIVERED (ou CANCELLED); os "aceitos" no Goomer viram DELIVERED com a observação "status no Goomer: aceito". Pagamento com `gatewayId` = id da transação (pagos no app) e `gatewayData` com a categoria original.
- **Clientes** casados por telefone só com dígitos (sem 55); os importados nascem **sem nenhuma notificação ligada** e sem carteira de fidelidade. Cliente que já existia no ERP é reaproveitado, sem alteração.
- **Produtos**: item sem equivalente exato no catálogo vai para o produto **inativo "Legado Goomer"** (`gm_legado`, não aparece no cardápio); nome e preço originais ficam no `OrderItem`. Não há casamento aproximado.
- **Não migrados**: programa de fidelidade do Goomer (201 participantes, regra própria) e os 9 cupons; o uso histórico do cupom fica em `Order.couponCode`. A API do Goomer não separa adicionais/complementos dos itens.
- **Importador**: `scripts/import-goomer.ts` — `npx tsx scripts/import-goomer.ts <catalogo.txt>` simula e confere os totais; com `--sql <pasta> [--mes AAAA-MM]` gera um `.sql` por mês (transação única, idempotente por `ON CONFLICT DO NOTHING`), que se aplica com `docker exec -i <banco> psql`. O `catalogo.txt` é a saída de `select id|name from "Product"`.
- **Dados brutos** em `goomer-export/` (JSON extraído da API interna do painel do Goomer pelo navegador do dono, só leitura; contém dados pessoais — está no `.gitignore` e no `.dockerignore`, nunca no Git nem na imagem). Chaves: `order.id` (único) → `externalId`; `idOrdersResource` = `partnerUniqueId` da transação.
- **Backups**: `/root/backups/pre-goomer-20261113-1723.dump` (antes da importação) e `pre-deploy-20261113-1835.dump`.

### Goomer em tempo real (Open Delivery, 2026-11-19)

A loja continua **operando no Goomer** (aceitar, despachar); o ERP só **acompanha** (decisão do dono: sem kanban, fidelidade nem impressão; o estoque passou a baixar em 2026-12-22, ver abaixo).

**Baixa de estoque dos pedidos do Goomer (desde 2026-12-22, pedido do dono: o estoque passa a ser gerenciado no ERP; o Goomer não controla estoque e será desligado em breve).**
- `ingestOrder` baixa o estoque dos itens na mesma transação (`deductGoomerStock`): movimentação `OUT`, motivo "Pedido Goomer", `reference` = id do pedido. **Não recusa por falta**: a venda já aconteceu, o saldo pode ficar **negativo** (sinal para contar). Produto sem controle de estoque, "Legado Goomer" e combo (a API não diz o que foi escolhido) não baixam.
- `CANCELLED` "reivindica" o cancelamento (`updateMany` com status ≠ CANCELLED) e devolve **só o que o pedido baixou** (soma das movimentações com `reference` = pedido); pedido antigo, sem baixa, não gera entrada.
- **Casamento de nomes** (`productMatcher` em `goomer-od-map.ts`): exato → sem marcas de promoção → apelidos (`GOOMER_ALIASES`) → sem palavras de ligação ("de", "com", "e"…), este só com par único. Nome novo que caia no "Legado Goomer": acerte o nome no Goomer/ERP ou acrescente um apelido.
- **Retroativo**: `npx tsx scripts/goomer-baixa-estoque.ts [--desde ISO] [--aplicar]` (sem `--aplicar` só simula) baixa os pedidos do Goomer posteriores ao último ajuste (contagem) de cada produto e nunca antes de `--desde` (padrão: início da contagem de 21/12 10:39); casa de novo itens do "Legado Goomer"; pula pedido que já tem movimentação (idempotente). Aplicado na produção em 2026-12-22.
- Movimentação manual de estoque passou a gravar `createdBy` (quem fez).
- Teste: `npx tsx scripts/test-goomer-estoque.ts` (com banco; também no `e2e-security.sh`).

- **Serviço** `src/lib/goomer-od.ts`, ligado por `src/instrumentation.ts` ao subir o app (mesmo processo ⇒ o SSE chega ao painel). Consulta `GET /v1/events:polling` a cada `GOOMER_OD_POLL_SECONDS` (padrão 30 s, mín. 15). `CREATED` ⇒ `GET /v1/orders/{id}` e grava; `CANCELLED` ⇒ cancela o pedido e o pagamento; outros eventos só vão para o log. **Só confirma o evento (`POST /v1/events/acknowledgment`) depois de gravar**; erro ⇒ o evento volta na próxima consulta. **Nunca** chama confirm/dispatch/cancel no Goomer.
- **Pedido gravado** já como `DELIVERED`, `source='goomer'`, `externalId` = **UUID do Open Delivery** (o histórico usa o id numérico da API interna: não se cruzam), `historico=false`, número negativo continuando a sequência do histórico ("0.N"), observação `Goomer #000N (tempo real)`. Cliente por telefone (existente não é alterado, só `lastOrderAt`; novo nasce sem notificações); produto pelo nome normalizado (mesma regra do importador) ou "Legado Goomer". Pagamento `PAID` (pré-pago ⇒ `ONLINE_*`; na entrega ⇒ método da maquininha/dinheiro, com troco). Idempotente por `[unitId, source, externalId]` + lock do número.
- **SSE**: evento `order_external` — `/admin/pedidos` recarrega; o print-agent ignora (não imprime).
- **Confirmação em lotes de 50** (2026-12-22): de 26/11 a 22/12 a fila cresceu até ~1.400 eventos (o Goomer passou a emitir `DELIVERED`/`CONFIRMED`) e a confirmação única passou a dar **HTTP 400**, então a fila nunca esvaziava (os pedidos continuavam entrando, pois a gravação vem antes). A fila foi conferida (os 303 `CREATED` já estavam no ERP) e confirmada à mão em 22/12.
- **Limite do Goomer**: consultar a cada 10 s (mais a busca do pedido) deu **HTTP 429**. O serviço pausa pelo `Retry-After` (ou 60 s) e não busca de novo pedido já gravado.
- **Comportamento observado** (19/11): o Goomer **só emite `CREATED`** — aceitar no gestor não gera evento — e só entrega pedidos **criados depois que a credencial foi gerada**. Ainda não se viu um `CANCELLED` real (conferir o log no primeiro cancelamento).
- **Variáveis**: `GOOMER_OD_ENABLED=1` (liga o serviço; **só no Coolify** — um `next start` local carrega o `.env` com a credencial e, sem essa trava, confirmaria eventos roubando pedidos da produção), `GOOMER_OD_CLIENT_ID`, `GOOMER_OD_CLIENT_SECRET` (gerados no Goomer em Integrações → Apps & integrações → PDV → Open Delivery). Opcionais: `GOOMER_OD_UNIT_SLUG` (padrão `matriz`), `GOOMER_OD_MERCHANT_ID` (`20863`, recusa pedido de outra loja), `GOOMER_OD_BASE_URL`, `GOOMER_OD_POLL_SECONDS`, `GOOMER_OD_ACK=0` (teste: grava sem confirmar).
- **Uma credencial = um consumidor.** Se o app de produção e um teste local confirmarem eventos com a mesma credencial, um "rouba" o evento do outro: teste sempre com `GOOMER_OD_ACK=0`.
- **Testes**: `npx tsx scripts/test-goomer-od.ts [pedido.json]` (conversão, sem banco); `npx tsx --env-file=.env scripts/goomer-od-probe.ts` (sonda só leitura, salva o JSON bruto em `/root/goomer-probe/`, que tem dados pessoais).
- **Lacuna preenchida (2026-11-19)**: os 71 pedidos de 13/11 11h41 → 19/11 9h43 (R$ 10.598,99, conferido com o Goomer) vieram de nova exportação (`goomer-export/novo/`) pelo modo lacuna do importador (`--arquivo … --de … --ate …`): numerados 0.12970–0.13040 (depois dos de tempo real), `historico=true`, pulando pedido que já tenha par em tempo real (mesmo telefone e total, ±2 min — os 9 pedidos posteriores casaram 100%). Backup antes: `/root/backups/pre-lacuna-goomer-20261119-1437.dump`.

---

## Mensagem automática no WhatsApp por pedido (em produção desde 2026-11-19, commit `fa80159`)

Ao entrar um pedido, o cliente recebe uma mensagem pelo número da Banguelas na Evolution API (`src/lib/order-messages.ts`). Configuração em **Admin → Configurações → Mensagem automática no WhatsApp** (só admin da matriz; `AutoMessageConfig` por unidade, nasce **desligada** com os textos da campanha "Natal que Acolhe").

- **Regra**: valor = `total − deliveryFee` (com desconto, **sem frete**). Abaixo de `threshold` (padrão R$ 120) ⇒ `messageBelow`; **igual ou acima** ⇒ `messageAbove`. `[nome]` = primeiro nome ("Cliente Goomer"/vazio ⇒ "Olá!").
- **Disparo**: `scheduleOrderMessage()` depois da transação em `createOrder` (cardápio, pedido manual, bot) e em `ingestOrder` do Goomer (só pedido novo). Melhor esforço: não atrasa nem derruba o pedido.
- **Fica de fora**: franquias, `historico`, reposição/revenda (`priceTier ≠ RETAIL`), cliente não varejo, cancelado, pedido com mais de 6 h, telefone inválido. **Não respeita `notifWhatsapp`** (decisão do dono: quem comprou recebe).
- **Uma por pedido**: `Order.autoMsgAt` reivindicado atomicamente; `Order.autoMsgStatus` = `SENT` ou `FAILED: <motivo>` (2 tentativas). A tela mostra os últimos envios e tem botão de teste (10/10 min).
- **Variáveis**: `EVOLUTION_API_URL` (`https://api.mynano.com.br`), `EVOLUTION_API_KEY`, `EVOLUTION_INSTANCE`. Sem elas nada é enviado (a tela avisa).
- **Deploy 2026-11-19**: backup `/root/backups/pre-deploy-20261119-2147.dump` (restauração conferida). Instância `Banguelas` conectada (`GET /instance/connectionState/Banguelas` ⇒ `open`, consulta só leitura que serve para validar a chave). **Pendente**: o dono testar as duas mensagens pelo botão de teste e clicar em "Salvar e ligar" (está desligada); depois acompanhar "Últimos envios". As respostas dos clientes ("é só responder aqui") chegam no WhatsApp da loja: confirmar que nenhum bot do n8n responde automaticamente nesse número.
- Testes: `npx tsx scripts/test-order-messages.ts`. Colunas novas (`Order.autoMsgAt/autoMsgStatus`, tabela `AutoMessageConfig`) são aditivas: o `db push` do deploy aplica sem perda.

---

## Agenda de produção (2026-12-22, em produção — commit `0978303`)

- **Deploy** 2026-12-22 (backup `pre-deploy-20261222-1956.dump`); tabelas criadas pelo `db push` do deploy. A agenda começou vazia: a aba do site só aparece quando a equipe lançar a rotina em "Rotina da semana". Pedido de cliente; encomenda/reserva antecipada ficou para depois (decisão do dono).
Pedido de cliente: saber em que dia cada prato é preparado. **Não confundir** com `/admin/producao` (kanban dos pedidos).
- **Modelos** (aditivos, o `db push` do deploy aplica sem perda): `ProductionRoutine` (unidade + produto + `weekday` 0=dom…6=sáb), `ProductionEntry` (ajuste de uma data: `extra` = só nesse dia, `skipped` = prato da rotina que não sai nesse dia, `producedQty/At/By`), `ProductionDayOff` (folga, `reason` aparece no site). Datas `@db.Date` em "AAAA-MM-DD" no fuso de São Paulo (`src/lib/production.ts`: `todaySP`, `buildAgenda`, `publicAgenda`).
- **Painel** `/admin/agenda-producao`: "Próximos dias" (qualquer staff: incluir/tirar prato numa data, folga, **Produzido**) e "Rotina da semana" (só ADMIN/SUPER_ADMIN; `PUT /api/producao/rotina`).
- **Produzido** (`POST /api/producao/produzido`): só hoje ou até 14 dias atrás, prato tem de estar na agenda do dia; soma ao estoque com `StockMovement` `PRODUCTION` (`reference` = id do `ProductionEntry`, `createdBy`). Clique duplo não soma duas vezes (claim por `producedQty: null`); cliques simultâneos num dia **sem** lançamento colidiam na criação do `ProductionEntry` (P2002 ⇒ 500): desde `562ce3e` (2026-12-24, em produção) a rota repete até 3× e o segundo clique recebe 409 "já produzido". `DELETE` desfaz (movimento `PRODUCTION` negativo). Prato já produzido não sai da agenda (409).
- **Site** `GET /api/agenda-cozinha` (público): próximos 7 dias, só prato e dia — nunca quantidades, autor ou itens pulados; estoque só como `inStock` sim/não; produto inativo não aparece. Só produtos `SIMPLE` (combo não entra).
- **Site** (`MenuClient.tsx`): aba "Agenda da cozinha" (só aparece se houver algum dia lançado; link direto `/cardapio#agenda`), um bloco por dia **lançado** (dia vazio não aparece; folga aparece com o motivo). No cardápio, produto esgotado mostra "Esgotado · Volta hoje/amanhã/sexta, 26/12" com o próximo dia da agenda; sem dia na agenda continua "Indisponível". `doneIds` = já produzido no dia (sem quantidade), para não prometer "volta hoje" do que já saiu e esgotou.
- Teste: `scripts/test-agenda-producao.ts` (roda dentro do `e2e-security.sh`).

## Tela de erro, log de erros do navegador e upload de banner (2026-12-23)

Cliente relatou **tela branca** ao enviar imagem de banner (Windows + Chrome). Na produção as imagens chegavam ao servidor, mas nenhum slide era salvo e o servidor não registrava erro. Tela de erro, log e WebP: commit `9cf38c9`. Causa e correção: commit `669cf8d` (cliente confirmou que funciona). Banner sem cortes no cardápio: `7a002e7`. Tudo em produção desde 2026-12-23.

- **Causa da tela branca (sem erro JS, por isso nada no log)**: os `<input type=file>` com `sr-only` (position:absolute) não tinham ancestral posicionado e ficavam abaixo do fim da tela; ao fechar a janela "Abrir", o Chrome devolve o foco ao input e rola a janela (1570 px) dentro do layout `h-screen overflow-hidden` do painel, empurrando tudo para fora. Correção: os `<label>` que envolvem os inputs são `relative block` (`configuracoes/page.tsx`). **Regra**: input escondido com `sr-only` precisa de pai `relative` (e `block`, senão o label inline intercepta o clique); `className="hidden"` (produtos) não tem o problema.
- **Banner no cardápio** (`MenuClient.tsx`): a caixa tem a mesma proporção pedida no painel — classe `.bgl-banner` com `aspect-ratio: 1400/480` e, até 640 px, `800/600` — em vez da altura fixa `clamp(200px,26vw,308px)`, que cortava 21% (PC) a 56% (celular) da arte. Medido em produção: 0% de corte de 390 a 1920 px (PC 1140×391, celular 350×263). O fallback sem slides ainda usa o clamp.

- **Tela de erro** no lugar da tela branca: `src/app/admin/(protected)/error.tsx` (página do painel, menu continua), `src/app/admin/error.tsx` (layout do painel) e `src/app/global-error.tsx` (layout raiz, estilo inline). Componente `src/components/ErrorScreen.tsx`: mostra a mensagem do erro, "Tentar de novo" (`retry`, Next 16) e "Recarregar página".
- **Log de erros do navegador**: `reportClientError()` (`src/lib/report-client-error.ts`, máx. 10 por carga de página, sem repetir) → `POST /api/erros-navegador` (público de propósito; 30/10 min por IP, corpo ≤ 16 KB, texto sem quebras de linha, nada no banco) → linha `[erro-navegador] {json}` no log do app com tipo, mensagem, contexto, página, usuário, navegador, IP e pilha. Ver: `docker logs <container do app> 2>&1 | grep erro-navegador` (o log some a cada deploy). `ClientErrorLogger` (montado no layout do painel) relata erros soltos e promessas sem tratamento (inclui método/URL/status de falhas do axios).
- **Upload de banner**: o navegador confere formato (JPG/PNG/WEBP) e tamanho (**até 10 MB**), reduz para cobrir 1400×480 / 800×600 e converte para **WebP** antes de enviar (`src/lib/image-prepare.ts`: `prepareImage`, `friendlyError`); o servidor continua recortando com sharp (agora com `.rotate()` pelo EXIF). Toda ação da seção de banner mostra mensagem clara (aviso vermelho) e registra a falha no log. Acima de 10 MB o Next corta o corpo da requisição (limite do proxy): a rota responde 413 com mensagem em vez de "Erro ao processar imagem". O upload de **produto** (`/api/upload`) ainda não tem a compressão no navegador.

## Acessos e infraestrutura de produção

> **Nenhuma senha, token ou chave é registrada aqui** (este arquivo vai para o Git). Valores ficam no Coolify (variáveis do app), no gerenciador de senhas do dono e nos arquivos de backup protegidos do servidor. Se perder um segredo, gere outro e troque.

**Servidor** (VPS, Linux; o mesmo hospeda outros apps: Supabase, n8n, Evolution API, cartório). Tudo sob Coolify 4.1.2 + Traefik (portas 80/443).

| O quê | Onde / como |
|---|---|
| Site (loja + admin) | `https://cardapio.banguelas.com.br` (matriz). Painel: `/admin/login`; cliente: `/minha-conta/login` |
| Franquias | `https://<slug>.banguelas.com.br`. **DNS** (zona na Hostinger, conta do dono; a API da Hostinger recusa esta zona porque o domínio .com.br não está registrado na conta): registro A curinga `*` → `187.127.18.10` desde 2026-12-24 (mais um A `sjc` explícito). **Certificado**: um por endereço (HTTP-01 do Traefik; curinga exigiria DNS-01): ao abrir uma franquia, acrescentar `https://<slug>.banguelas.com.br` aos domínios do app no Coolify (`PATCH /applications/<uuid>` com `domains`, separados por vírgula) e fazer deploy. Já cadastrado: `sjc` (a unidade ainda não existe no banco: o endereço mostra "Cardápio não disponível") |
| Coolify (painel) | `http://<IP-do-servidor>:8000` → app **ERP Banguelas** (uuid `hmi9i2v07jvsk541083ib516`, repo `henrikeev-web/erp`, branch `main`, Dockerfile) |
| Deploy | **Manual** (o push na `main` NÃO dispara sozinho): botão Deploy no Coolify, ou API `POST /api/v1/deploy?uuid=<uuid>` (no Coolify 4.7.5 o GET deixou de funcionar) com token temporário. Runbook (backup → deploy → validação) em `docs/seguranca.md`. Acesso de leitura à produção (`docker exec` no banco) exige permissão explícita do dono |
| API do Coolify | `http://127.0.0.1:8000/api/v1` (token em Keys & Tokens → API Tokens, com `read/write/deploy`; desde 2026-10-23 o dono mantém `COOLIFY_TOKEN` no `.env` do repo — gitignored, **nunca no Git**; ler com python/grep porque o `source` do `.env` falha; revogar quando não for mais necessário). Gotcha: `/envs` dá 500 se alguma variável estiver gravada sem criptografia no banco do Coolify (já corrigido em 2026-09-30) |
| Container do app | `hmi9i2v07jvsk541083ib516-<id>` (muda a cada deploy); logs: `docker logs -f $(docker ps --format '{{.Names}}' \| grep hmi9i)` |
| Banco de produção | container `el1sceqzhimndmzyxanlb2l7` (postgres:16-alpine), usuário `erp`, banco `banguelas_erp`, sem porta pública. Acesso: `docker exec -it el1sceqzhimndmzyxanlb2l7 psql -U erp -d banguelas_erp`. A senha está na `DATABASE_URL` do app no Coolify |
| Banco do Coolify | container `coolify-db` (postgres:15), usuário `coolify`, banco `coolify` (variáveis de ambiente ficam criptografadas com a APP_KEY; **nunca gravar valor em texto puro** nessa tabela) |
| Repositório | `git@github-banguelas:henrikeev-web/erp.git` — acesso por **deploy key com escrita** (host alias `github-banguelas` em `~/.ssh/config`) |
| Google OAuth | Cliente OAuth Web (ID `232141257826-99aoginjuk82fvc2ktdnubhv8ugk0o37.apps.googleusercontent.com`). URI de redirecionamento: `https://cardapio.banguelas.com.br/api/auth/callback/google` (+ `http://localhost:3000/api/auth/callback/google` em dev). O secret só existe no Coolify e no `.env` local |
| Ambiente de teste local | container `erp-dev-db` (porta 5433, usuário `postgres`, senha `dev`), bancos `erp_dev`, `erp_demo` (demo) e `erp_prodcopy` (cópia do ensaio da migração; pode apagar). Só local |

**Variáveis de ambiente do app em produção (Coolify → ERP Banguelas → Environment Variables)**, todas *runtime* (sem *buildtime*, exceto as três `NEXTAUTH_*`/`NIXPACKS_*` que já existiam):
`DATABASE_URL`, `NEXTAUTH_URL` (`https://cardapio.banguelas.com.br`), `NEXTAUTH_SECRET`, `BASE_DOMAIN` (`banguelas.com.br`), `AUTH_HOST` (`cardapio.banguelas.com.br`), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `WHATSAPP_API_KEY`, `PRINT_AGENT_SECRET`, `GOOMER_OD_*` (ver "Goomer em tempo real"), `EVOLUTION_API_URL`/`EVOLUTION_INSTANCE`/`EVOLUTION_API_KEY` (mensagem automática), `NIXPACKS_NODE_VERSION` (sem efeito com Dockerfile). **Entrega (2026-12-21)**: `GOOGLE_MAPS_API_KEY` (Geocoding API; sem ela usa o OpenStreetMap) e, opcional, `WAREHOUSE_LAT/LNG` (padrão = loja da Rua Boa Vista). Opcionais: `TRUSTED_PROXY_HOPS` (nº de proxies confiáveis à frente do app, padrão 1), `INFINITEPAY_HANDLE` (tag padrão só da matriz; o normal é cadastrar a tag da unidade no painel). Variável nova só vale depois de novo deploy. O Coolify cria cópias "preview" de cada variável (não usadas). **Gotcha**: na tela do Coolify é fácil preencher a cópia *Preview* em vez da de produção (aconteceu com `EVOLUTION_API_KEY` em 2026-11-19); conferir pela API (`GET /applications/<uuid>/envs`, `is_preview: false`) antes do deploy. **`COOKIE_DOMAIN=.banguelas.com.br`** definida em 2026-12-24 (sessão compartilhada entre subdomínios; o cookie passou a se chamar `__Secure-bgl.session-token` e todos precisaram entrar de novo uma vez). **Ainda não definidas**: `INFINITEPAY_HANDLE`, `WAREHOUSE_LAT/LNG`, `NFSE_CERT_*` (conferir se o app de produção já as tinha antes de mexer).

**Usuários do painel (produção)**
| Usuário | Perfil | Unidade | Observação |
|---|---|---|---|
| `admin@banguelas.com.br` | ADMIN | matriz | Usuário do seed. A senha padrão (`admin123`) só pode existir em desenvolvimento; em produção ela foi/deve ser trocada |
| `everton@banguelas.com.br` | ADMIN | matriz (franqueadora) | Criado em 2026-09-30 com senha aleatória de 14 caracteres entregue ao dono uma vez; **trocar no 1º acesso** em `/admin/conta` (menu lateral → clicar no nome do usuário) |
| Franqueados | ADMIN/STAFF | cada franquia | Criados em `/admin/franquias` (senha provisória mostrada uma vez); login em `<slug>.banguelas.com.br/admin/login` |

Criar usuário direto no banco (emergência): gerar senha e hash com `bcryptjs` (custo 10) e `INSERT INTO "User" (id,"unitId",name,email,"passwordHash",role,active,"createdAt","updatedAt")` com `unitId` da unidade desejada (`select id from "Unit" where slug='matriz'`). Use `docker exec -i` (com `-i`) ao passar SQL por stdin.

### Troca de senha do painel
`/admin/conta` (clicar no usuário no rodapé do menu) → `POST /api/conta/senha` — qualquer perfil de staff troca a **própria** senha, informando a atual. Regras em `src/lib/password-policy.ts` (teste: `npx tsx scripts/test-password.ts`): mínimo 10 caracteres, com letras e números, no máx. 72 bytes (limite do bcrypt), diferente da atual, sem conter o e-mail. 5 erros da senha atual bloqueiam por 15 min (em memória, processo único). A troca **encerra todas as sessões abertas** do usuário (`User.sessionVersion`), inclusive a atual: a tela sai e pede novo login. Reset de senha, desativação e troca de perfil pela matriz também encerram as sessões. Redefinir a senha de OUTRO usuário: franquias → `/admin/franquias` (matriz); demais casos, direto no banco (hash bcrypt custo 10).

**Backups (no servidor, `/root/backups/`, modo 600)**: `producao-antes-da-migracao-20260930-172603.dump` e `producao-pre-go-20260930-190159.dump` (banco de produção antes da migração, formato `pg_dump -Fc`; restaurar com `pg_restore`), `coolify-envvars-antes.sql` (tabela de variáveis do Coolify antes da correção), `pre-deploy-AAAAMMDD-HHMM.dump` (um antes de cada deploy; os de 2026-10-17 estão em `pre-deploy-20261017-*`). Não há backup automático agendado — **criar rotina** (Coolify → banco → Backups).

**Integrações externas**
- **WhatsApp/n8n**: endpoints `/api/whatsapp/*` com `Authorization: Bearer <WHATSAPP_API_KEY>`; `?unit=<slug>` (padrão `matriz`). Em produção, sem a chave o acesso é recusado — **o fluxo do n8n precisa usar a chave nova**.
- **print-agent**: chave por unidade = HMAC(`PRINT_AGENT_SECRET`, slug); gerar com `npx tsx scripts/print-agent-key.ts <slug>`.
- **InfinitePay**: InfiniteTag por unidade (Admin → Configurações → Pagamento online); webhook `/api/pagamentos/webhook` confirma via `payment_check` (a InfinitePay não assina o webhook). Ver `docs/pagamentos-infinitepay.md`.

---

## Infraestrutura Docker (desenvolvimento local)

O projeto roda inteiramente em Docker. Três containers definidos em `docker-compose.yml`:

| Container | Imagem | Porta | Função |
|-----------|--------|-------|--------|
| `banguelas-nginx` | nginx:alpine | **80** | Proxy reverso; serve `/uploads/` direto do disco |
| `banguelas-app` | delivery-erp-app | 3000 (só `127.0.0.1`) | Next.js produção |
| `banguelas-db` | postgres:16-alpine | 5432 (só `127.0.0.1`) | Banco de dados |

**Acesso:** `http://localhost` (porta 80) — nunca acessar porta 3000 diretamente.  
**Por quê:** Next.js em produção só enxerga arquivos de `public/` que existiam no startup. O Nginx serve `/uploads/` diretamente do disco, tornando uploads visíveis imediatamente sem restart.

**Senha do Postgres:** `POSTGRES_PASSWORD` (padrão `postgres` só em dev local). No `docker-compose.coolify.yml` ela é **obrigatória** (o compose não sobe sem ela). Portas do banco e do app nunca são publicadas na rede.

**Imagem (`Dockerfile`)**: `node:22-alpine`; `docker-entrypoint.sh` cria/ajusta a permissão de `public/uploads` (volume montado como root) e inicia `prisma db push && npm start` como usuário `node` via `su-exec`.

**Uploads persistidos em pasta local** — `./public/uploads/` (bind mount, não named volume). Sobrevive a reinstalação do Docker.

**Acompanhar logs em tempo real:**
```bash
docker logs -f banguelas-app
```

---

## Setup de Desenvolvimento

### Após formatação / primeira vez

```bash
# 1. Subir todos os containers
docker compose up -d

# 2. Popular banco (somente se o volume postgres foi perdido)
docker exec banguelas-app npx tsx prisma/seed.ts
# Para restaurar o catálogo real de 93 produtos (substitui os fictícios do seed):
docker exec banguelas-app npx tsx prisma/reset-catalog.ts

# 3. Restaurar estoque após reset-catalog
# (o reset-catalog não cria StockItem — rodar via psql ou admin)
```

### Desenvolvimento local com hot-reload (requer Node.js 24 instalado)

```bash
# Node.js 24 LTS instalado em 2026-06-16 via winget
npm install
npm run dev
# → http://localhost:3000 (dev local direto, sem Nginx)
```

> Em dev local, o Next.js detecta arquivos novos em `public/` em tempo real. O Nginx só é necessário em produção (containers Docker).

### Credenciais padrão (seed) — SÓ desenvolvimento
- **Admin:** `admin@banguelas.com.br` / `admin123` (nunca em produção)
- **Cupom de exemplo:** `BEMVINDO10` (10% off, primeiro pedido)

### Dados fictícios (seed)
- 12 clientes com filhos, endereços e loyalty cards
- 20 pedidos em variados status (PENDING → DELIVERED) com pagamentos e pontos calculados

### Variáveis de ambiente (.env)
```env
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/delivery_erp
NEXTAUTH_SECRET=sua-chave-secreta-aqui
NEXTAUTH_URL=http://localhost:3000
NEXT_PUBLIC_APP_URL=http://localhost:3000
NEXT_PUBLIC_APP_NAME=Banguelas

# Localização do CD — verificar coordenadas no Google Maps
WAREHOUSE_LAT=-20.8189
WAREHOUSE_LNG=-49.3750

# InfinitePay — InfiniteTag padrão da MATRIZ (sem o "$"). Cada unidade cadastra a sua em Admin → Configurações.
INFINITEPAY_HANDLE=

# Quantos proxies confiáveis estão à frente do app (Traefik = 1). Define qual IP do X-Forwarded-For vale no rate limit.
# TRUSTED_PROXY_HOPS=1

# Só nos docker-compose (dev local tem padrão; compose do Coolify exige)
# POSTGRES_PASSWORD=

# Bearer token que o n8n envia nas chamadas WhatsApp
WHATSAPP_API_KEY=trocar-por-chave-segura

# NFS-e — apenas certificado no .env; dados fiscais configurados via /admin/escola → Configurações
NFSE_CERT_PATH=./certs/cert.pfx
NFSE_CERT_PASSWORD=
```

---

## Estrutura de Rotas

### Público (storefront)
| Rota | Descrição |
|------|-----------|
| `/cardapio` | Cardápio com filtros por faixa etária, busca, carrinho, checkout |
| `/minha-conta/login` | Login (telefone ou email + senha) e cadastro de cliente |

### Área do Cliente (protegida por next-auth, role `CUSTOMER`)
| Rota | Descrição |
|------|-----------|
| `/minha-conta` | Perfil: nome, email, telefone (readonly), badge de tier de fidelidade |
| `/minha-conta/enderecos` | CRUD de endereços salvos com busca por CEP (ViaCEP) |
| `/minha-conta/filhos` | CRUD de filhos com avatar colorido por faixa etária |
| `/minha-conta/pedidos` | Histórico de pedidos com itens expansíveis (últimos 50) |
| `/minha-conta/fidelidade` | Tier atual, configurações do programa, histórico de transações |
| `/minha-conta/notificacoes` | Preferências: WhatsApp, Email, Promos, Lembrete de Recompra |

### Admin (protegido por next-auth; staff = SUPER_ADMIN / ADMIN / STAFF da unidade do host)
| Rota | Descrição |
|------|-----------|
| `/admin/login` | Login com e-mail/senha |
| `/admin` | Dashboard: stats, gráfico de receita 7d, pedidos ativos, top produtos, status 30d |
| `/admin/pedidos` | Lista de pedidos com filtros, badge de pagamento pendente, SSE para auto-print |
| `/admin/pedidos/[id]` | Detalhe do pedido, avanço de status, romaneio |
| `/admin/clientes` | Lista de clientes com busca, filtro ativo/inativo |
| `/admin/clientes/[id]` | Perfil completo: filhos, fidelidade, histórico, edição |
| `/admin/produtos` | Catálogo de produtos com modal de edição completo (campos + fotos) |
| `/admin/categorias` | CRUD de categorias por faixa etária (criar, editar, ativar/desativar) |
| `/admin/estoque` | Controle de estoque com alertas de mínimo |
| `/admin/cupons` | CRUD completo de cupons promocionais |
| `/admin/follow-up` | CRM: clientes inativos + WhatsApp rápido |
| `/admin/fiscal` | Romaneios em lote por data/status |
| `/admin/producao` | Kanban de produção + lista consolidada de itens |
| `/admin/zonas` | CRUD de zonas de entrega — suporta raio por km **ou** bairros/cidades |
| `/admin/fidelidade` | Ranking de clientes (aba) + configurações do programa (aba) |
| `/admin/relatorios` | Relatórios financeiros e de desempenho (30d) com gráfico de receita 7d |
| `/admin/configuracoes` | Marca (nome, cor primária) + gerenciador de slides do banner (imagens desktop/mobile + link) |
| `/admin/escola` | Pais com mensalidade (aba) + Mensalidades por mês/ano com emissão NFS-e (aba) + Configurações fiscais GissOnline (aba) |

### API Routes — Área do Cliente
| Rota | Métodos | Descrição |
|------|---------|-----------|
| `/api/minha-conta/register` | POST | Cadastro de cliente; se phone existe sem senha → ativa conta; cria LoyaltyCard automaticamente |
| `/api/minha-conta/perfil` | GET, PUT | Ler e editar nome/email do cliente logado |
| `/api/minha-conta/enderecos` | GET, POST | Listar/criar endereços do cliente logado |
| `/api/minha-conta/enderecos/[id]` | PATCH, DELETE | Editar/excluir endereço; `params` é `Promise<{id}>` |
| `/api/minha-conta/filhos` | GET, POST | Listar/criar filhos |
| `/api/minha-conta/filhos/[id]` | PATCH, DELETE | Editar/excluir filho; `params` é `Promise<{id}>` |
| `/api/minha-conta/pedidos` | GET | Histórico de pedidos (últimos 50) com itens e produtos |
| `/api/minha-conta/notificacoes` | GET, PUT | Ler/salvar preferências de notificação |

### API Routes — Gerais
| Rota | Métodos | Descrição |
|------|---------|-----------|
| `/api/pedidos` | GET, POST | Listar/criar pedidos — POST decrementa estoque em `$transaction`; gera link InfinitePay se `ONLINE_PIX`/`ONLINE_CREDIT` (e a unidade tem InfiniteTag); emite SSE `order_new` |
| `/api/pedidos/[id]` | GET, PATCH | Detalhe/atualizar status — PATCH emite SSE `order_confirmed` ou `order_status` |
| `/api/pedidos/[id]/romaneio` | GET | HTML do romaneio para impressão — já inclui `window.print()` no `onload` |
| `/api/pedidos/[id]/pagamento` | POST | Gera/reenvia link InfinitePay para um pedido existente da unidade (409 se já pago/cancelado/sem tag) |
| `/api/pagamentos/webhook` | POST | Webhook InfinitePay — **não confia no corpo**: confirma via `payment_check`, marca PAID, avança para CONFIRMED, emite SSE. 200/400/404 (ver `docs/pagamentos-infinitepay.md`) |
| `/pedido/retorno` | página | Para onde a InfinitePay devolve o cliente; confirma o pagamento pelo `payment_check` e mostra o status |
| `/api/unit` | GET | Unidade do host + `onlinePayment` (a unidade tem InfiniteTag?) |
| `/api/unit/pagamento` | GET, PUT | InfiniteTag da própria unidade (só ADMIN) |
| `/api/admin/events` | GET | SSE stream para o painel admin — emite `order_new`, `order_confirmed`, `order_status`; `runtime = "nodejs"` |
| `/api/clientes` | GET, POST | Listar/criar clientes — POST cria LoyaltyCard automaticamente |
| `/api/clientes/[id]` | GET, PUT | Perfil completo/editar cliente |
| `/api/clientes/[id]/enderecos` | GET, POST | Endereços do cliente (acesso admin) |
| `/api/produtos` | GET, POST | Catálogo com filtros `brand`, `categoryId`, `ageMin/Max`; `?includeInactive=true` para o admin; retorna `stockItem.quantity` |
| `/api/produtos/[id]` | GET, PUT, DELETE | CRUD de produto — DELETE faz soft-delete (`active: false`) |
| `/api/produtos/[id]/imagens` | GET, POST | Listar/adicionar imagens; POST aceita `{ url, alt?, isMain? }` |
| `/api/produtos/[id]/imagens/[imgId]` | PATCH, DELETE | Atualizar (ex: `{ isMain: true }`) / excluir imagem — DELETE apaga arquivo de `public/uploads/` |
| `/api/upload` | POST | Upload para produtos (`multipart/form-data`, campo `file`); sharp → WebP 800×800 max; salva em `public/uploads/products/` |
| `/api/upload-banner` | POST | Upload para slides do banner; `?type=desktop` → 1400×480, `?type=mobile` → 800×600; salva em `public/uploads/banners/`; exige `runtime = "nodejs"` |
| `/api/cupons` | GET, POST | Listar/criar cupons |
| `/api/cupons/[id]` | PATCH, DELETE | Editar/excluir cupom |
| `/api/cupons/validar` | POST | Valida cupom (`{ code, subtotal }`); rate limit 30/10 min por IP |
| `/api/categorias` | GET, POST | Lista/cria categorias; `?includeInactive=true` retorna todas |
| `/api/categorias/[id]` | PATCH, DELETE | Editar / soft-delete de categoria |
| `/api/zonas-entrega` | GET, POST | Listar/criar zonas |
| `/api/zonas-entrega/[id]` | PATCH, DELETE | Editar/excluir zona |
| `/api/cep` | GET | Lookup ViaCEP + match de zona `?cep=XXXXX` — prefere zona por raio km (Nominatim), fallback para bairro/cidade |
| `/api/dashboard` | GET | Dados do dashboard admin |
| `/api/estoque/[id]/movimentar` | POST | Movimentação de estoque (IN/OUT/ADJUSTMENT) |
| `/api/configuracoes` | GET, PUT | Dados da marca (nome, cor primária) |
| `/api/banner-slides` | GET, POST | Listar/criar slides do carrossel do banner |
| `/api/banner-slides/[id]` | PATCH, DELETE | Editar/excluir slide — DELETE apaga os arquivos de imagem de `public/uploads/banners/` |
| `/api/fidelidade/config` | GET, PUT | Configurações do programa de fidelidade (`LoyaltyConfig`) |
| `/api/auth/[...nextauth]` | — | next-auth handlers |
| `/api/whatsapp/cardapio` | GET | Lista de produtos para o bot WhatsApp (n8n); auth por Bearer `WHATSAPP_API_KEY` |
| `/api/whatsapp/sessao/[phone]` | GET, PATCH, DELETE | Estado da sessão WhatsApp por telefone; auth por Bearer |
| `/api/whatsapp/pedido` | POST | Cria pedido a partir do WhatsApp (n8n); gera link InfinitePay; auth por Bearer (comparação em tempo constante) |

---

## Arquitetura de Pastas

```
src/
├── app/
│   ├── cardapio/              # Storefront público
│   ├── minha-conta/
│   │   ├── login/             # Fora do grupo protegido (sem auth check)
│   │   └── (protected)/       # Route group — auth via layout.tsx (role CUSTOMER)
│   ├── admin/
│   │   ├── login/             # Fora do grupo protegido
│   │   └── (protected)/       # Route group — auth via layout.tsx (role ADMIN)
│   └── api/                   # API routes
├── components/
│   ├── admin/                 # AdminSidebar, OrderStatusBadge, OrderActions, StockActions
│   │                          # DashboardCharts ("use client" — RevenueAreaChart, OrdersBarChart)
│   ├── storefront/            # MenuClient, CartDrawer, CheckoutModal, CustomerNav
│   └── ui/                    # shadcn-style: Button, Input, Card, Badge, etc.
├── generated/prisma/          # Cliente Prisma gerado — não editar manualmente
├── lib/
│   ├── prisma.ts              # Singleton com PrismaPg adapter
│   ├── auth.ts                # nextAuthOptions (dois providers: admin + customer)
│   ├── customer-auth.ts       # getCustomerSession() — {customer, error}; só vale na unidade do host
│   ├── utils.ts               # formatCurrency, ageLabel, orderStatusLabel, etc.
│   ├── cep.ts                 # ViaCEP integration
│   ├── haversine.ts           # Cálculo de distância crow-fly × 1.3 (fator de estrada); exporta WAREHOUSE_LAT/LNG
│   ├── geocoding.ts           # Geocodifica CEP via Nominatim (OSM, gratuito); cache em memória por CEP
│   ├── infinitepay.ts         # Client InfinitePay (puro): createPaymentLink(), checkPayment(), buildCheckoutItems(), isPaymentSufficient()
│   ├── payment-link.ts        # issuePaymentLink(), handle por unidade, URLs de retorno/webhook
│   ├── payment-confirm.ts     # confirmOnlinePayment(): confirma via payment_check (idempotente)
│   ├── sanitize.ts            # Validação de entrada por lista de permitidos (produto, cupom, estoque, URL GISS)
│   ├── upload-url.ts          # Validação de URL de imagem/banner/link e caminho de arquivo em uploads
│   ├── rate-limit.ts          # hit/isBlocked/recordFailure, clientIp (X-Forwarded-For do proxy confiável), 429
│   ├── nfse.ts                # NFS-e GissOnline ABRASF 2.04 — getNfseConfig(), emitirNfse(), getCertStatus()
│   └── sse.ts                 # SSE event emitter global (singleton) — emitAdminEvent(); exige runtime nodejs
├── store/
│   └── cart.ts                # Zustand — carrinho persistido em localStorage; add() retorna "ok"|"stock_limit"
└── types/
    └── next-auth.d.ts         # Extensão: Session.user { id, role, phone }, User, JWT

print-agent/                   # Agente local para impressora térmica ESC/POS
├── index.js                   # Subscreve SSE e imprime via node-thermal-printer
├── package.json
├── .env.example               # ERP_URL, PRINT_AGENT_KEY, PRINTER_TYPE/INTERFACE/WIDTH
└── README.md                  # Instalação no Windows

public/
└── uploads/
    ├── products/              # Imagens de produtos enviadas via /api/upload (criado automaticamente)
    └── banners/               # Imagens dos slides do banner via /api/upload-banner (criado automaticamente)
```

---

## Autenticação — Dois Providers

`src/lib/auth.ts` define dois `CredentialsProvider` coexistentes (mais o Google, só para clientes):

| Provider ID | Acesso | Identificador | role |
|---|---|---|---|
| `credentials` | `/admin` | e-mail | `SUPER_ADMIN`, `ADMIN` ou `STAFF` (do banco) |
| `customer-credentials` | `/minha-conta` | telefone **ou** e-mail | `CUSTOMER` (`CUSTOMER_PENDING` até completar o cadastro Google) |

- **Sessão JWT de 7 dias, conferida no banco a cada chamada.** O callback `session` (`lib/auth.ts`) relê o usuário/cliente: se estiver desativado, apagado ou com `sessionVersion` diferente da do token, devolve só `{ expires }` (sem `user`), e todo `session?.user` do sistema passa a falhar. Papel e unidade da sessão vêm do banco, não do token.
- **`User.sessionVersion`** sobe na troca de senha, reset, desativação e troca de perfil (`api/conta/senha`, `api/franquias/[id]/usuarios/[uid]`).
- **Força bruta**: 5 senhas erradas por conta e 20 por IP a cada 15 min bloqueiam o login (erro `RATE_LIMITED`; as telas mostram a mensagem própria). Sucesso zera o contador da conta.
- **Proteção de rotas admin**: `src/app/admin/(protected)/layout.tsx` exige staff da unidade do host (SUPER_ADMIN acessa qualquer uma); páginas sensíveis conferem o papel (ADMIN) no servidor. **As APIs são a barreira real**: `requireStaff()` / `requireHQAdmin()` / `requireFranchiseAdmin()` em `lib/api-auth.ts`.
- **Proteção de rotas do cliente**: `src/app/minha-conta/(protected)/layout.tsx` e `getCustomerSession()` (`lib/customer-auth.ts`) exigem `CUSTOMER` **da unidade do host** (e ativo).
- **`SessionProvider`** — `src/components/Providers.tsx` envolve `{children}` em `src/app/layout.tsx`, para `useSession()` funcionar em qualquer componente client.

---

## Checkout — Integração com Cliente Logado

`CheckoutModal` detecta `useSession()` e, quando `role === "CUSTOMER"`:

1. **Passo cliente**: exibe banner verde "Logado como [Nome]", pré-preenche nome/email/telefone (telefone readonly).
2. **Passo endereço**: busca `GET /api/minha-conta/enderecos`, exibe cards de endereços salvos com taxa de entrega. Botão dashed "Usar outro endereço" permite digitar manualmente.
3. **Passo pagamento**: "Pague agora" (ONLINE_PIX, ONLINE_CREDIT → InfinitePay) **só aparece se a unidade tem InfiniteTag** (`/api/unit` → `onlinePayment`); "Pague na entrega" (Cartão na entrega, Dinheiro) sempre. PIX e débito na entrega saíram do cardápio em 2026-12-21 (o servidor ainda aceita, para pedido manual, bot e Goomer).
4. **Criação do pedido**: ao selecionar endereço salvo, usa o `id` do endereço diretamente. Se pagamento online → link InfinitePay gerado e o cliente é **levado direto à página de pagamento** (mesma aba, `location.assign`; desde 2026-12-21 — antes havia só um botão "Pagar agora" que muitos não viam). Antes de sair, a URL atual vira `/pedido/retorno?order_nsu=<id>` (`history.replaceState`): quem volta sem pagar cai na página de retorno, que mostra **"Pagar agora"** com o mesmo link (só se o pedido não está pago/cancelado e tem link https).
5. **Passo sucesso**: se pagamento online, mostra "Levando você para o pagamento…" com o botão de reserva; se o link falhou (`paymentLinkFailed`), avisa que a equipe enviará o link; caso contrário, exibe o status do pedido.

A resposta de `POST /api/checkout` é montada campo a campo (nunca devolve o cliente inteiro). Rate limit: 20 pedidos / 10 min por IP.

---

## Gateway de Pagamento — InfinitePay

Documentação completa: **`docs/pagamentos-infinitepay.md`**. Resumo:

- **Uma InfiniteTag por unidade** (`Unit.infinitepayHandle`, editável em Admin → Configurações; matriz tem fallback em `INFINITEPAY_HANDLE`). Sem tag, o pagamento online fica desligado na unidade.
- **Link**: `POST https://api.checkout.infinitepay.io/links` (`lib/infinitepay.ts` → `createPaymentLink`), valores em centavos, `order_nsu = Order.id`, `redirect_url` = `/pedido/retorno` da unidade, `webhook_url` = `https://<AUTH_HOST>/api/pagamentos/webhook`. A soma dos itens fecha com o total (frete incluso); com desconto vai item único. Geração em `lib/payment-link.ts` (`issuePaymentLink`), usada por `createOrder` e por `POST /api/pedidos/[id]/pagamento` ("Cobrar").
- **Confirmação**: `lib/payment-confirm.ts` (`confirmOnlinePayment`) — pergunta à InfinitePay (`payment_check`) com a tag da unidade dona do pedido; só marca PAID se pago e valor ≥ total; baixa atômica e idempotente. O webhook **não é assinado**, então o corpo é só uma dica.
- Pedido cancelado que recebe pagamento não reabre (log "Estornar manualmente").
- A resposta de `/links` não é documentada pela InfinitePay: `extractLink` aceita `url`/`checkout_url`/`link`/`payment_url` (https). **Falta um pedido real de baixo valor para confirmar.**

---

## Taxa de Entrega por Distância (reformulada em 2026-12-21)

- **Fonte única**: `src/lib/delivery-zone.ts` → `quoteZone(unitId, endereço)`. Usada por `POST /api/entrega/taxa` (checkout, endereço completo com número), `GET /api/cep` (prévia sem número) e **`POST /api/checkout`, que recalcula a zona no servidor e ignora o `deliveryZoneId` do navegador**. Entrega sem zona é **recusada (422)** com a mensagem "Não conseguimos calcular a entrega… / Ainda não entregamos…" (antes passava com frete R$ 0: pedidos #7, #9, #10 de 21/12).
- **Localização** (`geocodeAddress`): Google Geocoding (`GOOGLE_MAPS_API_KEY`; aceita só resultado na mesma cidade e com precisão de rua/imóvel/CEP) → OpenStreetMap pela rua → OpenStreetMap pelo CEP. Chave ativa em produção desde 2026-12-21. Sem a chave, vai direto ao OSM, que não acha várias ruas (ex.: Alpes do Norte). Cache: acerto 24 h, falha 10 min. User-Agent do Nominatim: `BanguelasERP/1.0` (contato opcional em `NOMINATIM_CONTACT`).
- **Distância**: linha reta × 1,3 (`haversine.ts`) a partir da loja: `WAREHOUSE_LAT/LNG`, padrão = Rua Boa Vista, 1142 (-20.8110123, -49.3872859, ponto exato do Google). O padrão antigo ficava 1,5 km longe da loja. Franquias usam o mesmo ponto (falta ponto por unidade, se alguma usar raio).
- **Zonas**: com `maxRadiusKm` → a menor que cobre a distância; sem raio (legado) → cidade, ou bairro só se a zona não tiver cidades. Se a unidade usa raio e o endereço não foi localizado, **não** cai no legado. `freeAbove` da zona vale na cobrança e na tela.
- **Carrinho** não mostra taxa ("calculada no checkout"): até 2026-12-21 havia R$ 7,90 e "frete grátis acima de R$ 80" fixos no código (`MenuClient`), que não existiam no painel.
- Pedido manual (admin) e bot do WhatsApp continuam escolhendo a zona informada (equipe / n8n com chave).
- Testes: `scripts/test-delivery-zone.ts` (Google/OSM simulados) e as checagens "entrega:" do e2e.

---

## SSE — Eventos em Tempo Real para o Admin

- `src/lib/sse.ts` — singleton `EventEmitter` global (`global.__sseEmitter`); padrão igual ao singleton Prisma
- `GET /api/admin/events` — SSE stream; `runtime = "nodejs"` obrigatório; mantém conexão com ping a cada 25s
- Eventos emitidos: `order_new` (novo pedido criado), `order_confirmed` (pagamento confirmado), `order_status` (status avançado manualmente)
- Admin `/admin/pedidos` subscreve via `EventSource`; ao receber `order_confirmed` → exibe toast com botão "Imprimir" que abre romaneio em popup (já auto-imprime via `window.print()` no `onload`)

---

## Impressora Térmica — Print Agent

- `print-agent/index.js` — script Node.js independente que roda no computador da loja (guia de instalação no Windows: `print-agent/README.md`)
- Subscreve SSE de `/api/admin/events` → busca o pedido via API → formata ESC/POS → envia para a impressora
- **Quando imprime**: `order_confirmed` sempre; `order_new` só se o pagamento **não** for `ONLINE_*` (online espera a confirmação do gateway). Pedido cancelado não imprime.
- **2 vias por pedido** (`PRINT_COPIES` ou `copies` no `config.json`; padrão 2, máx. 5): as vias vão no mesmo trabalho de impressão, cada uma terminando em corte (o cupom de teste do instalador sai em 1 via).
- **Sem duplicar**: `printed.json` guarda os últimos 500 pedidos impressos (sobrevive a reinício). **Sem perder**: falha da impressora → `pending.json` + nova tentativa a cada `RETRY_SECONDS` (20 s). Pedido que chega com o agente desligado não é recuperado (sem catch-up).
- `.env` (veja `.env.example`): `ERP_URL` (host da unidade), `PRINT_AGENT_KEY`, `PRINTER_TYPE` (epson/star), `PRINTER_WIDTH` (32 = 58 mm, 48 = 80 mm), `PRINTER_INTERFACE`: `share:Nome` (Windows, impressora compartilhada via `copy /b`), `tcp://ip:9100`, `usb://VID:PID` (Linux/macOS) ou serial
- Testado só contra ERP e impressora simulados (TCP); o caminho `share:` do Windows ainda precisa de teste na impressora real da loja
- **Pacote para a loja (use este)** — `print-agent/build-pacote.sh` (+ `instalar.bat`, `LEIAME-NODE.txt`): `.zip` com `index.js`, `node_modules` (só produção), `config.json` (ERP, chave, largura; a chave **nunca** vai para o Git) e `instalar.bat`, que instala o Node.js (assinado, via `winget`) e roda `node index.js menu`. O assistente acha a TM-T20, imprime cupom de teste (1 via), copia tudo para `%LOCALAPPDATA%\BanguelasPrint` e cria `banguelas-print.vbs` na pasta Inicializar do usuário (oculto, sem administrador, `agent.log`, trava na porta 47231 contra duas cópias). Envio `PRINTER_INTERFACE=win:Nome` (winspool RAW via PowerShell, sem compartilhar a impressora). Modos de `index.js`: sem argumento = `start` (visível), `run` = oculto/log (inicialização), `menu` = instalação/reinstalação/desinstalação. Qualquer erro vai para a tela + `erro.log`.
- **`.exe` (`build-exe.sh`, `@yao-pkg/pkg`) NÃO roda na loja**: no Windows 11 Home 25H2 até um `.exe` mínimo abre e fecha sem mensagem (bloqueio de executável não assinado). Mantido só como alternativa; não insistir. Detalhes de operação em `docs/impressao-automatica.md`.
- Instalar dependências: `cd print-agent && npm install`

---

## Carrinho — Limite de Estoque

- `CartProduct` tem campo opcional `stock?: number` (undefined = sem limite)
- `add()` e `updateQty()` retornam `"ok"` ou `"stock_limit"` — nunca excedem o estoque
- `CartDrawer`: botão `+` desabilitado + label "Limite de estoque" quando `quantity >= product.stock`
- `MenuClient`: passa `stock: p.stockItem?.quantity` ao chamar `add()`

---

## WhatsApp Bot — Endpoints para n8n

Todos os endpoints abaixo são protegidos por `Authorization: Bearer ${WHATSAPP_API_KEY}`.

| Endpoint | Uso no n8n |
|----------|------------|
| `GET /api/whatsapp/cardapio` | Listar produtos disponíveis com estoque |
| `GET /api/whatsapp/sessao/:phone` | Ler estado da sessão (carrinho, estado do fluxo) |
| `PATCH /api/whatsapp/sessao/:phone` | Atualizar sessão (ex: `{ state: "CHECKOUT", cartData: [...] }`) |
| `DELETE /api/whatsapp/sessao/:phone` | Resetar sessão após pedido concluído |
| `POST /api/whatsapp/pedido` | Criar pedido; retorna `{ orderId, orderNumber, total, paymentLinkUrl }` |

Estados da sessão (`WhatsAppSession.state`): `IDLE`, `MENU`, `ORDERING`, `CHECKOUT`, `AWAITING_PAYMENT`, `PAUSED_HUMAN`

Para takeover humano: setar `{ state: "PAUSED_HUMAN", pausedAt: new Date() }` via PATCH — o n8n deve checar esse estado antes de responder.

---

## Modelos Principais do Banco

- **Brand** — multi-marca; campos legados de banner texto mantidos mas não usados na UI
- **BannerSlide** — slides do carrossel: `desktopImageUrl`, `mobileImageUrl`, `linkUrl?`, `order`, `active`
- **Category** — `name`, `slug`, `ageMin`/`ageMax` em meses, `order`, `active`
- **Customer** — `phone` único, `email`, `passwordHash`, `lastOrderAt`; campos de notificação `notifWhatsapp/Email/Promos/Reorder`
- **Child** — `birthDate` → faixa etária calculada em meses para filtros
- **Product** — `ageMin`/`ageMax` em meses, `frozen`, `featured`, `priceOriginal`
- **ProductImage** — `url`, `isMain`, `alt`, `order`
- **Order** — enum `OrderStatus` (PENDING→CONFIRMED→IN_PRODUCTION→READY→DISPATCHED→DELIVERED); campo `paymentLinkUrl String?` para link InfinitePay
- **Payment** — `method`, `status`, `gatewayId`, `gatewayData Json?`; métodos online: `ONLINE_PIX`, `ONLINE_CREDIT`
- **LoyaltyCard** — pontos acumulados por pedido; tiers: BRONZE/SILVER/GOLD/PLATINUM
- **LoyaltyConfig** — configurações do programa de fidelidade por brand
- **Coupon** — tipo PERCENTAGE/FIXED/FREE_DELIVERY, `firstOrderOnly`, faixa etária opcional
- **DeliveryZone** — `neighborhoods[]`, `cities[]`, `maxRadiusKm Float?`, `fee`, `freeAbove`, `minOrder`; se `maxRadiusKm` preenchido, zona é matchada por distância
- **WhatsAppSession** — `phone` único, `state`, `cartData Json?`, `customerId?`, `pausedAt?`, `expiresAt?`
- **FollowUp** — CRM automático com tipos INACTIVE_30/60/90, BIRTHDAY_CHILD, etc.
- **FiscalDocument** — tipo ROMANEIO/NFCE/NFE (NFCe pendente de integração SEFAZ)
- **SchoolParent** — pai com mensalidade escolar; CPF, email, telefone, escola, nome da criança, `monthlyFee`, `dueDay`, `active`
- **MonthlyInvoice** — mensalidade por pai × mês/ano; `status` (PENDING/ISSUED/ERROR/CANCELLED), `rpsNumber`, `nfseNumber`, `nfseVerifyCode`, `nfseXml @db.Text`, `nfseLink`, `nfseError`; unique em `[schoolParentId, referenceMonth, referenceYear]`
- **NfseSequence** — contador singleton de RPS (`id="rps_counter"`), incrementado atomicamente em `$transaction`
- **NfseConfig** — singleton (`id="singleton"`); dados fiscais editáveis via `/admin/escola` → Configurações: `cnpj`, `im`, `razaoSocial`, `itemServico`, `codTributacao`, `aliquotaIss`, `ambiente`, `wsUrl`, `wsHomologUrl`

---

## Programa de Fidelidade — Modelo de Negócio

O programa usa um modelo de **cartão de pontos** (punch card), não acúmulo contínuo. A lógica está em `LoyaltyConfig`:

| Campo | Padrão | Descrição |
|-------|--------|-----------|
| `programEnabled` | `true` | Liga/desliga o programa |
| `targetOrders` | `5` | Pedidos necessários para completar |
| `minOrderValue` | `100.00` | Valor mínimo por pedido para contar |
| `completionPeriodDays` | `30` | Prazo para completar a partir do 1º pedido válido |
| `rewardType` | `"FIXED"` | Tipo da recompensa: `FIXED` (R$) ou `PERCENTAGE` (%) |
| `rewardValue` | `30.00` | Valor do desconto ao completar |
| `rewardValidDays` | `30` | Validade do desconto após completar o programa |
| `minIntervalHours` | `24` | Intervalo mínimo entre pedidos válidos |
| `onlyDelivery` | `true` | Apenas pedidos de delivery contam |
| `notCumulativeWithCoupons` | `true` | Desconto não acumula com outros cupons |

---

## Regras de Negócio Importantes

1. **Decremento de estoque** acontece dentro de `prisma.$transaction` no POST `/api/pedidos`
2. **Pontos de fidelidade** são creditados automaticamente na criação do pedido (1pt/R$1)
3. **Romaneio** é HTML puro com `window.print()` no `onload` — sem biblioteca PDF; abre em popup via `window.open(..., "popup=1")`
4. **ViaCEP + Nominatim** — ViaCEP preenche endereço; Nominatim geocodifica CEP para calcular distância até o CD
5. **`export const dynamic = "force-dynamic"`** obrigatório em páginas que acessam DB diretamente (ex: `/cardapio`)
6. **Proteção de rotas admin**: route group `(protected)` em `/admin/(protected)` com layout que exige staff da unidade do host; a barreira real são as APIs (`requireStaff` e variantes)
7. **Proteção de rotas do cliente**: route group `(protected)` em `/minha-conta/(protected)`; login fora do grupo para evitar loop de redirect
8. **Upload de imagens de produto**: `POST /api/upload` exige `runtime = "nodejs"`. Sharp → WebP 800×800 max. Pasta `public/uploads/products/` criada automaticamente.
9. **Upload de imagens de banner**: `POST /api/upload-banner?type=desktop|mobile` → 1400×480 ou 800×600. Salva em `public/uploads/banners/`.
10. **Imagem principal**: ao definir `isMain: true`, as demais são resetadas para `false` no mesmo request.
11. **Banner do cardápio**: slides via `BannerSlide` (active, ordered by `order`). Fallback: fundo colorido + mascote. Auto-avanço 4s, pausado no hover, swipe touch ≥40px.
12. **Soft-delete em categorias**: `DELETE /api/categorias/[id]` seta `active: false`.
13. **Cadastro de cliente**: se telefone existe sem `passwordHash` → ativa conta em vez de criar novo registro.
14. **Reiniciar servidor após `prisma generate`**: `npx prisma db push && npx prisma generate` → apagar `.next/` → reiniciar.
15. **Pedidos não pagos**: `Payment.status = PENDING` com método `ONLINE_*` → badge âmbar na lista; botão "Cobrar" gera novo link e abre WhatsApp Web com mensagem pronta.
16. **SSE singleton**: `global.__sseEmitter` — funciona em processo único (dev + PM2 single process). Não funciona com múltiplos workers; adaptar para Redis pub/sub em cluster.
17. **NFS-e**: `export const runtime = "nodejs"` obrigatório nas rotas de emissão (usa `fs`, `https`, `node-forge`). Certificado A1 em `certs/cert.pfx` (pasta fora de `src/`).

---

## Módulo Escola / NFS-e

### Fluxo mensal
1. Admin acessa `/admin/escola` → aba **Mensalidades**
2. Seleciona mês/ano → clica **"Gerar mensalidades"** → cria `MonthlyInvoice` (status `PENDING`) para todos os pais ativos
3. Clica **"Emitir NFS-e em lote"** → `POST /api/escola/mensalidades/emitir-lote` → emite uma a uma para GissOnline → status muda para `ISSUED` ou `ERROR`
4. Pais com erro ficam disponíveis para retry individual

### Webservice GissOnline (SJRP)
- Plataforma: **GissOnline by Eicon** — ABRASF 2.04
- Portal contribuinte: `https://sjrp.giss.com.br/portal`
- Produção: `https://ws-sjrp.giss.com.br/service-ws/nf/nfse-ws`
- Homologação: `https://ws-ficticio.giss.com.br/service-ws/nf/nfse-ws` — **DNS não resolve; não há ambiente de homologação ativo para SJRP**
- Operação SOAP: `GerarNfse` (síncrona — retorna NFS-e imediatamente)
- Autenticação dupla: XML assinado com A1 (xmldsig RSA-SHA1) + mTLS (A1 como SSL client cert)

### Estrutura SOAP correta (GissOnline)
O WSDL do GissOnline usa namespace `http://nfse.abrasf.org.br` e exige dois parâmetros:

```xml
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"
                  xmlns:nfse="http://nfse.abrasf.org.br">
  <soapenv:Body>
    <nfse:GerarNfseRequest>
      <nfseCabecMsg><!-- cabecalho XML escapado --></nfseCabecMsg>
      <nfseDadosMsg><!-- GerarNfseEnvio XML assinado, escapado --></nfseDadosMsg>
    </nfse:GerarNfseRequest>
  </soapenv:Body>
</soapenv:Envelope>
```

- `SOAPAction`: `"http://nfse.abrasf.org.br/GerarNfse"`
- O conteúdo de ambos os campos é **string XML escapada** (entidades HTML: `&lt;` etc.)
- O `GerarNfseEnvio` usa namespace `http://www.abrasf.org.br/nfse.xsd`
- O elemento assinado é `InfDeclaracaoPrestacaoServico` com atributo `Id="rps{N}"`

### Resposta do servidor
A resposta vem HTML-encoded dentro de `<outputXML>` e usa prefixos de namespace (`ns3:Codigo`, `ns4:GerarNfseResposta`, etc.):

```
<outputXML>&lt;ns4:GerarNfseResposta ...&gt;...&lt;/ns4:GerarNfseResposta&gt;</outputXML>
```

O `parseResponse` em `src/lib/nfse.ts` extrai, decodifica e usa regex tolerante a namespace (`<(?:\w+:)?Codigo>`).

### Certificado A1 — Banguelas
- **CA:** AC SyngularID Multipla (ICP-Brasil)
- **CNPJ no cert:** `41150762000151` — deve bater com `NfseConfig.cnpj`
- **Validade:** até 2027-06-08
- **Revogação:** CRL em `syngularid.com.br` (sem OCSP) — o GissOnline baixa a CRL a cada requisição, o que pode causar lentidão (timeout de 90s configurado no axios)
- **node-forge:** carrega o PFX com `pkcs12FromAsn1(asn1, senha)` — senha com caracteres especiais (ex: `#`) **deve ser colocada entre aspas no `.env`**: `NFSE_CERT_PASSWORD="senha#aqui"`

### Códigos de erro conhecidos
| Código | Significado |
|--------|-------------|
| V999 / E183 | Assinatura digital inválida **ou** certificado não pertence ao prestador **ou** CNPJ não habilitado no portal |
| Timeout >30s | GissOnline fazendo validação CRL do certificado ICP-Brasil — normal na primeira emissão |

### Variáveis de ambiente — apenas certificado permanece no .env
```env
# Os dados fiscais (CNPJ, IM, etc.) são configurados via /admin/escola → Configurações
# e ficam gravados no banco (NfseConfig). O .env é apenas fallback.
NFSE_CERT_PATH=./certs/cert.pfx      # obrigatório — caminho do .pfx (certs/ é gitignored)
NFSE_CERT_PASSWORD="senha#aqui"      # aspas obrigatórias se a senha tiver # ou caracteres especiais
```

### Timeouts nos route handlers
- `[id]/emitir`: `maxDuration = 120` (segundos)
- `emitir-lote`: `maxDuration = 300` (segundos)
- axios: `timeout = 90_000` ms

### Modelos novos
- **`SchoolParent`** — pai com mensalidade escolar; CPF, email, escola, criança, `monthlyFee`, `dueDay`
- **`MonthlyInvoice`** — mensalidade por pai × mês/ano; status, RPS, NFS-e número/XML/link/erro; unique em `[schoolParentId, referenceMonth, referenceYear]`
- **`NfseSequence`** — id="rps_counter", contador de RPS, incrementado em `$transaction`
- **`NfseConfig`** — id="singleton"; dados fiscais editáveis via UI: CNPJ, IM, razão social, item LC 116, código tributação, alíquota, ambiente, URLs webservice

### API routes
| Rota | Método | Descrição |
|------|--------|-----------|
| `/api/escola/config` | GET, PUT | Ler/salvar `NfseConfig`; GET também retorna status do certificado A1 |
| `/api/escola/pais` | GET, POST | Listar / criar pais |
| `/api/escola/pais/[id]` | PATCH, DELETE | Editar / desativar pai (soft-delete: `active=false`) |
| `/api/escola/mensalidades` | GET | Listar mensalidades com filtros `?month=&year=&status=` |
| `/api/escola/mensalidades/gerar` | POST | Gerar mensalidades do mês para todos os pais ativos |
| `/api/escola/mensalidades/[id]/emitir` | POST | Emitir NFS-e individual; `runtime = "nodejs"`, `maxDuration = 120` |
| `/api/escola/mensalidades/emitir-lote` | POST | Emitir NFS-e para todas PENDING+ERROR do mês; `runtime = "nodejs"`, `maxDuration = 300` |

---

## Convenções de Código

- Componentes de página grandes → `"use client"` com fetch via axios
- Componentes simples de leitura → Server Components com Prisma direto
- Gráficos (Recharts) → componente `"use client"` separado; dados passados como props do Server Component
- Modais → estado local no próprio componente (sem context/global state)
- Formulários inline → `useState` + objeto `form` (sem react-hook-form nos admin simples)
- Cores: laranja `#F26C21` (primário), zinc para neutros; **dark mode desativado** — app é light-only
- Background: `#f4f4f5` (zinc-100); cards: `#ffffff`
- Arredondamentos: `rounded-2xl` para cards, `rounded-xl` para inputs/botões
- `(prisma.model as any).method()` — necessário em alguns modelos por causa dos tipos gerados com `// @ts-nocheck`

---

## Catálogo Real

Os produtos e categorias reais da Banguelas foram importados via `prisma/reset-catalog.ts` (fonte: `references/Lista produtos goomer.xlsx`). O script remove todos os fictícios e cadastra os reais.

| Categoria | Qtd |
|---|---|
| Refeições com sal | 21 |
| Papinhas sem sal | 17 |
| Lanchinhos | 19 |
| Combinhos práticos | 8 |
| Papinhas doces | 5 |
| Arraiá | 5 |
| Páscoa | 6 |
| Caldos | 3 |
| Caseirinhos | 3 |
| Natal | 6 |
| **Total** | **93** |

- Estoque inicial: 3 unidades por produto.
- **8 fotos cadastradas** (em `references/fotos/`): bolinho-cacau, caldo-mandioca, combo, pê-efinho-baby, pê-efinho, polentinha, risotinho, tutuzinho — vinculadas via API em 2026-06-16.
- 85 produtos restantes ainda sem foto — adicionar via `/admin/produtos`.

### Alinhamento com o Goomer (2026-11-19)

Fonte: `goomer-export/novo/produtos-2026-11-19.json` (cardápio do painel Goomer; cada produto tem `visible`, `available` e preço por item/variação). Os 201 pedidos de novembro (`pedidos-2026-11.json`) foram todos vendidos pelos preços desse cardápio.

- **Preços**: 20 produtos atualizados no banco de produção (só `price`) para ficar iguais ao Goomer. Decisões do dono: Bolo de milho com goiabada = R$ 49,90; Coração de chocolate = R$ 18,90 (preço de Lanchinhos).
- **Disponibilidade**: 33 produtos ocultos ou indisponíveis no Goomer foram desativados (`active=false`). Ficaram 60 ativos e 34 inativos (inclui "Legado Goomer"). A importação em tempo real (`src/lib/goomer-od.ts`) casa por nome **inclusive com inativos**, então desativar não quebra os pedidos do Goomer.
- **Não há sincronização automática**: ao reativar um item no Goomer, ativar também em `/admin/produtos` (ou refazer a comparação com um JSON novo).
- O ERP não tem SKU preenchido; a comparação é por nome normalizado, com pares manuais para nomes diferentes (ex.: "Bifinho a rolê" ↔ "Bifinho a rolê com creme de batata").
- "Bolo de cacau 100% – formato Árvore de Natal" existe só no ERP e fica ativo (decisão do dono).
- Backups: `/root/backups/pre-precos-20261119-1823.dump` e `/root/backups/pre-disponibilidade-20261119-1830.dump`.

---

## Filtros e Ordenação do Cardápio

### Cardápio público (`/cardapio` → `MenuClient.tsx`)
- Chips de filtro no header são **dinâmicos**: mostram as categorias ativas do banco (ordenadas por `category.order`), não faixas etárias fixas.
- Estado: `filterCat: string | null` — `null` = todos, `string` = `category.id`.
- Filtro por texto (`search`) e por categoria funcionam juntos.
- **Header**: exibe `public/logo.svg` (logo horizontal) em lugar do ícone mascote + texto "banguelas" + linha de entrega.
- **Descrição nos cards**: `product.description` exibida abaixo do título, truncada em 2 linhas (`WebkitLineClamp: 2`), cor `#9A8A78`, 12px — aparece apenas quando preenchida.
- **Categorias recolhidas**: quando `filterCat === null`, cada seção de categoria (`ProductSection`) exibe no máximo 8 produtos (`COLLAPSED_COUNT = 8`, equivalente a 2 linhas num layout de 4 colunas desktop) + botão **"Ver todos (N) →"** quando há mais. Clicar no botão chama `setFilterCat(category.id)`, aplicando o filtro e exibindo todos os produtos da categoria. Seção Destaques não é recolhida.

### Admin `/admin/produtos`
- Filtro de status (Todos / Ativos / Estoque baixo) + filtro por categoria em pills.
- Quando "Todas as categorias" está selecionado, produtos são agrupados por categoria com cabeçalhos.
- Botão **Excluir** (lixeira) faz soft-delete via `DELETE /api/produtos/:id` (seta `active: false`) com `window.confirm`.
- Botão **Novo produto** abre o modal em modo criação (`POST /api/produtos`); ao salvar, o modal continua em modo edição para **adicionar fotos** (precisam do id). Estoque nasce em 0 (ajustar em Estoque). Teste: `scripts/test-produto-ui.ts`.

### Admin `/admin/cupons`
- Criar, **editar** (lápis, reaproveita o formulário; `PATCH /api/cupons/[id]`), ativar/desativar e excluir. `usedCount` não é editável. Datas "yyyy-MM-dd" valem o dia inteiro em Brasília (início para "válido de", 23:59:59 para "válido até"). Teste: `scripts/test-cupom-ui.ts`.

### Admin `/admin/configuracoes` — Seção "Categorias"
- Modo **Personalizado**: reordena com botões ↑/↓, salva via `PATCH /api/categorias/:id` com `{ order: N }` para cada categoria.
- Modo **Alfabético**: ordena A–Z automaticamente e salva tudo de uma vez.
- A ordem salva aqui define a ordem dos chips no cardápio público e dos grupos no admin de produtos.

---

## Pendente / Próximos Passos

- [x] Criação de produto — botão "Novo produto" em `/admin/produtos` (2026-10-17)
- [ ] Adicionar fotos aos 85 produtos restantes via `/admin/produtos` (8 já cadastradas)
- [ ] Aplicar regras de `LoyaltyConfig` na validação de pedidos (contagem válida, intervalo mínimo, etc.)
- [ ] Aplicar desconto de fidelidade no checkout (cliente com recompensa ativa)
- [x] NFS-e mensal para pais de escola — integração direta GissOnline ABRASF 2.04 (SJRP)
- [ ] NFCe por pedido via SEFAZ (estrutura `FiscalDocument` já existe no schema)
- [ ] Fluxo n8n para WhatsApp bot (Evolution API + Gemini + endpoints `/api/whatsapp/*`)
- [ ] Multi-unidade / franqueados — fase 0 feita (Unit + unitId + escopo das rotas); login Google feito; cadastro de franqueado/link/usuários, sync de catálogo, reposição, avisos/pop-ups, premiações e dashboard da rede feitos
- [ ] Segunda marca "Minuto Menu" (mesma stack, nova Brand no banco)
- [ ] **Catálogo (adiado pelo dono em 2026-11-19)**: cadastrar a linha Minuto Menu que já está no Goomer (~20 refeições para adultos, R$ 24,90–29,90), bolsas térmicas 5L (58,90) e 8L (88,90), Escovinha Banguelas (10,00); variações sem suporte no ERP (panetone/chocotone "2 unidades" 51,90/52,90; bolos caseiros com calda 68,00) só como produtos separados
- [x] Deploy em produção (Coolify + Traefik, 2026-09-30) — ver "Segunda etapa" e "Acessos e infraestrutura de produção"
- [ ] **Segurança**: verificação de telefone/e-mail no cadastro de cliente (canal de envio a definir); backup agendado do banco; cadastrar a InfiniteTag e fazer um pedido real de teste; teste manual do login Google — ver `docs/seguranca.md`
- [ ] Produção: volume persistente para `public/uploads/` (confirmar no Coolify), `print-agent` (feito em 2026-10-23: instalado na loja, ver `docs/impressao-automatica.md`), backup agendado do banco, DNS curinga das franquias, trocar senhas dos admins
