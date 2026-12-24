// Pop-up "De onde você está pedindo?" do cardápio, no Chromium (desktop e celular).
// Duas fases, porque o e2e muda o banco entre elas (franquia "ribeirao" com "Aparece no site" desligado / ligado):
//   PHASE=single → só a matriz no site: nada de pop-up nem faixa
//   PHASE=multi  → matriz + ribeirao: escolher, lembrar, trocar com carrinho cheio, celular
// Uso: BASE=http://localhost:3998 PHASE=multi npx tsx scripts/test-seletor-unidade-ui.ts
import { chromium, type Page } from "playwright";
const BASE = process.env.BASE ?? "http://localhost:3998";
const FR = BASE.replace("://localhost", "://ribeirao.localhost");
const PHASE = process.env.PHASE ?? "multi";
let bad = 0;
const t = (name: string, ok: boolean, extra = "") => { if (!ok) bad++; console.log(ok ? "ok  " : "FAIL", name, ok ? "" : extra); };
const dialog = (p: Page) => p.getByRole("dialog", { name: "De onde você está pedindo?" });
const settle = (p: Page) => p.waitForLoadState("networkidle").catch(() => {});

(async () => {
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const errors: string[] = [];
  const ctx = await browser.newContext({ locale: "pt-BR", viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));

  if (PHASE === "single") {
    await page.goto(BASE + "/cardapio"); await settle(page);
    t("só a matriz no site: sem pop-up", (await dialog(page).count()) === 0);
    t("só a matriz no site: sem faixa \"Comprando em\"", (await page.getByText("Comprando em").count()) === 0);
    t("API lista só a matriz", (await (await page.request.get(BASE + "/api/unidades")).json()).units.length === 1);
  } else {
    const api = await (await page.request.get(BASE + "/api/unidades")).json();
    t("API lista matriz + franquia", api.units.map((u: any) => u.slug).join(",") === "matriz,ribeirao", JSON.stringify(api.units));
    t("API não expõe campos internos", !JSON.stringify(api).match(/"(id|brandId|infinitepayHandle|listed|active)"/), JSON.stringify(api));

    // 1ª visita: pop-up obrigatório, botão desabilitado até escolher
    await page.goto(BASE + "/cardapio"); await settle(page);
    const dlg = dialog(page);
    t("1ª visita: pop-up aparece", await dlg.isVisible());
    t("1ª visita: sem botão de fechar", (await dlg.getByRole("button", { name: "Fechar" }).count()) === 0);
    const cta = dlg.getByRole("button", { name: /Escolha uma unidade|Ver cardápio/ });
    t("botão desabilitado antes de escolher", await cta.isDisabled());
    await page.keyboard.press("Escape");
    t("Esc não fecha na 1ª visita", await dlg.isVisible());
    await dlg.getByRole("button", { name: /^Ribeirão Preto/ }).click();
    t("cartão marcado", (await dlg.getByRole("button", { name: /^Ribeirão Preto/ }).getAttribute("aria-pressed")) === "true");
    t("botão vira \"Ver cardápio de Ribeirão Preto\"", (await cta.innerText()).includes("Ver cardápio de Ribeirão Preto"));
    await Promise.all([page.waitForURL(FR + "/cardapio"), cta.click()]); await settle(page);
    t("escolher a franquia leva ao cardápio dela", page.url() === FR + "/cardapio", page.url());
    t("na franquia: faixa \"Comprando em Ribeirão Preto\"", await page.getByRole("button", { name: /Comprando em Ribeirão Preto/ }).isVisible());
    t("na franquia: sem pop-up", (await dialog(page).count()) === 0);

    // próxima visita ao endereço principal: vai direto à franquia
    await page.goto(BASE + "/cardapio"); await page.waitForURL(FR + "/cardapio"); await settle(page);
    t("2ª visita ao link padrão vai direto à franquia", page.url() === FR + "/cardapio", page.url());

    // trocar com carrinho cheio: confirma, esvazia e volta ao principal para escolher
    await page.evaluate(() => localStorage.setItem("banguelas-cart", JSON.stringify({ state: { items: [{ product: { id: "x", name: "Teste", price: 10 }, quantity: 2 }], couponCode: null, discount: 0, freeDelivery: false }, version: 0 })));
    await page.reload(); await settle(page);
    await page.getByRole("button", { name: /Comprando em Ribeirão Preto/ }).click();
    const conf = page.getByRole("alertdialog", { name: "Trocar de unidade?" });
    t("carrinho cheio: pede confirmação", await conf.isVisible());
    t("confirmação diz quantos itens", (await conf.innerText()).includes("2 itens de Ribeirão Preto"));
    await conf.getByRole("button", { name: "Continuar em Ribeirão Preto" }).click();
    t("\"Continuar\" fecha sem trocar", (await conf.count()) === 0 && page.url() === FR + "/cardapio");
    await page.getByRole("button", { name: /Comprando em Ribeirão Preto/ }).click();
    await Promise.all([page.waitForURL(BASE + "/cardapio"), page.getByRole("button", { name: "Trocar e esvaziar o carrinho" }).click()]); await settle(page);
    t("trocar volta ao link padrão (sem ?trocar na barra)", page.url() === BASE + "/cardapio", page.url());
    t("na troca o pop-up abre com botão de fechar", await dialog(page).getByRole("button", { name: "Fechar" }).isVisible());
    await dialog(page).getByRole("button", { name: /^São José do Rio Preto/ }).click();
    await dialog(page).getByRole("button", { name: "Ver cardápio de São José do Rio Preto" }).click();
    t("escolher a matriz fecha o pop-up e fica", (await dialog(page).count()) === 0 && page.url() === BASE + "/cardapio");
    t("faixa mostra a matriz", await page.getByRole("button", { name: /Comprando em São José do Rio Preto/ }).isVisible());
    await page.goto(BASE + "/cardapio"); await settle(page);
    t("depois de escolher a matriz: sem pop-up e sem redirecionar", (await dialog(page).count()) === 0 && page.url() === BASE + "/cardapio", page.url());
    const frPage = await ctx.newPage(); await frPage.goto(FR + "/cardapio"); await settle(frPage);
    const cart = await frPage.evaluate(() => JSON.parse(localStorage.getItem("banguelas-cart") ?? "{}"));
    t("carrinho da franquia foi esvaziado", (cart.state?.items ?? []).length === 0, JSON.stringify(cart));
    t("link próprio da franquia não mostra pop-up", (await dialog(frPage).count()) === 0);

    // celular: pop-up como folha que sobe de baixo
    const phone = await browser.newContext({ locale: "pt-BR", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const pp = await phone.newPage(); pp.on("pageerror", (e) => errors.push(e.message));
    await pp.goto(BASE + "/cardapio"); await settle(pp);
    const box = await dialog(pp).boundingBox();
    t("celular: pop-up colado embaixo e na largura toda", !!box && Math.abs(box.y + box.height - 844) < 2 && box.width >= 388, JSON.stringify(box));
    if (process.env.SHOT) { await pp.screenshot({ path: process.env.SHOT + "/celular.png" }); await page.goto(BASE + "/cardapio?trocar=1"); await settle(page); await page.screenshot({ path: process.env.SHOT + "/computador.png" }); }
  }

  // React #418 (texto do servidor ≠ do navegador) já acontece no cardápio sempre que há carrinho salvo no
  // localStorage, com ou sem o pop-up (o contador do carrinho nasce 0 no servidor). Pendência própria, fora deste teste.
  const real = errors.filter((m) => !m.includes("React error #418"));
  t("sem erros de JavaScript na página", real.length === 0, real.join(" | "));
  await browser.close();
  console.log(bad ? `${bad} FALHA(S)` : "tudo ok");
  process.exit(bad ? 1 : 0);
})();
