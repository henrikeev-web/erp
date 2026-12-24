"use client";

import { useEffect, useState } from "react";
import { useCart } from "@/store/cart";

// Pop-up "De onde você está pedindo?" e a faixa "Comprando em X · Trocar" do cardápio.
// Só existe com 2+ unidades visíveis (matriz + franquias com "Aparece no site"): com uma só, nada muda.
// A escolha fica no localStorage do DOMÍNIO PRINCIPAL (cardapio.*), que é sempre onde se escolhe:
// lá, quem já escolheu uma franquia é levado direto a ela; o "Trocar" de uma franquia volta ao principal.

interface PublicUnit { slug: string; city: string; state: string | null; url: string }
interface UnitsResponse { current: string; units: PublicUnit[]; chooserUrl: string | null }

const KEY = "bgl_unidade";
const HQ = "matriz";
const font = "'Poppins',sans-serif";
const display = "'Baloo 2',sans-serif";

function readSaved(): string | null {
  try { return window.localStorage.getItem(KEY); } catch { return null; }
}
function save(slug: string) {
  try { window.localStorage.setItem(KEY, slug); } catch { /* modo privado: escolhe de novo na próxima visita */ }
}

function PinIcon({ color, size = 20 }: { color: string; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.5" />
    </svg>
  );
}

