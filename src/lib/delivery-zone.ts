// Zona de entrega a partir do ENDEREÇO (fonte única para o cardápio e para o servidor).
// A distância é medida da loja (WAREHOUSE_LAT/LNG) até o endereço localizado, em linha reta × fator de estrada.
// Localização: Google Geocoding (GOOGLE_MAPS_API_KEY, acha pelo número) → OpenStreetMap pela rua → pelo CEP.
// Endereço que não for localizado NÃO recebe zona: o checkout bloqueia a entrega (nunca frete R$ 0 por falha).
import { prisma } from "@/lib/prisma";
import { haversineDistance, WAREHOUSE_LAT, WAREHOUSE_LNG } from "@/lib/haversine";

export interface AddressInput {
  cep?: string | null;
  street?: string | null;
  number?: string | null;
  neighborhood?: string | null;
  city?: string | null;
  state?: string | null;
}

export interface GeoPoint { lat: number; lon: number; source: "google" | "osm-rua" | "osm-cep" }

const norm = (s: string | null | undefined) =>
  (s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

// ── cache (acertos 24 h, falhas 10 min: uma falha passageira não fica presa até reiniciar) ──
const HIT_TTL = 24 * 3600_000, MISS_TTL = 10 * 60_000, MAX = 3000;
const cache = new Map<string, { at: number; v: GeoPoint | null }>();
function cacheGet(k: string) {
  const e = cache.get(k);
  if (!e) return undefined;
  if (Date.now() - e.at > (e.v ? HIT_TTL : MISS_TTL)) { cache.delete(k); return undefined; }
  return e.v;
}
function cacheSet(k: string, v: GeoPoint | null) {
  if (cache.size >= MAX) cache.delete(cache.keys().next().value as string);
  cache.set(k, { at: Date.now(), v });
}

// Nominatim pede um identificador do app; contato opcional por variável de ambiente
const OSM_UA = process.env.NOMINATIM_CONTACT ? `BanguelasERP/1.0 (${process.env.NOMINATIM_CONTACT})` : "BanguelasERP/1.0";
const fetchJson = async (url: string, init?: RequestInit) => {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(6000), cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

/** Google: só aceita resultado na cidade informada e mais preciso que bairro/cidade. */
async function googleGeocode(a: AddressInput): Promise<GeoPoint | null> {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!key) return null;
  const cep = (a.cep ?? "").replace(/\D/g, "");
  const address = [`${a.street ?? ""}, ${a.number ?? ""}`, a.neighborhood, `${a.city ?? ""} - ${a.state ?? ""}`, cep, "Brasil"].filter(Boolean).join(", ");
  const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&components=country:BR&language=pt-BR&key=${encodeURIComponent(key)}`;
  const data = await fetchJson(url);
  if (data.status !== "OK" || !Array.isArray(data.results) || !data.results.length) {
    if (data.status !== "ZERO_RESULTS") console.error("[entrega] Google Geocoding:", data.status, data.error_message ?? "");
    return null;
  }
  const r = data.results[0];
  const city = (r.address_components ?? []).find((c: any) => c.types?.includes("administrative_area_level_2") || c.types?.includes("locality"));
  if (a.city && city && norm(city.long_name) !== norm(a.city)) return null; // caiu em outra cidade
  const precise = ["street_address", "premise", "subpremise", "route", "postal_code", "establishment", "intersection"].some((t) => r.types?.includes(t));
  if (!precise) return null; // só bairro/cidade: medir do centro da cidade daria taxa errada
  return { lat: r.geometry.location.lat, lon: r.geometry.location.lng, source: "google" };
}

async function osmByStreet(a: AddressInput): Promise<GeoPoint | null> {
  if (!a.street?.trim() || !a.city?.trim()) return null; // sem rua o Nominatim devolve o centro do estado
  const q = new URLSearchParams({ street: `${a.number ?? ""} ${a.street}`.trim(), city: a.city, state: a.state ?? "", country: "Brasil", format: "json", limit: "1", addressdetails: "1" });
  const d = await fetchJson(`https://nominatim.openstreetmap.org/search?${q}`, { headers: { "User-Agent": OSM_UA } });
  if (!Array.isArray(d) || !d.length) return null;
  const ad = d[0].address ?? {};
  const city = ad.city ?? ad.town ?? ad.municipality ?? ad.village;
  if (city && norm(city) !== norm(a.city)) return null; // caiu em outra cidade
  if (!(d[0].class === "highway" || d[0].class === "building" || d[0].class === "place" && d[0].type === "house")) return null; // só rua/imóvel
  return { lat: parseFloat(d[0].lat), lon: parseFloat(d[0].lon), source: "osm-rua" };
}

async function osmByCep(a: AddressInput): Promise<GeoPoint | null> {
  const cep = (a.cep ?? "").replace(/\D/g, "");
  if (cep.length !== 8) return null;
  const d = await fetchJson(`https://nominatim.openstreetmap.org/search?postalcode=${cep}&country=BR&format=json&limit=1`, { headers: { "User-Agent": OSM_UA } });
  if (!Array.isArray(d) || !d.length) return null;
  return { lat: parseFloat(d[0].lat), lon: parseFloat(d[0].lon), source: "osm-cep" };
}

/** Localiza o endereço. Null = não localizado com segurança (o checkout bloqueia a entrega). */
export async function geocodeAddress(a: AddressInput): Promise<GeoPoint | null> {
  const k = [a.cep?.replace(/\D/g, ""), a.street, a.number, a.neighborhood, a.city, a.state].map((x) => norm(x)).join("|");
  const hit = cacheGet(k);
  if (hit !== undefined) return hit;
  let found: GeoPoint | null = null;
  for (const fn of [googleGeocode, osmByStreet, osmByCep]) {
    try { found = await fn(a); } catch (e) { console.error(`[entrega] ${fn.name}:`, (e as Error).message); }
    if (found) break;
  }
  cacheSet(k, found);
  return found;
}

export interface ZoneQuote {
  zone: { id: string; name: string; fee: number; freeAbove: number | null; minOrder: number } | null;
  distanceKm: number | null;
  reason: "ok" | "not_located" | "out_of_range" | "no_zones";
}

/**
 * Zona do endereço na unidade. Zonas com raio (maxRadiusKm) são escolhidas pela distância da loja: a menor que
 * cobre o endereço. Zonas sem raio (legado) casam por bairro/cidade. Se a unidade usa raio e o endereço não foi
 * localizado, NÃO cai no legado por cidade (cobraria a taxa errada).
 * A resposta não traz o custo do entregador (`courierFee` é interno).
 */
export async function quoteZone(unitId: string, a: AddressInput): Promise<ZoneQuote> {
  const zones = await prisma.deliveryZone.findMany({ where: { unitId, active: true }, orderBy: { maxRadiusKm: "asc" } });
  if (!zones.length) return { zone: null, distanceKm: null, reason: "no_zones" };
  const pick = (z: any) => ({ id: z.id, name: z.name, fee: z.fee, freeAbove: z.freeAbove ?? null, minOrder: z.minOrder ?? 0 });

  const radius = zones.filter((z: any) => z.maxRadiusKm != null);
  let located = false, distanceKm: number | null = null;
  if (radius.length) {
    const geo = await geocodeAddress(a);
    if (geo) {
      located = true;
      distanceKm = Math.round(haversineDistance(WAREHOUSE_LAT, WAREHOUSE_LNG, geo.lat, geo.lon) * 100) / 100;
      const z = radius.find((z: any) => distanceKm! <= z.maxRadiusKm);
      if (z) return { zone: pick(z), distanceKm, reason: "ok" };
    }
  }
  const legacy = zones.filter((z: any) => z.maxRadiusKm == null);
  const nb = norm(a.neighborhood), city = norm(a.city);
  // bairro só vale dentro das cidades da zona (senão "Centro" de qualquer cidade casaria)
  const z = legacy.find((z: any) => {
    const cityOk = city && z.cities.some((c: string) => norm(c) === city);
    const nbOk = nb && z.neighborhoods.some((n: string) => norm(n) === nb);
    return cityOk || (nbOk && z.cities.length === 0);
  });
  if (z) return { zone: pick(z), distanceKm, reason: "ok" };
  return { zone: null, distanceKm, reason: radius.length && !located ? "not_located" : "out_of_range" };
}

export const NO_DELIVERY_MESSAGE: Record<Exclude<ZoneQuote["reason"], "ok">, string> = {
  not_located: "Não conseguimos calcular a entrega para este endereço. Confira rua e número, escolha Retirada ou fale com a gente pelo WhatsApp.",
  out_of_range: "Ainda não entregamos neste endereço. Escolha Retirada ou fale com a gente pelo WhatsApp.",
  no_zones: "Entrega indisponível no momento. Escolha Retirada ou fale com a gente pelo WhatsApp.",
};
