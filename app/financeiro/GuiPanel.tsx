"use client";

import { useCallback, useEffect, useState } from "react";

type Item = {
  id: number;
  data: string | null;
  tipo: string;
  categoria: string | null;
  descricao: string | null;
  fornecedor: string | null;
  valorTotal: number;
  valorGui: number;
  motivo: string | null;
  destino: string;
};

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function mesAtual() {
  const d = new Date(Date.now() - 3 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 7);
}

function deslocaMes(mes: string, delta: number) {
  const [a, m] = mes.split("-").map(Number);
  const d = new Date(Date.UTC(a, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

export default function GuiPanel() {
  const [aberto, setAberto] = useState(false);
  const [mes, setMes] = useState<string>(mesAtual());
  const [todos, setTodos] = useState(false);
  const [itens, setItens] = useState<Item[]>([]);
  const [total, setTotal] = useState(0);
  const [carregando, setCarregando] = useState(false);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const res = await fetch("/api/financeiro/gui" + (todos ? "" : `?mes=${mes}`));
      const j = await res.json();
      setItens(j.itens ?? []);
      setTotal(j.total ?? 0);
    } finally {
      setCarregando(false);
    }
  }, [mes, todos]);

  useEffect(() => {
    if (aberto) carregar();
  }, [aberto, carregar]);

  return (
    <>
      <button
        type="button"
        onClick={() => setAberto(true)}
        title="Gastos destinados ao Gui"
        aria-label="Gastos destinados ao Gui"
        className="fixed right-4 top-20 z-40 flex h-10 w-10 items-center justify-center rounded-full border border-yellow-400/60 bg-purple-700 text-lg font-bold text-yellow-300 shadow-lg hover:bg-purple-600"
      >
        G
      </button>

      {aberto && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 p-4 pt-20"
          onClick={() => setAberto(false)}
        >
          <div
            className="max-h-[80vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-purple-500/40 bg-[#14121c] p-5 text-gray-100 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-semibold">
                <span className="mr-2 inline-flex h-7 w-7 items-center justify-center rounded-full bg-purple-700 text-yellow-300">
                  G
                </span>
                Destinado ao Gui
              </h2>
              <button
                type="button"
                onClick={() => setAberto(false)}
                className="rounded px-2 py-1 text-sm text-gray-400 hover:text-white"
              >
                Fechar
              </button>
            </div>

            <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
              <button
                type="button"
                disabled={todos}
                onClick={() => setMes(deslocaMes(mes, -1))}
                className="rounded border border-gray-600 px-2 py-1 disabled:opacity-40"
              >
                ◀
              </button>
              <span className="min-w-[80px] text-center">{todos ? "Todos os meses" : mes}</span>
              <button
                type="button"
                disabled={todos}
                onClick={() => setMes(deslocaMes(mes, 1))}
                className="rounded border border-gray-600 px-2 py-1 disabled:opacity-40"
              >
                ▶
              </button>
              <label className="ml-2 flex items-center gap-1 text-gray-300">
                <input type="checkbox" checked={todos} onChange={(e) => setTodos(e.target.checked)} />
                Ver tudo
              </label>
            </div>

            <div className="mb-4 rounded-lg border border-yellow-400/30 bg-black/30 px-4 py-3">
              <div className="text-xs text-gray-400">Total do Gui {todos ? "(todos os meses)" : `em ${mes}`}</div>
              <div className="text-2xl font-bold text-yellow-300">{brl(total)}</div>
            </div>

            {carregando ? (
              <p className="text-sm text-gray-400">Carregando...</p>
            ) : itens.length === 0 ? (
              <p className="text-sm text-gray-400">
                Nenhum lançamento do Gui {todos ? "ainda" : "nesse mês"}. Mande o comprovante no Telegram com a legenda
                terminando em "- Gui" (ex: "Bar - Gui").
              </p>
            ) : (
              <ul className="divide-y divide-gray-700">
                {itens.map((i) => (
                  <li key={i.id} className="flex items-start justify-between gap-3 py-2 text-sm">
                    <div className="min-w-0">
                      <div className="font-medium text-gray-100">{i.motivo || i.descricao || i.categoria}</div>
                      <div className="text-xs text-gray-400">
                        {i.data} · #{i.id}
                        {i.fornecedor ? ` · ${i.fornecedor}` : ""}
                        {i.destino === "dividido" ? ` · parte do Gui (total ${brl(i.valorTotal)})` : ""}
                      </div>
                    </div>
                    <div className="whitespace-nowrap font-semibold text-yellow-300">{brl(i.valorGui)}</div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </>
  );
}
