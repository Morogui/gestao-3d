"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

// Menu agrupado e moderno (pedido do Guilherme em 2026-12-04). Itens soltos
// sao links diretos; grupos com mais de uma aba abrem um submenu. O painel
// master de clientes (/admin/clientes) so aparece na Morolar (middleware.ts
// exige g3d_session); ClienteChrome.tsx e um componente separado.
// Estilos: classes .nav-pill / .nav-menu em app/globals.css.
type Item = { href: string; label: string };
type Entrada = Item | { label: string; itens: Item[] };

const MENU: Entrada[] = [
  { href: "/vendas", label: "Vendas" },
  { href: "/devolucoes", label: "Devoluções" },
  { href: "/produtos", label: "SKUs" },
  {
    label: "Produção",
    itens: [
      { href: "/producao", label: "Produção" },
      { href: "/estoque", label: "Estoque" },
      { href: "/full", label: "Full" },
    ],
  },
  {
    label: "Preços",
    itens: [
      { href: "/precificacao", label: "Precificação" },
      { href: "/custo", label: "Custo" },
    ],
  },
  {
    label: "Financeiro",
    itens: [
      { href: "/financeiro", label: "Financeiro" },
      { href: "/relatorios", label: "Relatórios" },
    ],
  },
  { href: "/analise", label: "Análise" },
  { href: "/robos", label: "Robôs" },
  { href: "/mensagens", label: "Mensagens" },
  { href: "/admin/clientes", label: "Clientes" },
];

export default function TabsNav() {
  const pathname = usePathname() ?? "";
  const [aberto, setAberto] = useState<string | null>(null);
  const raiz = useRef<HTMLElement>(null);

  useEffect(() => {
    setAberto(null);
  }, [pathname]);
  useEffect(() => {
    const fora = (e: MouseEvent) => {
      if (raiz.current && !raiz.current.contains(e.target as Node)) setAberto(null);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setAberto(null);
    document.addEventListener("mousedown", fora);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", fora);
      document.removeEventListener("keydown", esc);
    };
  }, []);

  return (
    <nav ref={raiz} className="flex flex-wrap items-center gap-1">
      {MENU.map((e) => {
        if ("href" in e) {
          const on = pathname.startsWith(e.href);
          return (
            <Link key={e.href} href={e.href} data-active={on} className="nav-pill">
              {e.label}
            </Link>
          );
        }
        const on = e.itens.some((i) => pathname.startsWith(i.href));
        const atual = e.itens.find((i) => pathname.startsWith(i.href));
        const aberta = aberto === e.label;
        return (
          <div key={e.label} className="relative">
            <button
              type="button"
              onClick={() => setAberto(aberta ? null : e.label)}
              data-active={on}
              aria-expanded={aberta}
              className="nav-pill"
            >
              {on && atual && atual.label !== e.label ? `${e.label} · ${atual.label}` : e.label}
              <svg
                width="10"
                height="10"
                viewBox="0 0 10 10"
                className={`opacity-60 transition-transform ${aberta ? "rotate-180" : ""}`}
                aria-hidden="true"
              >
                <path d="M1 3l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
            {aberta && (
              <div className="nav-menu">
                {e.itens.map((i) => (
                  <Link key={i.href} href={i.href} data-active={pathname.startsWith(i.href)}>
                    {i.label}
                  </Link>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}
