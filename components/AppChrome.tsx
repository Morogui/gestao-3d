"use client";

import { usePathname } from "next/navigation";
import TabsNav from "@/components/TabsNav";
import MorolarLogoutButton from "@/components/MorolarLogoutButton";
import MensagensPopup from "@/components/MensagensPopup";
import UpsellerAlerta from "@/components/UpsellerAlerta";
import AgenteAlerta from "@/components/AgenteAlerta";

// A "/painel" é a landing page pública do Escala 7x7 Ecommerce (marca de
// serviço do Guilherme) e "/login" é a tela de acesso — nenhuma das duas
// deve mostrar o cabeçalho/menu do sistema interno de gestão da MOROLAR.
// Esse componente decide, com base na rota atual, se mostra o "chrome" do
// sistema interno ou renderiza a página sozinha.
const PUBLIC_LAYOUT_PATHS = ["/", "/painel", "/login", "/mercadolivrecalculadora", "/shopeecalculadora"];

function isPublicLayoutPath(pathname: string): boolean {
  return PUBLIC_LAYOUT_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"));
}
// Cada cliente (ex: Plez Store) tem sua propria area em "/[slug]/login|vendas|full",
// isolada do sistema interno da Morolar e com seu proprio chrome (ver app/[cliente]/layout.tsx).
// Precisa espelhar a mesma lista de segmentos reservados do middleware.ts (RESERVED_TOP_SEGMENTS).
const RESERVED_TOP_SEGMENTS = new Set([
  "api", "login", "painel", "vendas", "full", "produtos", "producao", "custo",
  "estoque", "financeiro", "relatorios", "analise", "precificacao",
  "mercadolivrecalculadora", "shopeecalculadora",
]);
const CLIENTE_SUBPATHS = ["login", "vendas", "full", "produtos", "precificacao"];

function isClienteAreaPath(pathname: string): boolean {
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length < 2) return false;
  const [slug, sub] = parts;
  if (RESERVED_TOP_SEGMENTS.has(slug)) return false;
  return CLIENTE_SUBPATHS.includes(sub);
}
export default function AppChrome({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "/";

  if (isPublicLayoutPath(pathname) || isClienteAreaPath(pathname)) {
    return <>{children}</>;
  }

  // Tema escuro (preto, roxo e amarelo) -- pedido do Guilherme em 2026-12-04.
  // Estilos em app/globals.css (escopo .app-theme).
  return (
    <div className="app-theme">
      <div className="sticky top-0 z-40 border-b border-[#241F36] bg-[#0A0910]/80 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <div className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.svg" alt="Morolar" className="h-8 w-auto" />
          </div>
          <div className="min-w-0 flex-1">
            <TabsNav />
          </div>
          <MorolarLogoutButton />
        </div>
      </div>
      <UpsellerAlerta />
      <AgenteAlerta />
      <main className="mx-auto max-w-[1400px] px-4 py-6">{children}</main>
      {/* 2026-10-15 -- pop-up global de mensagens/perguntas ML + Shopee */}
      <MensagensPopup />
    </div>
  );
}
