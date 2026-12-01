"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";

// Carregar uma placa PARCIAL (nem todas as peças da placa) — pedido do
// Guilherme em 2026-12-01: quando tem pedido mas a placa cheia demora
// demais, manda imprimir só algumas peças. Tempo e filamento são
// estimados proporcionalmente às peças e podem ser ajustados antes de
// iniciar; ao concluir a produção, só essas peças entram no estoque e só
// esse filamento é descontado.

interface Placa {
  id: number;
  nome: string;
  pecasPorPlaca: number;
  tempoPlacaHoras: number;
  pesoPlacaGramas: number | null;
  descontinuada?: boolean;
}
interface Maquina {
  id: number;
  nome: string;
  ativa: boolean;
  em_manutencao: boolean;
}
interface Producao {
  id: number;
  machine_id: number;
  status: string;
}

function norm(s: string) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

export default function CargaParcialPage() {
  const [placas, setPlacas] = useState<Placa[]>([]);
  const [maquinas, setMaquinas] = useState<Maquina[]>([]);
  const [producoes, setProducoes] = useState<Producao[]>([]);
  const [busca, setBusca] = useState("");
  const [placaId, setPlacaId] = useState<number | null>(null);
  const [maquinaId, setMaquinaId] = useState<number | null>(null);
  const [pecas, setPecas] = useState("");
  const [qtdPlacas, setQtdPlacas] = useState("1");
  const [horas, setHoras] = useState("");
  const [minutos, setMinutos] = useState("");
  const [gramas, setGramas] = useState("");
  const [editouTempo, setEditouTempo] = useState(false);
  const [editouGramas, setEditouGramas] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  async function carregar() {
    const [p, m, pr] = await Promise.all([
      fetch("/api/placas").then((r) => r.json()),
      fetch("/api/machines").then((r) => r.json()),
      fetch("/api/producoes").then((r) => r.json()),
    ]);
    setPlacas(p);
    setMaquinas(m);
    setProducoes(pr);
  }
  useEffect(() => {
    carregar();
  }, []);

  const placa = useMemo(() => placas.find((p) => p.id === placaId) ?? null, [placas, placaId]);
  const ocupadas = useMemo(
    () => new Set(producoes.filter((p) => p.status === "em_andamento").map((p) => p.machine_id)),
    [producoes]
  );

  const sugestoes = useMemo(() => {
    const q = norm(busca.trim());
    if (!q) return [];
    return placas
      .filter((p) => !p.descontinuada && norm(p.nome).includes(q))
      .slice(0, 8);
  }, [busca, placas]);

  // Estimativa proporcional às peças (tempo e gramas) — editável.
  useEffect(() => {
    if (!placa) return;
    const n = Number(pecas.replace(",", "."));
    if (!Number.isFinite(n) || n <= 0 || !placa.pecasPorPlaca) return;
    const fracao = n / placa.pecasPorPlaca;
    if (!editouTempo) {
      const totalMin = Math.round(placa.tempoPlacaHoras * fracao * 60);
      setHoras(String(Math.floor(totalMin / 60)));
      setMinutos(String(totalMin % 60));
    }
    if (!editouGramas && placa.pesoPlacaGramas) {
      setGramas(String(Math.round(placa.pesoPlacaGramas * fracao)));
    }
  }, [pecas, placa, editouTempo, editouGramas]);

  function escolherPlaca(p: Placa) {
    setPlacaId(p.id);
    setBusca(p.nome);
    setPecas("");
    setEditouTempo(false);
    setEditouGramas(false);
    setHoras("");
    setMinutos("");
    setGramas("");
    setErro(null);
    setOk(null);
  }

  async function iniciar() {
    setErro(null);
    setOk(null);
    if (!placa) return setErro("Escolha a placa.");
    if (!maquinaId) return setErro("Escolha a máquina.");
    const n = Number(pecas.replace(",", "."));
    if (!Number.isFinite(n) || n <= 0) return setErro("Informe quantas peças vão nesta carga.");
    if (n > placa.pecasPorPlaca)
      return setErro(`A placa cheia tem ${placa.pecasPorPlaca} peças; informe um valor até isso.`);
    const q = Number(qtdPlacas.replace(",", "."));
    if (!Number.isFinite(q) || q < 1) return setErro("Quantidade de placas inválida.");
    const horasTotal = (Number(horas.replace(",", ".")) || 0) + (Number(minutos.replace(",", ".")) || 0) / 60;
    const g = Number(gramas.replace(",", "."));
    if (!(horasTotal > 0)) return setErro("Informe o tempo estimado.");
    if (!Number.isFinite(g) || g <= 0) return setErro("Informe o filamento estimado em gramas.");

    setSalvando(true);
    try {
      const res = await fetch("/api/producoes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          machineId: maquinaId,
          placaId: placa.id,
          quantidadePlacas: q,
          material: "PETG",
          pecasPorPlacaUsada: n,
          gramasPorPlacaUsada: g,
          tempoPorPlacaUsadaHoras: horasTotal,
        }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok) {
        setErro((d && d.error) || "Não foi possível iniciar a produção.");
        return;
      }
      setOk(`Produção iniciada: ${n} peça(s) de ${placa.nome}. Ao concluir, só essas peças entram no estoque.`);
      setPecas("");
      await carregar();
    } finally {
      setSalvando(false);
    }
  }

  const campo = "w-full rounded-md border border-gray-300 px-3 py-2 text-sm";

  return (
    <main className="mx-auto max-w-xl space-y-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold text-gray-900">Carregar placa parcial</h1>
        <Link href="/producao" className="text-sm text-blue-600 hover:underline">
          Voltar para Produção
        </Link>
      </div>
      <p className="text-sm text-gray-500">
        Use quando não for imprimir a placa cheia. Tempo e filamento são estimados pelas peças e você pode
        ajustar. Ao concluir a produção, só as peças informadas entram no estoque e só esse filamento é
        descontado.
      </p>

      <div className="space-y-3 rounded-lg border border-gray-200 bg-white p-4">
        <div>
          <label className="mb-1 block text-xs font-medium text-gray-600">Placa</label>
          <input
            className={campo}
            value={busca}
            onChange={(e) => {
              setBusca(e.target.value);
              setPlacaId(null);
            }}
            placeholder="Buscar placa (ex: controle tv preto)"
          />
          {!placa && sugestoes.length > 0 && (
            <ul className="mt-1 rounded-md border border-gray-200 bg-white text-sm shadow-sm">
              {sugestoes.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className="block w-full px-3 py-2 text-left hover:bg-gray-50"
                    onClick={() => escolherPlaca(p)}
                  >
                    {p.nome} <span className="text-gray-400">· {p.pecasPorPlaca} pç/placa</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-gray-600">Máquina</label>
          <select
            className={campo}
            value={maquinaId ?? ""}
            onChange={(e) => setMaquinaId(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">Escolha…</option>
            {maquinas
              .filter((m) => m.ativa)
              .map((m) => (
                <option key={m.id} value={m.id} disabled={ocupadas.has(m.id) || m.em_manutencao}>
                  {m.nome}
                  {ocupadas.has(m.id) ? " (rodando)" : m.em_manutencao ? " (manutenção)" : ""}
                </option>
              ))}
          </select>
        </div>

        {placa && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-gray-600">
                  Peças nesta carga (de {placa.pecasPorPlaca})
                </label>
                <input
                  className={campo}
                  inputMode="numeric"
                  value={pecas}
                  onChange={(e) => setPecas(e.target.value)}
                  placeholder="ex: 4"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-gray-600">Placas</label>
                <input
                  className={campo}
                  inputMode="numeric"
                  value={qtdPlacas}
                  onChange={(e) => setQtdPlacas(e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-gray-600">Tempo (h)</label>
                <input
                  className={campo}
                  inputMode="numeric"
                  value={horas}
                  onChange={(e) => {
                    setEditouTempo(true);
                    setHoras(e.target.value);
                  }}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-gray-600">Tempo (min)</label>
                <input
                  className={campo}
                  inputMode="numeric"
                  value={minutos}
                  onChange={(e) => {
                    setEditouTempo(true);
                    setMinutos(e.target.value);
                  }}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-gray-600">Filamento (g)</label>
                <input
                  className={campo}
                  inputMode="numeric"
                  value={gramas}
                  onChange={(e) => {
                    setEditouGramas(true);
                    setGramas(e.target.value);
                  }}
                />
              </div>
            </div>
            <p className="text-xs text-gray-400">
              Placa cheia: {placa.pecasPorPlaca} pç · {placa.tempoPlacaHoras.toFixed(1)} h ·{" "}
              {placa.pesoPlacaGramas ? Math.round(placa.pesoPlacaGramas) + " g" : "peso não cadastrado"}. Os
              valores acima são por placa e vêm proporcionais às peças; se o fatiador mostrar outro número,
              digite o dele.
            </p>
          </>
        )}

        {erro && <p className="text-sm text-red-600">{erro}</p>}
        {ok && <p className="text-sm text-green-700">{ok}</p>}

        <button
          type="button"
          onClick={iniciar}
          disabled={salvando}
          className="w-full rounded-md bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
        >
          {salvando ? "Iniciando…" : "Iniciar produção parcial"}
        </button>
      </div>
    </main>
  );
}
