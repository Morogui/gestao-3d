"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

// Menu agrupado (pedido do Guilherme em 2026-12-04: "interface muito
// poluida"). Itens soltos continuam sendo links diretos; grupos com mais de
// uma aba abrem um submenu. Painel master de clientes (/admin/clientes) so
// aparece aqui na Morolar (middleware.ts exige g3d_session); ClienteChrome.tsx
// e um componente separado e nunca mostra esse link.
type Item = { href: string; label: string };
type Entrada = Item | { label: string; itens: Item[] };

const MENU: Entrada[] = [
  { href: "/vendas", label: "Vendas" },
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
  { href: "/mensagens", label: "Mensagens" },
  { href: "/admin/clientes", label: "Clientes" },
];

const base = "px-3 py-2 text-sm font-medium rounded-t-md border-b-2 transition-colors";
const ativa = "border-orange-500 text-orange-600 bg-white";
const inativa = "border-transparent text-gray-500 hover:text-gray-800";

export default function TabsNav() {
  const pathname = usePathname() ?? "";
  const [aberto, setAberto] = useState<string | null>(null);
  const raiz = useRef<HTMLElement>(null);

  // Fecha o submenu ao trocar de pagina ou clicar fora.
  useEffect(() => {
    setAberto(null);
  }, [pathname]);
  useEffect(() => {
    const fora = (e: MouseEvent) => {
      if (raiz.current && !raiz.current.contains(e.target as Node)) setAberto(null);
    };
    document.addEventListener("mousedown", fora);
    return () => document.removeEventListener("mousedown", fora);
  }, []);

  return (
    <nav ref={raiz} className="flex flex-wrap gap-1 border-b border-gray-200">
      {MENU.map((e) => {
        if ("href" in e) {
          const on = pathname.startsWith(e.href);
          return (
            <Link key={e.href} href={e.href} className={`${base} ${on ? ativa : inativa}`}>
              {e.label}
            </Link>
          );
        }
        const on = e.itens.some((i) => pathname.startsWith(i.href));
        const atual = e.itens.find((i) => pathname.startsWith(i.href));
        return (
          <div key={e.label} className="relative">
            <button
              type="button"
              onClick={() => setAberto(aberto === e.label ? null : e.label)}
              className={`${base} ${on ? ativa : inativa}`}
              aria-expanded={aberto === e.label}
            >
              {on && atual && atual.label !== e.label ? `${e.label} · ${atual.label}` : e.label}
              <span className="ml-1 text-[10px] opacity-60">▾</span>
            </button>
            {aberto === e.label && (
              <div className="absolute left-0 top-full z-20 mt-1 min-w-[160px] rounded-lg border border-gray-200 bg-white py-1 shadow-lg">
                {e.itens.map((i) => (
                  <Link
                    key={i.href}
                    href={i.href}
                    className={`block px-4 py-2 text-sm ${
                      pathname.startsWith(i.href)
                        ? "font-medium text-orange-600"
                        : "text-gray-700 hover:bg-gray-50"
                    }`}
                  >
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
