"use client";

import { useState } from "react";

type Item = {
  titulo: string;
  sku: string | null;
  itemId: string;
  quantidade: number;
  vinculo: string;
  placas: { nome: string; pecas: number }[];
};
type Pedido = {
  plataforma: string;
  pedidoId: string;
  data: string;
  status: string;
  envio: string;
  total: number;
  itens: Item[];
  baixasRegistradas: { placa: string; pecas: number }[];
};

export default function BuscarVenda() {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<Pedido[] | null>(null);
  const [carregando, setCarregando] = useState(false);

  async function buscar(e?: React.FormEvent) {
    e?.preventDefault();
    if (q.trim().length < 6) return;
    setCarregando(true);
    try {
      const r = await fetch("/api/vendas/buscar?q=" + encodeURIComponent(q.trim()), { cache: "no-store" });
      const j = await r.json();
      setRes(j.pedidos ?? []);
    } catch {
      setRes([]);
    } finally {
      setCarregando(false);
    }
  }

  return (
    <div className="mb-4 rounded-lg border border-gray-300 p-3">
      <form onSubmit={buscar} className="flex gap-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Buscar venda pelo nº do pedido (ML ou Shopee)"
          className="flex-1 rounded-md border border-gray-300 bg-transparent px-3 py-1.5 text-sm"
        />
        <button
          type="submit"
          disabled={carregando || q.trim().length < 6}
          className="rounded-md border border-gray-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50"
        >
          {carregando ? "Buscando…" : "Buscar"}
        </button>
        {res && (
          <button
            type="button"
            onClick={() => {
              setRes(null);
              setQ("");
            }}
            className="rounded-md border border-gray-300 px-3 py-1.5 text-sm"
          >
            Limpar
          </button>
        )}
      </form>

      {res && res.length === 0 && (
        <p className="mt-3 text-sm text-gray-500">Nenhum pedido encontrado (a busca cobre os pedidos já sincronizados no sistema).</p>
      )}

      {res?.map((p) => (
        <div key={p.plataforma + p.pedidoId} className="mt-3 rounded-md border border-gray-200 p-3 text-sm">
          <div className="flex flex-wrap gap-x-4 gap-y-1 font-medium">
            <span>{p.plataforma === "ml" ? "Mercado Livre" : "Shopee"} · {p.pedidoId}</span>
            <span className="font-normal text-gray-500">
              {new Date(p.data).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })} · {p.status} · {p.envio}
            </span>
          </div>
          {p.itens.map((it, i) => (
            <div key={i} className="mt-2 border-t border-gray-100 pt-2">
              <div>{it.quantidade}x {it.titulo}</div>
              <div className="text-gray-500">
                SKU: {it.sku ?? "— (anúncio sem SKU)"} · Anúncio: {it.itemId}
              </div>
              <div>
                Vinculado a:{" "}
                {it.placas.length === 0 ? (
                  <span className="font-medium text-red-600">nenhuma placa (não identificado)</span>
                ) : (
                  it.placas.map((pl) => `${pl.nome} (${pl.pecas} pç)`).join(" + ")
                )}{" "}
                <span className="text-gray-500">· via {it.vinculo}</span>
              </div>
            </div>
          ))}
          <div className="mt-2 border-t border-gray-100 pt-2">
            Baixa de estoque registrada:{" "}
            {p.baixasRegistradas.length === 0
              ? "nenhuma"
              : p.baixasRegistradas.map((b) => `${b.placa} (−${b.pecas})`).join(", ")}
          </div>
        </div>
      ))}
    </div>
  );
}
