"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

interface ItemPromo {
  item_id: string | null;
  sku: string | null;
  titulo: string | null;
  variacao: string | null;
  promocao_id: string | null;
  promocao_nome: string | null;
  promocao_tipo: string | null;
  status: string | null;
  preco_cheio: string | number | null;
  preco_promo: string | number | null;
  margem: string | number | null;
  inicio: string | null;
  fim: string | null;
  origem: string | null;
}

const brl = (v: string | number | null) =>
  v == null ? "-" : Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const pct = (v: string | number | null) => (v == null ? "-" : `${Number(v).toFixed(1).replace(".", ",")}%`);
const quando = (s: string | null) =>
  s ? new Date(s).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "nunca";
const dia = (v: string | null): string => {
  if (!v) return "";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
};
const periodo = (i: ItemPromo): string => {
  const a = dia(i.inicio);
  const b = dia(i.fim);
  if (a && b) return `${a} a ${b}`;
  return a || (b ? `até ${b}` : "—");
};

// Todas as promoções ATIVAS no Mercado Livre, devolvidas pelo agente 12 ao fim de cada "Rodar agora".
export default function PromocoesAtivas() {
  const [dados, setDados] = useState<{ atualizadoEm: string | null; total: number; itens: ItemPromo[] } | null>(null);
  const [agenteStatus, setAgenteStatus] = useState<string | null>(null);
  const [aberto, setAberto] = useState(false);
  const [busca, setBusca] = useState("");
  const [promoSel, setPromoSel] = useState<string>("todas");

  const carregar = useCallback(async () => {
    try {
      const r = await fetch("/api/robos/promocoes-ativas", { cache: "no-store" });
      if (r.ok) setDados(await r.json());
      const ra = await fetch("/api/robos/agente-12", { cache: "no-store" });
      if (ra.ok) {
        const j = await ra.json();
        setAgenteStatus(j.aberto?.status ?? null);
      }
    } catch {
      /* painel informativo */
    }
  }, []);

  // atualiza ao abrir e a cada 30 s (o agente 12 devolve o retrato quando termina o "Rodar agora")
  useEffect(() => {
    carregar();
    const t = setInterval(carregar, 30000);
    return () => clearInterval(t);
  }, [carregar]);

  const grupos = useMemo(() => {
    const m = new Map<string, number>();
    (dados?.itens ?? []).forEach((i) => {
      const k = i.promocao_nome || "(sem nome)";
      m.set(k, (m.get(k) ?? 0) + 1);
    });
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
  }, [dados]);

  const lista = useMemo(() => {
    const b = busca.trim().toLowerCase();
    return (dados?.itens ?? []).filter((i) => {
      if (promoSel !== "todas" && (i.promocao_nome || "(sem nome)") !== promoSel) return false;
      if (!b) return true;
      return `${i.sku ?? ""} ${i.titulo ?? ""} ${i.item_id ?? ""} ${i.promocao_nome ?? ""}`.toLowerCase().includes(b);
    });
  }, [dados, busca, promoSel]);

  const total = dados?.total ?? 0;
  const aguardando = agenteStatus === "em_andamento" || agenteStatus === "pendente";

  return (
    <section>
      <button
        type="button"
        onClick={() => setAberto((v) => !v)}
        className="mb-2 flex w-full items-center justify-between rounded-lg border border-gray-200 bg-white px-3 py-2 text-left text-sm font-semibold text-gray-900"
      >
        <span>
          {aberto ? "▾" : "▸"} Promoções que entrou{" "}
          <span className="font-normal text-gray-500">
            · {total} anúncios ativos em {grupos.length} promoções · atualizado {quando(dados?.atualizadoEm ?? null)}
            {aguardando ? " · agente atualizando…" : ""}
          </span>
        </span>
        <span className="text-xs font-normal text-gray-500">{aberto ? "minimizar" : "mostrar"}</span>
      </button>
      {aberto &&
        (total === 0 ? (
          <p className="text-xs text-gray-500">
            Ainda não há retrato das promoções ativas. Ele aparece aqui quando o agente 12 termina o pedido de “Rodar agora”.
          </p>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() => setPromoSel("todas")}
                className={`rounded-md border px-2 py-1 ${promoSel === "todas" ? "border-blue-600 text-blue-600" : "border-gray-200 text-gray-700"}`}
              >
                Todas ({total})
              </button>
              {grupos.map(([nome, n]) => (
                <button
                  key={nome}
                  type="button"
                  onClick={() => setPromoSel(nome)}
                  className={`rounded-md border px-2 py-1 ${promoSel === nome ? "border-blue-600 text-blue-600" : "border-gray-200 text-gray-700"}`}
                >
                  {nome} ({n})
                </button>
              ))}
              <input
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder="Buscar SKU, anúncio ou promoção"
                className="ml-auto rounded-md border border-gray-200 bg-white px-2 py-1 text-xs text-gray-900"
              />
            </div>
            <div className="max-h-[480px] overflow-auto rounded-lg border border-gray-200 bg-white">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-white text-gray-500">
                  <tr>
                    <th className="px-3 py-2">Anúncio / SKU</th>
                    <th className="px-3 py-2">Promoção</th>
                    <th className="px-3 py-2">Data da promoção</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2 text-right">Cheio</th>
                    <th className="px-3 py-2 text-right">Preço na promoção</th>
                    <th className="px-3 py-2 text-right">Margem</th>
                  </tr>
                </thead>
                <tbody>
                  {lista.map((i, idx) => (
                    <tr key={`${i.item_id}-${i.sku}-${i.promocao_id}-${idx}`} className="border-t border-gray-200 align-top">
                      <td className="px-3 py-1.5">
                        <div className="text-gray-900">{i.titulo}</div>
                        <div className="text-gray-500">
                          {i.item_id}
                          {i.sku ? ` · ${i.sku}` : ""}
                          {i.variacao ? ` · ${i.variacao}` : ""}
                        </div>
                      </td>
                      <td className="px-3 py-1.5 text-gray-700">
                        {i.promocao_nome}
                        <div className="text-gray-500">{i.promocao_tipo}</div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-gray-700">{periodo(i)}</td>
                      <td className="px-3 py-1.5 text-gray-700">{i.status ?? "—"}</td>
                      <td className="valor-sensivel px-3 py-1.5 text-right text-gray-700">{brl(i.preco_cheio)}</td>
                      <td className="valor-sensivel px-3 py-1.5 text-right font-medium text-gray-900">{brl(i.preco_promo)}</td>
                      <td className="valor-sensivel px-3 py-1.5 text-right text-gray-700">{pct(i.margem)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-gray-500">
              {lista.length} de {total} anúncios. Lista devolvida pelo agente 12 a cada “Rodar agora” (retrato completo das
              promoções ativas no Mercado Livre).
            </p>
          </div>
        ))}
    </section>
  );
}
