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

interface NaoEntrou {
  item_id: string | null;
  sku: string | null;
  titulo: string | null;
  promocao_nome: string | null;
  promocao_tipo: string | null;
  motivo: string | null;
  fim: string | null;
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
  const [dados, setDados] = useState<{
    atualizadoEm: string | null;
    total: number;
    itens: ItemPromo[];
    naoEntrou?: NaoEntrou[];
  } | null>(null);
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

  // Retorno do agente 12: promoções/anúncios em que NÃO entrou, agrupados por promoção + motivo.
  const naoEntrou = useMemo(() => {
    const m = new Map<string, { nome: string; tipo: string | null; motivo: string; fim: string | null; itens: NaoEntrou[] }>();
    (dados?.naoEntrou ?? []).forEach((n) => {
      const motivo = n.motivo || "motivo não informado";
      const k = `${n.promocao_nome ?? ""}|${motivo}`;
      const g = m.get(k) ?? { nome: n.promocao_nome || "(sem nome)", tipo: n.promocao_tipo, motivo, fim: n.fim, itens: [] };
      g.itens.push(n);
      m.set(k, g);
    });
    return Array.from(m.values());
  }, [dados]);

  const total = dados?.total ?? 0;
  const aguardando = agenteStatus === "em_andamento" || agenteStatus === "pendente";

  return (
    <section>
      {naoEntrou.length > 0 && (
        <div className="mb-3 rounded-md border border-yellow-500/60 bg-yellow-500/10 p-3 text-xs text-yellow-500">
          <b>
            O agente 12 não entrou em {dados?.naoEntrou?.length} anúncios ({naoEntrou.length}{" "}
            {naoEntrou.length === 1 ? "caso" : "casos"}) · retorno de {quando(dados?.atualizadoEm ?? null)}
          </b>
          <ul className="mt-2 space-y-1.5">
            {naoEntrou.map((g, idx) => (
              <li key={idx}>
                <span className="font-medium">{g.nome}</span>
                {g.tipo ? <span className="opacity-70"> ({g.tipo})</span> : null}
                {g.fim ? <span className="opacity-70"> · até {quando(g.fim)}</span> : null}
                {" — "}
                {g.itens.length} {g.itens.length === 1 ? "anúncio" : "anúncios"}: {g.motivo}
                <div className="opacity-70">
                  {g.itens
                    .slice(0, 8)
                    .map((i) => i.sku || i.item_id || i.titulo)
                    .filter(Boolean)
                    .join(", ")}
                  {g.itens.length > 8 ? ` e mais ${g.itens.length - 8}` : ""}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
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
