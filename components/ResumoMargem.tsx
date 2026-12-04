"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

interface Janela {
  de: string;
  ate: string;
  pedidos: number;
  itens: number;
  faturamento: number;
  ticketMedio: number;
  margemAntesAds: number;
  ads: number;
  adsEstimado: boolean;
  afiliado: number;
  margemLiquida: number;
  margemPct: number;
  faturamentoBruto: number;
  cancelados: number;
  margemPctBruto: number;
  pedidosParciais: number;
}

interface Cenario {
  ritmoDia: number;
  pedidosDia: number;
  faturamento: number;
  pedidos: number;
  margem: number;
}

interface Projecao {
  diasNoMes: number;
  diaAtual: number;
  diasRestantes: number;
  diasFechados: number;
  faturamentoAteAgora: number;
  pedidosAteAgora: number;
  margemPct: number;
  ritmoMes: Cenario;
  ritmo7: Cenario;
}

interface Resp {
  projecao?: Projecao;
  periodo: Janela;
  semana: Janela;
  mes: Janela;
  error?: string;
}

type Aba = "periodo" | "semana" | "mes";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const brl0 = (v: number) =>
  v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const pct = (v: number) => `${v.toFixed(1).replace(".", ",")}%`;
const dia = (d: string) => d.split("-").reverse().join("/");

function Kpi({
  label,
  valor,
  sub,
  tom,
  selo,
}: {
  label: string;
  valor: string;
  sub?: string;
  tom?: "bom" | "atencao" | "ruim";
  selo?: { texto: string; titulo: string };
}) {
  // verde = bom, amarelo = atenção, vermelho = ruim
  const cor =
    tom === "bom" ? "text-green-500" : tom === "atencao" ? "text-yellow-500" : tom === "ruim" ? "text-red-500" : "text-gray-900";
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium uppercase tracking-wide text-gray-500">{label}</p>
        {selo && (
          <span
            title={selo.titulo}
            className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700"
          >
            {selo.texto}
          </span>
        )}
      </div>
      <p className={`valor-sensivel mt-1 text-2xl font-semibold tracking-tight ${cor}`}>
        {valor}
      </p>
      {sub && <p className="valor-sensivel mt-0.5 text-xs text-gray-500">{sub}</p>}
    </div>
  );
}

function Linha({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between gap-4 py-1 text-xs">
      <span className="text-gray-500">{k}</span>
      <span className="valor-sensivel font-medium text-gray-800">{v}</span>
    </div>
  );
}

function Cenarios({ p }: { p: Projecao }) {
  const realizado = p.faturamentoAteAgora;
  const base = p.ritmoMes.faturamento || 1;
  const progresso = Math.min(100, (realizado / base) * 100);
  return (
    <div className="mt-4 rounded-lg border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
          Projeção do mês{" "}
          <span
            className="cursor-help normal-case text-gray-400"
            title="Projeção linear: realizado + ritmo diário × dias restantes. Não considera sazonalidade (Natal, datas promocionais) nem mudanças de Ads."
          >
            (i)
          </span>
        </p>
        <p className="valor-sensivel text-xs text-gray-500">
          Dia {p.diaAtual} de {p.diasNoMes} · {brl0(realizado)} realizado ({progresso.toFixed(0)}%)
        </p>
      </div>
      <div className="mt-2 h-1.5 w-full overflow-hidden rounded bg-gray-100">
        <div className="h-1.5 rounded bg-yellow-400" style={{ width: `${progresso}%` }} />
      </div>
      <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <p className="text-xs text-gray-500">No ritmo do mês</p>
          <p className="valor-sensivel text-xl font-semibold text-gray-900">
            {brl0(p.ritmoMes.faturamento)}
          </p>
          <p className="valor-sensivel text-xs text-gray-500">
            ~{Math.round(p.ritmoMes.pedidos)} pedidos · margem {brl0(p.ritmoMes.margem)} ·{" "}
            {brl0(p.ritmoMes.ritmoDia)}/dia
          </p>
        </div>
        <div>
          <p className="text-xs text-gray-500">No ritmo dos últimos 6 dias</p>
          <p className="valor-sensivel text-xl font-semibold text-gray-900">
            {brl0(p.ritmo7.faturamento)}
          </p>
          <p className="valor-sensivel text-xs text-gray-500">
            ~{Math.round(p.ritmo7.pedidos)} pedidos · margem {brl0(p.ritmo7.margem)} ·{" "}
            {brl0(p.ritmo7.ritmoDia)}/dia
          </p>
        </div>
      </div>
    </div>
  );
}

