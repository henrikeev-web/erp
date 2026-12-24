import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider from "next-auth/providers/google";
import { cookies } from "next/headers";
import { prisma } from "./prisma";
import { getCurrentUnit, getUnitBySlug } from "./unit";
import { LOGIN_COOKIE, parseLoginCookie } from "./google-login";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { clearKey, clientIp, isBlocked, recordFailure } from "./rate-limit";

const adminLoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
});

const customerLoginSchema = z.object({
  identifier: z.string().min(3),
  password: z.string().min(6),
});

// Força bruta: 5 senhas erradas por conta e 20 por IP a cada 15 min. Sucesso zera o contador da conta.
// Erro "RATE_LIMITED" chega ao front como result.error (as telas mostram a mensagem própria).
const LOGIN_WINDOW = 15 * 60_000;
const LOGIN_MAX_PER_ACCOUNT = 5;
const LOGIN_MAX_PER_IP = 20;

function loginGuard(accountKey: string, headers: Record<string, unknown> | undefined) {
  const ipKey = `login-ip:${clientIp((headers ?? {}) as Record<string, string | string[] | undefined>)}`;
  if (!isBlocked(accountKey, LOGIN_MAX_PER_ACCOUNT).ok || !isBlocked(ipKey, LOGIN_MAX_PER_IP).ok) throw new Error("RATE_LIMITED");
  return {
    fail() { recordFailure(accountKey, LOGIN_WINDOW); recordFailure(ipKey, LOGIN_WINDOW); },
    success() { clearKey(accountKey); },
  };
}

// Nome PRÓPRIO para a sessão compartilhada entre subdomínios (COOKIE_DOMAIN). Se fosse o mesmo nome do cookie
// padrão (só do host), quem já estava logado ficaria com dois cookies iguais: o "sair" apagaria só o novo e o antigo
// manteria a pessoa logada. Com outro nome o cookie antigo é simplesmente ignorado (todos entram de novo uma vez).
export const SHARED_SESSION_COOKIE = "__Secure-bgl.session-token";

/** Nome do cookie de sessão em uso (mesma regra do next-auth), para quem precisa ler o token na mão. */
export function sessionCookieName(): { name: string; secure: boolean } {
  if (process.env.COOKIE_DOMAIN) return { name: SHARED_SESSION_COOKIE, secure: true };
  const secure = (process.env.NEXTAUTH_URL ?? "").startsWith("https://");
  return { name: secure ? "__Secure-next-auth.session-token" : "next-auth.session-token", secure };
}

