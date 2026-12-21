// Zona de entrega pelo endereço (src/lib/delivery-zone.ts), com Google e OpenStreetMap simulados.
// Precisa de banco (cria e apaga uma unidade de teste com as zonas reais da matriz). Uso: npx tsx scripts/test-delivery-zone.ts
import { prisma } from "../src/lib/prisma";
import { quoteZone } from "../src/lib/delivery-zone";

let bad = 0;
const t = (name: string, got: unknown, want: unknown) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(ok ? "ok  " : "FAIL", name, ok ? "" : `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`); };

const LOJA = { lat: -20.8110123, lon: -49.3872859 };
// ponto a X km (em linha reta) ao norte da loja
const north = (km: number) => ({ lat: LOJA.lat + km / 111.195, lon: LOJA.lon });

// respostas simuladas
let google: any = null, osmRua: any[] = [], osmCep: any[] = [];
const calls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init: any) => {
  const u = String(url);
  if (u.startsWith("https://maps.googleapis.com/")) { calls.push("google"); return new Response(JSON.stringify(google ?? { status: "ZERO_RESULTS", results: [] })); }
  if (u.startsWith("https://nominatim.openstreetmap.org/")) {
    const ua = new Headers(init?.headers).get("user-agent") ?? "";
    if (ua.includes("@")) throw new Error("User-Agent com e-mail");
    if (u.includes("postalcode=")) { calls.push("osm-cep"); return new Response(JSON.stringify(osmCep)); }
    calls.push("osm-rua"); return new Response(JSON.stringify(osmRua));
  }
  return realFetch(url, init);
}) as any;

const gResult = (p: { lat: number; lon: number }, types: string[], city = "São José do Rio Preto") => ({
  status: "OK",
  results: [{ types, geometry: { location: { lat: p.lat, lng: p.lon } }, address_components: [{ long_name: city, types: ["administrative_area_level_2", "political"] }] }],
});
const osm = (p: { lat: number; lon: number }, city = "São José do Rio Preto", cls = "highway") => [{ lat: String(p.lat), lon: String(p.lon), class: cls, type: "residential", address: { city } }];

let n = 0;
const addr = (extra: Record<string, string> = {}) => ({ cep: "15061-320", street: `Rua Teste ${++n}`, number: "100", neighborhood: "Jardim", city: "São José do Rio Preto", state: "SP", ...extra });

(async () => {
  const hq: any = await prisma.unit.findFirst({ where: { type: "HQ" } });
  const unit: any = await prisma.unit.create({ data: { brandId: hq.brandId, type: "FRANCHISE", name: "Zona teste", slug: "zona-teste-" + Date.now() } });
  const zonas = [[2, 8], [3, 10], [5, 13], [7, 15], [9, 16], [10, 17], [12, 18], [14, 22], [19, 25], [23, 28]];
  for (const [km, fee] of zonas) await prisma.deliveryZone.create({ data: { unitId: unit.id, name: `Até ${km} KM`, maxRadiusKm: km, fee, cities: ["São José do Rio Preto"], neighborhoods: [] } });
  try {
    process.env.GOOGLE_MAPS_API_KEY = "chave-teste";
    // distância = linha reta × 1,3
    google = gResult(north(1.0), ["street_address"]); // 1,3 km
    let q = await quoteZone(unit.id, addr());
    t("Google 1,3 km → Até 2 KM (R$ 8)", [q.reason, q.zone?.name, q.zone?.fee], ["ok", "Até 2 KM", 8]);
    t("distância informada ≈ 1,3 km", Math.abs(q.distanceKm! - 1.3) < 0.02, true);

    google = gResult(north(2.0), ["street_address"]); // 2,6 km
    q = await quoteZone(unit.id, addr());
    t("Google 2,6 km → Até 3 KM (R$ 10)", [q.zone?.name, q.zone?.fee], ["Até 3 KM", 10]);

    google = gResult(north(4.0), ["route"]); // 5,2 km
    q = await quoteZone(unit.id, addr());
    t("Google 5,2 km (rua) → Até 7 KM (R$ 15)", [q.zone?.name, q.zone?.fee], ["Até 7 KM", 15]);

    google = gResult(north(20), ["street_address"]); // 26 km
    q = await quoteZone(unit.id, addr());
    t("26 km → fora do raio, sem zona (não cai na zona por cidade)", [q.reason, q.zone], ["out_of_range", null]);

    // Google impreciso ou de outra cidade é descartado; cai no OpenStreetMap pela rua
    google = gResult(north(0.5), ["locality", "political"]);
    osmRua = osm(north(6.0)); // 7,8 km
    calls.length = 0;
    q = await quoteZone(unit.id, addr());
    t("Google só com a cidade é descartado → OSM pela rua (7,8 km → Até 9 KM)", [q.zone?.name, calls], ["Até 9 KM", ["google", "osm-rua"]]);

    google = gResult(north(0.5), ["street_address"], "Mirassol");
    osmRua = osm(north(1.0));
    q = await quoteZone(unit.id, addr());
    t("Google em outra cidade é descartado", q.zone?.name, "Até 2 KM");

    // OSM: rua em outra cidade descartada; cai no CEP
    google = null;
    osmRua = osm(north(0.2), "Bady Bassitt");
    osmCep = osm(north(3.0)); // 3,9 km
    calls.length = 0;
    q = await quoteZone(unit.id, addr());
    t("OSM rua em outra cidade é descartada → CEP (3,9 km → Até 5 KM)", [q.zone?.name, calls], ["Até 5 KM", ["google", "osm-rua", "osm-cep"]]);

    // nada localiza: sem zona, motivo not_located (era aqui que o frete saía R$ 0)
    osmRua = []; osmCep = [];
    q = await quoteZone(unit.id, addr());
    t("não localizado → sem zona (not_located)", [q.reason, q.zone], ["not_located", null]);

    // sem chave do Google: não chama o Google
    delete process.env.GOOGLE_MAPS_API_KEY;
    osmRua = osm(north(1.0));
    calls.length = 0;
    q = await quoteZone(unit.id, addr());
    t("sem GOOGLE_MAPS_API_KEY: vai direto ao OSM", [q.zone?.name, calls], ["Até 2 KM", ["osm-rua"]]);

    // cache: mesmo endereço não consulta de novo
    const fixed = addr();
    osmRua = osm(north(1.0));
    await quoteZone(unit.id, fixed);
    calls.length = 0;
    await quoteZone(unit.id, fixed);
    t("cache: mesmo endereço não chama o mapa de novo", calls, []);

    // zona inativa não conta
    await prisma.deliveryZone.updateMany({ where: { unitId: unit.id, maxRadiusKm: 2 }, data: { active: false } });
    osmRua = osm(north(1.0));
    q = await quoteZone(unit.id, addr());
    t("zona de 2 km inativa → próxima (Até 3 KM)", q.zone?.name, "Até 3 KM");
    t("resposta não traz custo do entregador", Object.keys(q.zone ?? {}).includes("courierFee"), false);
  } finally {
    await prisma.deliveryZone.deleteMany({ where: { unitId: unit.id } });
    await prisma.unit.delete({ where: { id: unit.id } });
  }
  console.log(bad ? `\n${bad} FALHA(S)` : "\ntudo ok");
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