// Resumo de vendas da aba Vendas: 4 indicadores (faturamento, pedidos, ticket
// médio, margem líquida) com abas Período/7 dias/Mês, detalhes recolhidos e
// projeção do mês. Visual enxuto a pedido do Guilherme em 2026-12-04.
export default function ResumoMargem() {
  const params = useSearchParams();
  const de = params.get("de") ?? "";
  const ate = params.get("ate") ?? "";
  const plataforma = params.get("plataforma") ?? "";
  const [resp, setResp] = useState<Resp | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [aba, setAba] = useState<Aba>("periodo");

  useEffect(() => {
    let vivo = true;
    setResp(null);
    setErro(null);
    const q = new URLSearchParams();
    if (de) q.set("de", de);
    if (ate) q.set("ate", ate);
    if (plataforma) q.set("plataforma", plataforma);
    fetch("/api/vendas/resumo?" + q.toString(), { cache: "no-store" })
      .then(async (r) => {
        const j = (await r.json()) as Resp;
        if (!r.ok) throw new Error(j.error || "Erro ao calcular margem");
        if (vivo) setResp(j);
      })
      .catch((e) => vivo && setErro(e instanceof Error ? e.message : "Erro ao calcular margem"));
    return () => {
      vivo = false;
    };
  }, [de, ate, plataforma]);

  if (erro) return <p className="mb-4 text-sm text-red-600">{erro}</p>;
  if (!resp) return <p className="mb-4 text-xs text-gray-400">Calculando resumo...</p>;

  const p = resp.periodo;
  const rotuloPeriodo = p.de === p.ate ? dia(p.de) : `${dia(p.de)} a ${dia(p.ate)}`;
  const j = aba === "periodo" ? resp.periodo : aba === "semana" ? resp.semana : resp.mes;

  const abas: { id: Aba; label: string }[] = [
    { id: "periodo", label: rotuloPeriodo },
    { id: "semana", label: "7 dias" },
    { id: "mes", label: "Mês" },
  ];

  const selos: string[] = [];
  if (j.pedidosParciais > 0) selos.push(`${j.pedidosParciais} pedido(s) sem custo cadastrado`);
  if (j.adsEstimado) selos.push("Ads estimado (sem lançamento)");

  return (
    <div className="mb-4">
      <div className="mb-3 inline-flex rounded-lg border border-gray-200 bg-gray-50 p-0.5">
        {abas.map((a) => (
          <button
            key={a.id}
            type="button"
            onClick={() => setAba(a.id)}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
              aba === a.id ? "bg-white text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-700"
            }`}
          >
            {a.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Kpi label="Faturamento" valor={brl(j.faturamento)} sub="receita efetiva" />
        <Kpi label="Pedidos" valor={String(j.pedidos)} sub={`${j.itens} itens`} />
        <Kpi label="Ticket médio" valor={brl(j.ticketMedio)} />
        <Kpi
          label="Margem líquida"
          valor={pct(j.margemPct)}
          sub={`${brl(j.margemLiquida)} · ${pct(j.margemPctBruto)} s/ bruto`}
          tom={j.margemPct >= 33 ? "bom" : j.margemPct >= 20 ? "atencao" : "ruim"}
          selo={
            selos.length > 0
              ? { texto: "estimada", titulo: selos.join(" · ") }
              : undefined
          }
        />
      </div>

      <details className="mt-2 text-xs">
        <summary className="cursor-pointer select-none text-gray-400 hover:text-gray-600">
          Ver detalhes da margem
        </summary>
        <div className="mt-2 max-w-md rounded-lg border border-gray-200 bg-white px-4 py-2">
          <Linha k="Faturamento bruto" v={brl(j.faturamentoBruto)} />
          <div className="flex items-center justify-between gap-4 py-1 text-xs">
            <span className="text-gray-500">Cancelado / devolvido</span>
            <span className="valor-sensivel font-medium text-red-500">{brl(j.cancelados)}</span>
          </div>
          <Linha k="Receita efetiva" v={brl(j.faturamento)} />
          <div className="my-1 border-t border-gray-100" />
          <Linha k="Margem antes de Ads/afiliado" v={brl(j.margemAntesAds)} />
          <Linha k={`Ads (${j.adsEstimado ? "estimado" : "lançado"})`} v={`− ${brl(j.ads)}`} />
          <Linha k="Afiliado (estimado)" v={`− ${brl(j.afiliado)}`} />
          <Linha k="Margem líquida" v={brl(j.margemLiquida)} />
          {j.pedidosParciais > 0 && (
            <p className="mt-1 text-[11px] text-amber-600">
              {j.pedidosParciais} pedido(s) com item sem custo cadastrado (margem parcial)
            </p>
          )}
        </div>
      </details>

      {resp.projecao && <Cenarios p={resp.projecao} />}
    </div>
  );
}
