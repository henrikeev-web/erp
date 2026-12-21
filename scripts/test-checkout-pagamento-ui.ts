// Checkout da loja no Chromium: opções de pagamento e ida direta à InfinitePay.
// A resposta do /api/checkout e a página da InfinitePay são simuladas pelo Playwright (nenhum gateway real é chamado).
// Uso: BASE=... npx tsx scripts/test-checkout-pagamento-ui.ts
import { chromium } from "playwright";
const BASE = process.env.BASE ?? "http://localhost:3998";
const FAKE_PAY = "https://checkout.infinitepay.io/fake/ui-teste";
let bad = 0;
const t = (name: string, ok: boolean, extra = "") => { if (!ok) bad++; console.log(ok ? "ok  " : "FAIL", name, ok ? "" : extra); };

(async () => {
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await (await browser.newContext({ locale: "pt-BR" })).newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  (globalThis as any).__page = page;
  if (process.env.SHOT) page.on("console", (m) => console.log("console:", m.type(), m.text()));

  // pagamento online ligado na unidade; pedido criado devolve um link (simulado)
  await page.route("**/api/unit", async (r) => { const res = await r.fetch(); const j = await res.json(); await r.fulfill({ json: { ...j, onlinePayment: true } }); });
  let checkoutBody: any = null;
  await page.route("**/api/checkout", async (r) => {
    checkoutBody = r.request().postDataJSON();
    await r.fulfill({ json: { id: "pedido-ui-teste", number: 4242, total: 10, paymentLinkUrl: FAKE_PAY, paymentLinkFailed: false } });
  });
  await page.route("https://checkout.infinitepay.io/**", (r) => r.fulfill({ contentType: "text/html", body: "<html><body><h1>InfinitePay simulada</h1></body></html>" }));

  await page.goto(BASE + "/cardapio");
  await page.locator('button[aria-label="Adicionar ao carrinho"]').first().click();
  await page.click(".bgl-cart-btn");
  const cart = await page.innerText("body");
  t("carrinho: sem taxa fixa de R$ 7,90", !cart.includes("7,90"));
  t("carrinho: sem promessa de frete grátis", !/frete grátis/i.test(cart));
  t("carrinho: entrega calculada no checkout", cart.includes("calculada no checkout"));
  await page.click("text=Finalizar pedido >> nth=-1");
  await page.fill('input[placeholder="Seu nome"]', "Teste Checkout");
  await page.fill('input[placeholder="(11) 99999-9999"]', "17999990077");

  // entrega: endereço sem zona é bloqueado no passo do endereço (antes seguia com frete R$ 0)
  await page.click("text=Continuar");
  await page.fill('input[placeholder="00000-000"]', "13010-000");
  await page.fill('input[placeholder="Rua..."]', "Rua X");
  await page.fill('input[placeholder="N°"]', "10");
  await page.fill('input[placeholder="Bairro"]', "Centro");
  await page.fill('input[placeholder="Cidade"]', "Campinas");
  await page.click("text=Continuar");
  await page.waitForSelector("text=Ainda não entregamos neste endereço", { timeout: 10000 }).then(() => t("entrega fora da área: bloqueada com aviso", true), () => t("entrega fora da área: bloqueada com aviso", false));
  t("entrega fora da área: não avança para o pagamento", !(await page.isVisible("text=Pague na entrega")));
  // endereço dentro da zona (seed: São Paulo, R$ 8): mostra a taxa e avança
  await page.fill('input[placeholder="Cidade"]', "São Paulo");
  await page.click("text=Continuar");
  await page.waitForSelector("text=Pague na entrega", { timeout: 10000 }).then(() => t("entrega na zona: avança para o pagamento", true), () => t("entrega na zona: avança para o pagamento", false));
  await page.click("text=Voltar >> nth=-1"); // volta ao endereço
  await page.click("text=Voltar >> nth=-1"); // volta aos dados
  await page.click("text=Retirada");
  await page.click("text=Continuar");

  await page.waitForSelector("text=Pague na entrega");
  await page.waitForSelector("text=PIX Online", { timeout: 10000 }).catch(() => {}); // /api/unit responde depois de abrir o modal
  const body = await page.innerText("body");
  t("PIX na entrega não aparece", !body.includes("PIX na entrega"));
  t("Débito na entrega não aparece", !body.includes("Débito na entrega"));
  t("Cartão na entrega aparece", body.includes("Cartão na entrega"));
  t("Dinheiro aparece", body.includes("Dinheiro"));
  t("PIX Online e Cartão Online aparecem", body.includes("PIX Online") && body.includes("Cartão Online"));

  await page.click("text=PIX Online");
  await page.click("text=Continuar");
  await page.waitForSelector('button:has-text("Confirmar pedido")');
  await Promise.all([page.waitForURL(FAKE_PAY, { timeout: 15000 }), page.click('button:has-text("Confirmar pedido")')]);
  t("checkout enviou ONLINE_PIX", checkoutBody?.paymentMethod === "ONLINE_PIX", JSON.stringify(checkoutBody?.paymentMethod));
  t("confirmar leva direto à página de pagamento (mesma aba)", page.url() === FAKE_PAY, page.url());

  // cliente volta sem pagar: cai na página de retorno do pedido, não no cardápio vazio
  await page.goBack();
  await page.waitForLoadState("load");
  const back = new URL(page.url());
  t("voltar leva à página de retorno do pedido", back.pathname === "/pedido/retorno" && back.searchParams.get("order_nsu") === "pedido-ui-teste", page.url());

  // pagamento na entrega continua sem redirecionar
  await page.route("**/api/checkout", (r) => r.fulfill({ json: { id: "pedido-ui-2", number: 4243, total: 10, paymentLinkUrl: null, paymentLinkFailed: false } }));
  await page.goto(BASE + "/cardapio");
  await page.locator('button[aria-label="Adicionar ao carrinho"]').first().click();
  await page.click(".bgl-cart-btn");
  await page.click("text=Finalizar pedido >> nth=-1");
  await page.fill('input[placeholder="Seu nome"]', "Teste Checkout");
  await page.fill('input[placeholder="(11) 99999-9999"]', "17999990077");
  await page.click("text=Retirada");
  await page.click("text=Continuar");
  await page.click("text=Cartão na entrega");
  await page.click("text=Continuar");
  await page.click('button:has-text("Confirmar pedido")');
  await page.waitForSelector("text=Pedido realizado!");
  t("cartão na entrega: fica na tela de sucesso, sem redirecionar", new URL(page.url()).pathname === "/cardapio", page.url());

  t("sem erro de JavaScript na página", errors.length === 0, errors.join(" | "));
  await browser.close();
  console.log(bad ? `\n${bad} FALHA(S)` : "\ntudo ok");
  process.exit(bad ? 1 : 0);
})().catch(async (e) => {
  console.error("FALHA", e);
  if (process.env.SHOT) await (globalThis as any).__page?.screenshot({ path: process.env.SHOT }).catch(() => {});
  process.exit(2);
});
