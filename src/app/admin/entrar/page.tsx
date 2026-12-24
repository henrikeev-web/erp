import { getServerSession } from "next-auth";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getCurrentUnit } from "@/lib/unit";
import { sessionIsShared, unitOrigin } from "@/lib/admin-home";

export const dynamic = "force-dynamic";

const STAFF_ROLES = ["SUPER_ADMIN", "ADMIN", "STAFF"];

/**
 * Depois do login (e quando alguém abre o painel da unidade errada): leva o usuário ao painel DA UNIDADE DELE.
 * Login único: o franqueado entra pelo link padrão (cardapio.banguelas.com.br/admin/login) e cai na franquia.
 * A unidade vem do banco (sessão conferida), nunca da URL. SUPER_ADMIN fica onde está (acessa qualquer unidade).
 */
export default async function EntrarPage() {
  const session = await getServerSession(authOptions);
  const user = session?.user;
  if (!user || !STAFF_ROLES.includes(user.role) || !user.unitId) redirect("/admin/login");

  const here = await getCurrentUnit();
  if (user.role === "SUPER_ADMIN" || (here && here.id === user.unitId)) redirect("/admin");

  const home = await prisma.unit.findUnique({ where: { id: user.unitId }, select: { slug: true, name: true, active: true } });
  if (!home || !home.active) redirect("/admin/login?erro=unidade-inativa");

  const origin = unitOrigin(home.slug, await headers());
  if (!origin) redirect("/admin/login?erro=unidade");

  // Com a sessão compartilhada entre os subdomínios o usuário já chega logado; sem ela, entra de novo lá.
  const unidade = encodeURIComponent(home.name);
  redirect(sessionIsShared() ? `${origin}/admin` : `${origin}/admin/login?unidade=${unidade}`);
}