export const authOptions: NextAuthOptions = {
  // Revogação é imediata (o callback `session` confere o banco); este prazo só limita um token esquecido por aí
  session: { strategy: "jwt", maxAge: 7 * 24 * 60 * 60 },
  pages: {
    signIn: "/admin/login",
  },
  providers: [
    CredentialsProvider({
      id: "credentials",
      name: "credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Senha", type: "password" },
      },
      async authorize(credentials, req) {
        const parsed = adminLoginSchema.safeParse(credentials);
        if (!parsed.success) return null;

        const guard = loginGuard(`login-admin:${parsed.data.email.toLowerCase()}`, req?.headers);
        const user = await prisma.user.findUnique({
          where: { email: parsed.data.email },
        });

        if (!user || !user.passwordHash || !user.active) { guard.fail(); return null; }

        const valid = await bcrypt.compare(parsed.data.password, user.passwordHash);
        if (!valid) { guard.fail(); return null; }
        guard.success();

        return {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          unitId: user.unitId ?? undefined,
          sv: user.sessionVersion ?? 0,
        };
      },
    }),
    CredentialsProvider({
      id: "customer-credentials",
      name: "customer",
      credentials: {
        identifier: { label: "Telefone ou Email", type: "text" },
        password: { label: "Senha", type: "password" },
      },
      async authorize(credentials, req) {
        const parsed = customerLoginSchema.safeParse(credentials);
        if (!parsed.success) return null;

        const unit = await getCurrentUnit();
        if (!unit) return null;

        const identifier = parsed.data.identifier.trim();
        const guard = loginGuard(`login-cust:${unit.id}:${identifier.toLowerCase()}`, req?.headers);
        const customer = await prisma.customer.findFirst({
          where: {
            unitId: unit.id,
            OR: [{ phone: identifier }, { email: identifier }],
            active: true,
          },
        });

        if (!customer || !customer.passwordHash) { guard.fail(); return null; }

        const valid = await bcrypt.compare(parsed.data.password, customer.passwordHash);
        if (!valid) { guard.fail(); return null; }
        guard.success();

        return {
          id: customer.id,
          name: customer.name,
          email: customer.email,
          phone: customer.phone,
          role: "CUSTOMER",
          unitId: unit.id,
        };
      },
    }),
    // Login Google (só clientes). Sempre acontece no AUTH_HOST; ver src/lib/google-login.ts
    ...(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
      ? [GoogleProvider({ clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET })]
      : []),
  ],
  // Com COOKIE_DOMAIN (produção) a sessão vale em todos os subdomínios: o cliente loga no domínio
  // principal e já chega logado na cidade. A unidade da sessão é conferida em cada request.
  ...(process.env.COOKIE_DOMAIN
    ? {
        cookies: {
          sessionToken: {
            name: SHARED_SESSION_COOKIE,
            options: { httpOnly: true, sameSite: "lax" as const, path: "/", secure: true, domain: process.env.COOKIE_DOMAIN },
          },
        },
      }
    : {}),
  callbacks: {
    // Google só entra com e-mail verificado
    signIn({ account, profile }) {
      if (account?.provider === "google") {
        return (profile as { email_verified?: boolean } | undefined)?.email_verified === true;
      }
      return true;
    },
    async jwt({ token, user, account, profile, trigger, session }) {
      if (account?.provider === "google") {
        const intent = parseLoginCookie((await cookies()).get(LOGIN_COOKIE)?.value);
        const unit = await getUnitBySlug(intent.unit);
        const g = profile as { sub?: string; email?: string; name?: string } | undefined;
        if (!unit || !g?.sub || !g.email) return { ...token, role: undefined, id: undefined };

        const customer =
          (await prisma.customer.findFirst({ where: { unitId: unit.id, googleId: g.sub } })) ??
          (await prisma.customer.findFirst({ where: { unitId: unit.id, email: g.email } }));

        if (customer) {
          if (!customer.active) return { ...token, role: undefined, id: undefined };
          if (!customer.googleId) await prisma.customer.update({ where: { id: customer.id }, data: { googleId: g.sub } });
          return { ...token, id: customer.id, role: "CUSTOMER", phone: customer.phone, unitId: unit.id, name: customer.name };
        }
        // Primeiro acesso: falta o telefone (obrigatório). Sessão pendente até /completar-cadastro.
        return { ...token, id: "", role: "CUSTOMER_PENDING", unitId: unit.id, googleId: g.sub, googleEmail: g.email, name: g.name ?? token.name };
      }

      // Conclusão do cadastro: o cliente só passa de PENDING para CUSTOMER se o registro existir na
      // mesma unidade e estiver vinculado ao MESMO googleId do token (nada vem do corpo da request).
      if (trigger === "update" && token.role === "CUSTOMER_PENDING" && (session as { customerId?: string } | undefined)?.customerId) {
        const c = await prisma.customer.findFirst({
          where: { id: (session as { customerId: string }).customerId, unitId: token.unitId, googleId: token.googleId, active: true },
        });
        if (c) return { ...token, id: c.id, role: "CUSTOMER", phone: c.phone, name: c.name };
        return token;
      }

      if (user) {
        token.role = (user as { role?: string }).role;
        token.id = user.id;
        const uu = user as { unitId?: string; sv?: number };
        if (uu.unitId) token.unitId = uu.unitId;
        if (uu.sv !== undefined) token.sv = uu.sv;
        const u = user as { phone?: string };
        if (u.phone) token.phone = u.phone;
      }
      return token;
    },
    // Roda a CADA getServerSession/useSession. Para staff e cliente confere o banco: usuário desativado, senha trocada
    // (sessionVersion) ou conta apagada derrubam a sessão na hora, e papel/unidade vêm do banco, nunca do token.
    // Sessão revogada devolve só { expires }: todo `session?.user` do sistema passa a falhar.
    async session({ session, token }) {
      const dead = { expires: session.expires } as typeof session;
      const role = token.role as string | undefined;
      let userRole = role;
      let unitId = token.unitId as string | undefined;
      let mustChangePassword = false;

      if (role === "SUPER_ADMIN" || role === "ADMIN" || role === "STAFF") {
        const u = await prisma.user.findUnique({ where: { id: token.id as string }, select: { active: true, role: true, unitId: true, sessionVersion: true, mustChangePassword: true } });
        if (!u || !u.active || u.sessionVersion !== (token.sv ?? 0)) return dead;
        userRole = u.role;
        unitId = u.unitId;
        mustChangePassword = u.mustChangePassword;
      } else if (role === "CUSTOMER") {
        const c = await prisma.customer.findUnique({ where: { id: token.id as string }, select: { active: true, unitId: true } });
        if (!c || !c.active) return dead;
        unitId = c.unitId;
      }

      if (session.user) {
        session.user.id = token.id as string;
        session.user.unitId = unitId;
        (session.user as { role?: string }).role = userRole;
        if (mustChangePassword) session.user.mustChangePassword = true;
        if (token.phone) {
          (session.user as { phone?: string }).phone = token.phone as string;
        }
      }
      return session;
    },
  },
  secret: process.env.NEXTAUTH_SECRET,
};