export default function UnitPicker() {
  const [data, setData] = useState<UnitsResponse | null>(null);
  const [open, setOpen] = useState(false);
  const [canClose, setCanClose] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [confirmSwitch, setConfirmSwitch] = useState(false);
  const cartCount = useCart((s) => s.items.reduce((n, i) => n + i.quantity, 0));
  const clearCart = useCart((s) => s.clear);

  useEffect(() => {
    let alive = true;
    fetch("/api/unidades", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: UnitsResponse | null) => {
        if (!alive || !j || !Array.isArray(j.units) || j.units.length < 2) return;
        setData(j);
        if (j.current !== HQ) return; // franquia: aberta pelo link próprio, nada de pop-up nem redirecionamento
        const url = new URL(window.location.href);
        if (url.searchParams.get("trocar") === "1") {
          url.searchParams.delete("trocar");
          window.history.replaceState(null, "", url.pathname + url.search + url.hash);
          setPicked(null); setCanClose(true); setOpen(true);
          return;
        }
        const saved = j.units.find((u) => u.slug === readSaved());
        if (!saved) { setOpen(true); return; } // primeira visita (ou a unidade salva saiu do site)
        if (saved.slug !== HQ) window.location.replace(saved.url);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  // Fecha com Esc só quando fechar é permitido (troca); na primeira visita a escolha é obrigatória
  useEffect(() => {
    if (!open || !canClose) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, canClose]);

  if (!data) return null;
  const current = data.units.find((u) => u.slug === data.current);
  const chosen = data.units.find((u) => u.slug === picked);

  function startSwitch() {
    if (cartCount > 0) { setConfirmSwitch(true); return; }
    goToChooser();
  }
  function goToChooser() {
    setConfirmSwitch(false);
    if (data!.current === HQ) { setPicked(null); setCanClose(true); setOpen(true); }
    else if (data!.chooserUrl) window.location.assign(data!.chooserUrl);
  }
  function confirmChoice() {
    if (!chosen) return;
    save(chosen.slug);
    if (chosen.slug === data!.current) { setOpen(false); return; }
    window.location.assign(chosen.url);
  }

  return (
    <>
      {current && (
        <div style={{ background: "#FFF4EC", borderBottom: "1px solid #EBDDC8" }}>
          <button type="button" onClick={startSwitch} style={{ width: "100%", minHeight: 40, border: 0, background: "transparent", display: "flex", alignItems: "center", justifyContent: "center", gap: 8, padding: "6px 12px", fontFamily: font, fontSize: 13, color: "#4A3526", cursor: "pointer", flexWrap: "wrap" }}>
            <PinIcon color="#C9530C" size={16} />
            <span>Comprando em <strong>{current.city}</strong></span>
            <span style={{ color: "#9E3F07", fontWeight: 600, textDecoration: "underline" }}>Trocar</span>
          </button>
        </div>
      )}

      {confirmSwitch && current && (
        <div style={{ position: "fixed", inset: 0, zIndex: 120, background: "rgba(35,26,20,.62)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
          <div role="alertdialog" aria-modal="true" aria-labelledby="bgl-troca-titulo" style={{ width: "100%", maxWidth: 420, background: "#fff", borderRadius: 24, padding: "26px 22px 22px", display: "flex", flexDirection: "column", gap: 14, fontFamily: font }}>
            <h2 id="bgl-troca-titulo" style={{ margin: 0, fontFamily: display, fontWeight: 700, fontSize: 25, lineHeight: 1.15, color: "#4A3526" }}>Trocar de unidade?</h2>
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.55, color: "#6F5F4E" }}>
              Seu carrinho tem {cartCount} {cartCount === 1 ? "item" : "itens"} de {current.city}. Cada unidade tem o próprio cardápio e preços, então o carrinho será esvaziado.
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 6 }}>
              <button type="button" onClick={() => { clearCart(); goToChooser(); }} style={{ height: 50, border: 0, borderRadius: 25, background: "#C9530C", color: "#fff", fontFamily: font, fontSize: 15, fontWeight: 600, cursor: "pointer" }}>Trocar e esvaziar o carrinho</button>
              <button type="button" autoFocus onClick={() => setConfirmSwitch(false)} style={{ height: 50, border: "2px solid #EBDDC8", borderRadius: 25, background: "#fff", color: "#4A3526", fontFamily: font, fontSize: 15, fontWeight: 600, cursor: "pointer" }}>Continuar em {current.city}</button>
            </div>
          </div>
        </div>
      )}

      {open && (
        <div className="bgl-unit-overlay" style={{ position: "fixed", inset: 0, zIndex: 110, background: "rgba(35,26,20,.62)", display: "flex", justifyContent: "center" }}
          onClick={(e) => { if (canClose && e.target === e.currentTarget) setOpen(false); }}>
          <style>{`
            .bgl-unit-overlay{align-items:center;padding:20px}
            .bgl-unit-sheet{border-radius:28px;padding:40px 40px 32px;max-width:560px}
            @media (max-width:640px){.bgl-unit-overlay{align-items:flex-end;padding:0}.bgl-unit-sheet{border-radius:28px 28px 0 0;padding:22px 22px 30px;max-width:none}}
          `}</style>
          <div role="dialog" aria-modal="true" aria-labelledby="bgl-unidade-titulo" className="bgl-unit-sheet"
            style={{ width: "100%", boxSizing: "border-box", background: "#fff", display: "flex", flexDirection: "column", gap: 20, fontFamily: font, maxHeight: "100dvh", overflowY: "auto", position: "relative" }}>
            {canClose && (
              <button type="button" aria-label="Fechar" onClick={() => setOpen(false)} style={{ position: "absolute", top: 12, right: 12, width: 44, height: 44, border: 0, borderRadius: 22, background: "transparent", cursor: "pointer", color: "#6F5F4E", fontSize: 26, lineHeight: 1 }}>×</button>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <h2 id="bgl-unidade-titulo" style={{ margin: 0, fontFamily: display, fontWeight: 700, fontSize: 32, lineHeight: 1.1, color: "#4A3526", paddingRight: canClose ? 40 : 0 }}>De onde você está pedindo?</h2>
              <p style={{ margin: 0, fontSize: 15, lineHeight: 1.5, color: "#6F5F4E" }}>Escolha a sua unidade Banguelas. Cada uma tem o próprio cardápio, preços e área de entrega.</p>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {data.units.map((u) => {
                const on = picked === u.slug;
                return (
                  <button key={u.slug} type="button" aria-pressed={on} onClick={() => setPicked(u.slug)}
                    style={{ display: "flex", alignItems: "center", gap: 16, width: "100%", minHeight: 66, boxSizing: "border-box", padding: "10px 18px", borderRadius: 18, border: `2px solid ${on ? "#C9530C" : "#EBDDC8"}`, background: on ? "#FFF4EC" : "#fff", cursor: "pointer", textAlign: "left", fontFamily: font }}>
                    <span style={{ width: 40, height: 40, borderRadius: 20, background: on ? "#C9530C" : "#F7EEDF", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                      <PinIcon color={on ? "#fff" : "#C9530C"} />
                    </span>
                    <span style={{ display: "flex", flexDirection: "column", gap: 2, flexGrow: 1 }}>
                      <span style={{ fontSize: 17, fontWeight: 600, color: "#4A3526" }}>{u.city}</span>
                      {u.state && <span style={{ fontSize: 13, color: "#6F5F4E" }}>{u.state}</span>}
                    </span>
                    {on && (
                      <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#C9530C" /><path d="M7 12.5l3.2 3.2L17 9" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
                    )}
                  </button>
                );
              })}
            </div>
            <button type="button" disabled={!chosen} onClick={confirmChoice}
              style={{ height: 54, border: 0, borderRadius: 27, background: chosen ? "#C9530C" : "#EBDDC8", color: chosen ? "#fff" : "#5E4F40", fontFamily: font, fontSize: 16, fontWeight: 600, cursor: chosen ? "pointer" : "default" }}>
              {chosen ? `Ver cardápio de ${chosen.city}` : "Escolha uma unidade"}
            </button>
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: "#6F5F4E", textAlign: "center" }}>Sua escolha fica salva neste aparelho. Para trocar depois, toque em “Comprando em” no topo do site.</p>
          </div>
        </div>
      )}
    </>
  );
}
