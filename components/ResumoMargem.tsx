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

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dia = (d: string) => d.split("-").reverse().join("/");

function Cartao({ titulo, j }: { titulo: string; j: Janela }) {
  return (
    <div className="rounded-lg border border-green-200 bg-green-50 p-4">
      <p className="text-xs text-green-700">{titulo}</p>
      <p className="valor-sensivel text-xl font-semibold text-gray-900">
        {j.margemPct.toFixed(1)}% <span className="text-xs font-normal text-gray-500">s/ receita efetiva</span>
      </p>
      <p className="valor-sensivel text-sm text-gray-700">
        {j.margemPctBruto.toFixed(1)}% <span className="text-xs text-gray-500">s/ bruto ({brl(j.faturamentoBruto)})</span>
      </p>
      <p className="valor-sensivel text-sm font-medium text-green-700">{brl(j.margemLiquida)} de margem</p>
      <p className="valor-sensivel mt-1 text-xs text-gray-600">
        Ticket médio: <span className="font-semibold">{brl(j.ticketMedio)}</span>
      </p>
      <p className="valor-sensivel text-[11px] text-gray-500">
        {j.pedidos} pedido(s) · {brl(j.faturamento)} receita efetiva · {brl(j.cancelados)} cancelado/devolvido
      </p>
      <p className="valor-sensivel mt-1 border-t border-green-200 pt-1 text-[11px] text-gray-500">
        Antes de Ads/afiliado: {brl(j.margemAntesAds)}
      </p>
      <p className="valor-sensivel text-[11px] text-gray-500">
        Ads: {brl(j.ads)} {j.adsEstimado ? "(estimado — sem lançamento)" : "(lançado)"} · Afiliado: {brl(j.afiliado)} (est.)
      </p>
      {j.pedidosParciais > 0 && (
        <p className="valor-sensivel text-[11px] text-amber-600">
          {j.pedidosParciais} pedido(s) com item sem custo cadastrado (margem parcial)
        </p>
      )}
    </div>
  );
}

function CartaoProjecao({ titulo, sub, c, atual }: { titulo: string; sub: string; c: Cenario; atual: number }) {
  const pct = c.faturamento > 0 ? Math.min(100, (atual / c.faturamento) * 100) : 0;
  return (
    <div className="rounded-lg border border-blue-200 bg-blue-50 p-4">
      <p className="text-xs text-blue-700">{titulo}</p>
      <p className="valor-sensivel text-xl font-semibold text-gray-900">{brl(c.faturamento)}</p>
      <p className="valor-sensivel text-sm text-gray-700">
        ~{Math.round(c.pedidos)} pedidos · margem {brl(c.margem)}
      </p>
      <div className="mt-2 h-2 w-full overflow-hidden rounded bg-blue-100">
        <div className="h-2 bg-blue-500" style={{ width: `${pct}%` }} />
      </div>
      <p className="valor-sensivel mt-1 text-[11px] text-gray-500">
        {pct.toFixed(0)}% já realizado ({brl(atual)})
      </p>
      <p className="valor-sensivel text-[11px] text-gray-500">
        {sub}: {brl(c.ritmoDia)}/dia · {c.pedidosDia.toFixed(1)} pedidos/dia
      </p>
    </div>
  );
}

// Margem e ticket médio do período selecionado, dos últimos 7 dias e do
// mês — pedido do Guilherme em 2026-12-04. Lê o período e a plataforma da URL.
export default function ResumoMargem() {
  const params = useSearchParams();
  const de = params.get("de") ?? "";
  const ate = params.get("ate") ?? "";
  const plataforma = params.get("plataforma") ?? "";
  const [resp, setResp] = useState<Resp | null>(null);
  const [erro, setErro] = useState<string | null>(null);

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
  if (!resp) return <p className="mb-4 text-xs text-gray-400">Calculando margem e ticket médio...</p>;

  const p = resp.periodo;
  const rotulo = p.de === p.ate ? dia(p.de) : `${dia(p.de)} a ${dia(p.ate)}`;
  return (
    <div className="mb-4">
      <p className="mb-2 text-xs font-semibold uppercase text-gray-500">
        Margem líquida (receita efetiva, descontando Ads e afiliado) e ticket médio
      </p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Cartao titulo={`Período selecionado (${rotulo})`} j={resp.periodo} />
        <Cartao titulo="Últimos 7 dias" j={resp.semana} />
        <Cartao titulo="Mês" j={resp.mes} />
      </div>
      {resp.projecao && (
        <div className="mt-4">
          <p className="mb-2 text-xs font-semibold uppercase text-gray-500">
            Projeção do mês — dia {resp.projecao.diaAtual} de {resp.projecao.diasNoMes} (receita efetiva, margem{" "}
            {resp.projecao.margemPct.toFixed(1)}%)
          </p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <CartaoProjecao
              titulo="No ritmo do mês"
              sub={`Média de ${resp.projecao.diasFechados} dia(s) fechado(s)`}
              c={resp.projecao.ritmoMes}
              atual={resp.projecao.faturamentoAteAgora}
            />
            <CartaoProjecao
              titulo="No ritmo dos últimos 6 dias"
              sub="Média recente"
              c={resp.projecao.ritmo7}
              atual={resp.projecao.faturamentoAteAgora}
            />
          </div>
          <p className="mt-1 text-[11px] text-gray-400">
            Projeção linear: realizado + ritmo diário × dias restantes. Não considera sazonalidade (Natal, datas
            promocionais) nem mudanças de Ads.
          </p>
        </div>
      )}
    </div>
  );
}
