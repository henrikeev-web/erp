const R = 6371; // Earth radius in km
const ROAD_FACTOR = 1.3; // crow-fly → estimated road distance

export function haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (v: number) => (v * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const crowFly = R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return crowFly * ROAD_FACTOR;
}

// Loja da matriz: Rua Boa Vista, 1142 - Boa Vista, São José do Rio Preto (CEP 15025-010), pelo Google Geocoding
// (ROOFTOP) em 2026-12-21. O padrão antigo (-20.8189, -49.3750) ficava 1,5 km longe da loja. WAREHOUSE_LAT/LNG sobrescrevem.
export const WAREHOUSE_LAT = parseFloat(process.env.WAREHOUSE_LAT || "-20.8110123");
export const WAREHOUSE_LNG = parseFloat(process.env.WAREHOUSE_LNG || "-49.3872859");
