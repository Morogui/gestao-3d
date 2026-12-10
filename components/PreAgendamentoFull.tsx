"use client";

import { useCallback, useEffect, useState } from "react";

interface Item {
  sku: string;
  quantidade: number;
  ids: number[];
  preAgendado: boolean;
}
interface Plano {
  hoje: string;
  modo: "manual" | "robo" | null;
  dataForcada: boolean;
  itens: Item[];
  totalUnidades: number;
  preAgendado: boolean;
  placasAProduzir: number;
  pecasAProduzir: number;
  horasTotais: number;
  maquinasConsideradas: number;
  previsaoPronto: string | null;
  previsaoEnvio: string | null;
  dataLimite: string | null;
  noPrazo: boolean | null;
  ml: { processId: string; inboundId: string | null; link: string | null; status: string | null; erro: string | null } | null;
}

const dia = (s: string | null) => {
  if (!s) return "-";
  const [y, m, d] = s.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
};

// Pré-agendamento do Full: fecha o lote planejado, mostra a previsão de envio pela produção,
// sobe o plano no ML pela API e só dá baixa no estoque ao confirmar o envio.
export default function PreAgendamentoFull({ onMudou }: { onMudou?: () => void }) {
  const [plano, setPlano] = useState<Plano | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    const r = await fetch("/api/full/pre-agendamento", { cache: "no-store" });
    if (r.ok) setPlano(await r.json());
  }, []);
  useEffect(() => {
    carregar();
  }, [carregar]);

  async function acao(nome: string, texto: string) {
    setOcupado(nome);
    setErro(null);
    setMsg(null);
    try {
      const r = await fetch("/api/full/pre-agendamento", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acao: nome }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.ok === false) setErro(j.erro ?? `Erro ${r.status}`);
      else setMsg(texto);
      return j;
    } finally {
      setOcupado(null);
      await carregar();
    }
  }

  async function testarApi() {
    const j = await acao("testar-api", "");
    if (j?.ok) {
      setErro(null);
      setMsg(
        j.liberado
          ? "API do ML liberada para a sua conta. Pode subir o plano pelo botão."
          : `A API do ML não liberou o envio ao Full para esta conta (HTTP ${j.status}). Use o botão para abrir o plano no ML e preencha pelo robô.`
      );
    }
  }

  async function subirML() {
    const j = await acao("subir-ml", "Plano enviado ao ML. Aguardando processamento (cerca de 1 min)...");
    if (j?.ok) {
      for (let i = 0; i < 8; i++) {
        await new Promise((r) => setTimeout(r, 8000));
        const s = await fetch("/api/full/pre-agendamento", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ acao: "status-ml" }),
        }).then((r) => r.json());
        if (s.status === "success" || s.status === "fail" || s.status === "failed") break;
      }
      await carregar();
    }
  }

  async function confirmarEnvio() {
    if (!plano) return;
    const ids = plano.itens.flatMap((i) => i.ids);
    if (!confirm(`Confirmar o envio de ${plano.totalUnidades} unidades? O estoque físico será baixado agora.`)) return;
    setOcupado("confirmar");
    setErro(null);
    let falhas = 0;
    for (const id of ids) {
      const r = await fetch(`/api/full/envios/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "confirmado" }),
      });
      if (!r.ok) falhas++;
    }
    setOcupado(null);
    if (falhas) setErro(`${falhas} envios não foram confirmados.`);
    else setMsg("Envio confirmado e estoque baixado.");
    await carregar();
    onMudou?.();
  }

  if (!plano) return null;
  if (!plano.itens.length) {
    return (
      <section className="rounded-lg border border-gray-200 bg-white p-4 text-xs text-gray-500">
        <h2 className="text-sm font-semibold text-gray-900">Pré-agendamento do Full</h2>
        <p className="mt-1">Nenhum envio planejado. Monte o lote em “Agendar Full” e ele aparece aqui.</p>
      </section>
    );
  }

  const ml = plano.ml;
  const statusML =
    ml?.status === "success"
      ? "Plano criado no ML"
      : ml?.status === "pending"
        ? "ML processando..."
        : ml?.status === "fail" || ml?.status === "failed" || ml?.status === "erro"
          ? "ML recusou"
          : null;

  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">Pré-agendamento do Full</h2>
          <p className="mt-0.5 text-xs text-gray-500">
            {plano.itens.length} SKUs · {plano.totalUnidades} unidades planejadas ·{" "}
            {plano.preAgendado ? "lote pré-agendado" : "ainda não pré-agendado"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!plano.preAgendado ? (
            <button
              type="button"
              disabled={!!ocupado}
              onClick={() => acao("pre-agendar", "Lote pré-agendado.")}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              {ocupado === "pre-agendar" ? "Salvando..." : "Pré-agendar lote"}
            </button>
          ) : (
            <button
              type="button"
              disabled={!!ocupado}
              onClick={() => confirm("Reabrir o lote para edição?") && acao("desfazer-pre-agendamento", "Lote reaberto.")}
              className="rounded-md border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700 disabled:opacity-50"
            >
              Reabrir lote
            </button>
          )}
          <button
            type="button"
            disabled={!!ocupado}
            onClick={subirML}
            className="rounded-md border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700 disabled:opacity-50"
          >
            {ocupado === "subir-ml" ? "Enviando..." : "Subir no ML (API)"}
          </button>
          <button
            type="button"
            disabled={!!ocupado}
            onClick={confirmarEnvio}
            className="rounded-md bg-green-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
          >
            {ocupado === "confirmar" ? "Confirmando..." : "Confirmar envio (baixa estoque)"}
          </button>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
        <div className="rounded-md border border-gray-200 p-2">
          <div className="text-gray-500">Falta produzir</div>
          <div className="font-semibold text-gray-900">
            {plano.pecasAProduzir > 0 ? `${plano.pecasAProduzir} peças · ${plano.horasTotais} h` : "nada, estoque cobre"}
          </div>
        </div>
        <div className="rounded-md border border-gray-200 p-2">
          <div className="text-gray-500">Lote pronto em</div>
          <div className="font-semibold text-gray-900">{dia(plano.previsaoPronto)}</div>
        </div>
        <div className="rounded-md border border-gray-200 p-2">
          <div className="text-gray-500">Previsão para enviar</div>
          <div className={`font-semibold ${plano.noPrazo === false ? "text-red-500" : "text-gray-900"}`}>
            {dia(plano.previsaoEnvio)}
          </div>
        </div>
        <div className="rounded-md border border-gray-200 p-2">
          <div className="text-gray-500">Data limite planejada</div>
          <div className="font-semibold text-gray-900">
            {dia(plano.dataLimite)}
            {plano.noPrazo === false && <span className="ml-1 text-red-500">· fora do prazo</span>}
          </div>
        </div>
      </div>
      <p className="mt-1 text-[11px] text-gray-500">
        Previsão pela produção: {plano.maquinasConsideradas} impressoras (1 de folga), horário de operação aprendido, +1 dia para embalar e agendar.
      </p>

      <div className="mt-3 rounded-md border border-gray-200 p-2 text-xs">
        <div className="mb-1 flex items-center justify-between text-gray-500">
          <span>SKUs do lote (é este SKU que vai no ML)</span>
          <span>
            {plano.modo === "robo" ? "Agendamento: robô preenche no ML" : "Agendamento: manual"}
            {plano.dataForcada ? " · data forçada" : " · data sugerida pela produção"}
          </span>
        </div>
        <ul className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
          {plano.itens.map((i) => (
            <li key={i.ids[0]} className="flex justify-between border-t border-gray-100 py-0.5 text-gray-800">
              <span className="truncate pr-2">{i.sku}</span>
              <span className="font-medium">{i.quantidade}</span>
            </li>
          ))}
        </ul>
        {plano.modo === "robo" && (
          <p className="mt-2 text-[11px] text-gray-500">
            Peça no chat: &quot;robô, preenche o Full no ML&quot;. Ele abre o Planejar envio do ML, preenche esses SKUs e
            quantidades e deixa na tela para você revisar. Depois é só clicar em Confirmar envio aqui.
          </p>
        )}
      </div>

      {statusML && (
        <p className="mt-2 text-xs text-gray-700">
          {statusML}
          {ml?.inboundId ? ` · envio ${ml.inboundId}` : ""}
          {ml?.link && (
            <>
              {" · "}
              <a href={ml.link} target="_blank" rel="noreferrer" className="text-blue-600 underline">
                abrir agendamento no ML
              </a>
            </>
          )}
          {ml?.erro && <span className="text-red-500"> · {ml.erro}</span>}
        </p>
      )}
      {erro && <p className="mt-2 text-xs text-red-500">{erro}</p>}
      {msg && !erro && <p className="mt-2 text-xs text-green-500">{msg}</p>}
      <button type="button" onClick={testarApi} className="mt-2 text-[11px] text-gray-500 underline">
        Testar se a API do ML está liberada para minha conta
      </button>
    </section>
  );
}
