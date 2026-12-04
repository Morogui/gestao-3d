"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";

interface Linha {
  sku: string;
  titulo: string;
  ml: { periodo: number; semana: number; mes: number };
  shopee: { periodo: number; semana: number; mes: number };
  pedidosPeriodo: number;
}

interface Resp {
  de: string;
  ate: string;
  semanaIni: string;
  mesIni: string;
  resultado: Linha[];
  error?: string;
}

function br(d: string): string {
  const [a, m, dia] = d.split("-");
  return `${dia}/${m}/${a}`;
}

// Busca de SKU na aba Vendas — pedido do Guilherme em 2026-12-04.
// Usa o período e a plataforma que já estão selecionados na tela (lê da URL).
export default function SkuBusca() {
  const params = useSearchParams();
  const [sku, setSku] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [resp, setResp] = useState<Resp | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  async function buscar(e: React.FormEvent) {
    e.preventDefault();
    const termo = sku.trim();
    if (!termo) return;
    setCarregando(true);
    setErro(null);
    try {
      const q = new URLSearchParams();
      q.set("sku", termo);
      const de = params.get("de");
      const ate = params.get("ate");
      const plataforma = params.get("plataforma");
      if (de) q.set("de", de);
      if (ate) q.set("ate", ate);
      if (plataforma) q.set("plataforma", plataforma);
      const r = await fetch("/api/vendas/sku?" + q.toString(), { cache: "no-store" });
      const j = (await r.json()) as Resp;
      if (!r.ok) throw new Error(j.error || "Erro ao buscar");
      setResp(j);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao buscar");
      setResp(null);
    } finally {
      setCarregando(false);
    }
  }

  const tot = (l: Linha, k: "periodo" | "semana" | "mes") => l.ml[k] + l.shopee[k];
  const somaTotal = (k: "periodo" | "semana" | "mes") =>
    resp ? resp.resultado.reduce((s, l) => s + tot(l, k), 0) : 0;

  return (
    <div className="mb-4 rounded-lg border border-gray-200 bg-white p-4">
      <form onSubmit={buscar} className="flex flex-wrap items-center gap-2">
        <label htmlFor="sku-busca" className="text-sm font-semibold text-gray-900">
          Buscar SKU
        </label>
        <input
          id="sku-busca"
          value={sku}
          onChange={(e) => setSku(e.target.value)}
          placeholder="Ex: 6X3 21 FATIAS"
          className="w-64 rounded-md border border-gray-300 px-2 py-1 text-sm"
        />
        <button
          type="submit"
          disabled={carregando}
          className="rounded-md bg-gray-900 px-3 py-1 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-50"
        >
          {carregando ? "Buscando..." : "Buscar"}
        </button>
        <span className="text-xs text-gray-400">
          Usa o período e a plataforma selecionados na tela (quantidade vendida).
        </span>
      </form>
      {erro && <p className="mt-2 text-sm text-red-600">{erro}</p>}
      {resp && (
        <div className="mt-3 overflow-x-auto">
          {resp.resultado.length === 0 ? (
            <p className="text-sm text-gray-500">Nenhuma venda encontrada para esse SKU.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-xs font-semibold uppercase text-gray-500">
                <tr>
                  <th className="px-3 py-2">SKU</th>
                  <th className="px-3 py-2 text-right">
                    Período ({br(resp.de)}
                    {resp.de !== resp.ate ? ` a ${br(resp.ate)}` : ""})
                  </th>
                  <th className="px-3 py-2 text-right">Pedidos</th>
                  <th className="px-3 py-2 text-right">Últimos 7 dias</th>
                  <th className="px-3 py-2 text-right">Mês</th>
                  <th className="px-3 py-2 text-right">ML / Shopee (período)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {resp.resultado.map((l) => (
                  <tr key={l.sku}>
                    <td className="px-3 py-2">
                      <p className="font-medium text-gray-900">{l.sku}</p>
                      <p className="max-w-xs truncate text-xs text-gray-400">{l.titulo}</p>
                    </td>
                    <td className="px-3 py-2 text-right font-semibold text-gray-900">{tot(l, "periodo")}</td>
                    <td className="px-3 py-2 text-right text-gray-500">{l.pedidosPeriodo}</td>
                    <td className="px-3 py-2 text-right text-gray-700">{tot(l, "semana")}</td>
                    <td className="px-3 py-2 text-right text-gray-700">{tot(l, "mes")}</td>
                    <td className="px-3 py-2 text-right text-gray-500">
                      {l.ml.periodo} / {l.shopee.periodo}
                    </td>
                  </tr>
                ))}
                {resp.resultado.length > 1 && (
                  <tr className="bg-gray-50 font-semibold">
                    <td className="px-3 py-2">Total</td>
                    <td className="px-3 py-2 text-right">{somaTotal("periodo")}</td>
                    <td className="px-3 py-2" />
                    <td className="px-3 py-2 text-right">{somaTotal("semana")}</td>
                    <td className="px-3 py-2 text-right">{somaTotal("mes")}</td>
                    <td className="px-3 py-2" />
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
