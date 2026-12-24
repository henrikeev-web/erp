import { HQ_SLUG } from "./unit-host";

type HeaderBag = { get(name: string): string | null };

const first = (v: string | null) => (v ?? "").split(",")[0].trim().toLowerCase();

/**
 * Origem pública de OUTRA unidade, montada só a partir do slug (vem do banco) e das variáveis de ambiente.
 * Produção (BASE_DOMAIN + AUTH_HOST): matriz → https://AUTH_HOST; franquia → https://slug.BASE_DOMAIN.
 * Dev (host *.localhost): http(s)://[slug.]localhost:porta. Fora disso devolve null (não dá para montar).
 * Nunca usa o Host da request como destino: ele só serve para descobrir porta/protocolo em dev.
 */
export function unitOrigin(slug: string, headers: HeaderBag): string | null {
  const base = process.env.BASE_DOMAIN?.toLowerCase();
  const authHost = process.env.AUTH_HOST?.toLowerCase();
  if (base && authHost) return slug === HQ_SLUG ? `https://${authHost}` : `https://${slug}.${base}`;

  const host = first(headers.get("x-forwarded-host")) || first(headers.get("host"));
  const [hostname, port] = host.split(":");
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    const proto = first(headers.get("x-forwarded-proto")) === "https" ? "https" : "http";
    const name = slug === HQ_SLUG ? "localhost" : `${slug}.localhost`;
    return `${proto}://${name}${port ? `:${port}` : ""}`;
  }
  return null;
}

/** A sessão vale em todas as unidades? (COOKIE_DOMAIN em produção.) Sem isso, a outra unidade pede login de novo. */
export function sessionIsShared(): boolean {
  return !!process.env.COOKIE_DOMAIN;
}
