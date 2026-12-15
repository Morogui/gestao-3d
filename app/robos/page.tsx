"use client";

import { useCallback, useEffect, useState } from "react";

interface Robo {
  slug: string;
  nome: string;
  descricao: string | null;
  ativo: boolean;
  modo: "simulacao" | "autonomo";
  config: Record<string, number | string | string[]>;
  ultima_execucao: string | null;
  ultimo_resumo: Record<string, unknown> | null;
}
interface Acao {
  id: number;
  robo_slug: string;
  criado_em: string;
  alvo: string;
  sku: string | null;
  titulo: string | null;
  promocao_nome: string | null;
  promocao_tipo: string | null;
  preco_atual: string | null;
  preco_proposto: string | null;
  margem_ref: string | null;
  margem_nova: string | null;
  motivo: string | null;
  status: "proposta" | "executada" | "recusada" | "erro" | "desfeita";
  detalhes: Record<string, unknown> | null;
}
interface Execucao {
  id: number;
  robo_slug: string;
  iniciado_em: string;
  origem: string;
  modo: string;
  erro: string | null;
}

const brl = (v: string | number | null) =>
  v == null ? "-" : Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const pct = (v: string | number | null) => (v == null ? "-" : `${Number(v).toFixed(1).replace(".", ",")}%`);
const quando = (s: string | null) =>
  s ? new Date(s).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "nunca";

// Data da promoção (início/fim) gravada pelo robô ou pelo agente 12; aceita ISO ou texto livre.
const dataPromo = (v: unknown): string => {
  if (!v) return "";
  const s = String(v);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
};
const periodoPromo = (det: Record<string, unknown> | null | undefined): string => {
  const ini = dataPromo(det?.promo_inicio);
  const fim = dataPromo(det?.promo_fim);
  if (ini && fim) return `${ini} a ${fim}`;
  return ini || (fim ? `até ${fim}` : "—");
};
const origemAcao = (det: Record<string, unknown> | null | undefined): string =>
  det?.origem === "agente-12" ? "Agente 12" : "Robô";

const COR_STATUS: Record<Acao["status"], string> = {
  proposta: "text-yellow-500",
  executada: "text-green-500",
  recusada: "text-gray-500",
  erro: "text-red-500",
  desfeita: "text-gray-500",
};

interface SkuLimite {
  sku: string;
  nome: string;
  precoML: number;
  precoPrecificacao: number;
  margemPct: number | null;
  margemPiorPct: number | null;
  precoMin: number | null;
  precoMax: number | null;
  descMaxPct: number | null;
  precoRelampago: number | null;
}

// Regras de preço do robô por SKU:
// 1) entra no "Preço a anunciar" (nunca acima do Preço precificado, que é o teto);
// 2) se o ML não aceitar esse preço, desce só o necessário, até o desconto máximo permitido (%);
// 3) se o ML exigir mais desconto que o liberado, ignora o anúncio.
function LimitesSkus() {
  const [skus, setSkus] = useState<SkuLimite[]>([]);
  const [descGlobal, setDescGlobal] = useState<number>(0);
  const [descGlobalTxt, setDescGlobalTxt] = useState<string>("0");
  const [descRelampago, setDescRelampago] = useState<number>(0);
  const [descRelampagoTxt, setDescRelampagoTxt] = useState<string>("0");
  const [massaTxt, setMassaTxt] = useState<string>("");
  const [busca, setBusca] = useState("");
  const [salvando, setSalvando] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    const r = await fetch("/api/robos/limites", { cache: "no-store" });
    if (r.ok) {
      const j = await r.json();
      setSkus(j.skus);
      if (typeof j.descMaxGlobal === "number" && !Number.isNaN(j.descMaxGlobal)) {
        setDescGlobal(j.descMaxGlobal);
        setDescGlobalTxt(String(j.descMaxGlobal).replace(".", ","));
      }
      if (typeof j.descMaxRelampago === "number" && !Number.isNaN(j.descMaxRelampago)) {
        setDescRelampago(j.descMaxRelampago);
        setDescRelampagoTxt(String(j.descMaxRelampago).replace(".", ","));
      }
    }
  }, []);
  useEffect(() => {
    carregar();
  }, [carregar]);

  const num = (v: string) => {
    const n = Number(v.replace(/\./g, "").replace(",", "."));
    return v.trim() && n > 0 ? n : null;
  };
  // percentual: aceita 0 (= sem desconto extra neste SKU); vazio = usa o geral
  const numPct = (v: string) => {
    if (!v.trim()) return null;
    const n = Number(v.replace(",", "."));
    return Number.isFinite(n) && n >= 0 && n <= 90 ? n : null;
  };

  async function salvar(s: SkuLimite, campo: "precoMin" | "precoMax" | "descMaxPct" | "precoRelampago", valor: string) {
    const novoValor = campo === "descMaxPct" ? numPct(valor) : num(valor);
    if (novoValor === s[campo]) return;
    const novo = { ...s, [campo]: novoValor };
    setSalvando(s.sku);
    setErro(null);
    const r = await fetch("/api/robos/limites", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sku: s.sku,
        precoMin: novo.precoMin,
        precoMax: novo.precoMax,
        descMaxPct: novo.descMaxPct,
        precoRelampago: novo.precoRelampago,
      }),
    });
    if (!r.ok) setErro(`${s.sku}: ${(await r.json()).error ?? "erro ao salvar"}`);
    await carregar();
    setSalvando(null);
  }

  async function salvarDescGlobal() {
    const n = numPct(descGlobalTxt) ?? 0;
    if (n === descGlobal) {
      setDescGlobalTxt(String(n).replace(".", ","));
      return;
    }
    setSalvando("global");
    setErro(null);
    const r = await fetch("/api/robos", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug: "promocoes-ml", config: { desconto_max_pct: n } }),
    });
    if (!r.ok) {
      setErro("Não foi possível salvar o desconto máximo");
    } else {
      // Propaga o novo % para todos os SKUs (a coluna "Desc. máx. %" de cada SKU prevalece sobre o geral).
      for (let i = 0; i < skus.length; i += 8) {
        await Promise.all(
          skus.slice(i, i + 8).map((s) =>
            fetch("/api/robos/limites", {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ sku: s.sku, precoMin: s.precoMin, precoMax: s.precoMax, descMaxPct: n, precoRelampago: s.precoRelampago }),
            })
          )
        );
      }
      setAviso(`Desconto máximo ${String(n).replace(".", ",")}% aplicado a todos os ${skus.length} SKUs.`);
    }
    await carregar();
    setSalvando(null);
  }

  async function salvarDescRelampago() {
    const n = numPct(descRelampagoTxt) ?? 0;
    if (n === descRelampago) {
      setDescRelampagoTxt(String(n).replace(".", ","));
      return;
    }
    setSalvando("relampago");
    setErro(null);
    const r = await fetch("/api/robos", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug: "promocoes-ml", config: { desconto_max_relampago_pct: n } }),
    });
    if (!r.ok) setErro("Não foi possível salvar o desconto da oferta relâmpago");
    else setAviso(`Desconto máximo da oferta relâmpago salvo: ${String(n).replace(".", ",")}%`);
    await carregar();
    setSalvando(null);
  }

  // Aplica o mesmo "Desc. máx. %" a todos os SKUs (vazio = volta a usar o geral).
  async function aplicarDescEmMassa() {
    const vazio = !massaTxt.trim();
    const n = vazio ? null : numPct(massaTxt);
    if (!vazio && n == null) {
      setErro("Valor inválido (use 0 a 90).");
      return;
    }
    if (!confirm(vazio ? `Limpar o desconto por SKU de ${skus.length} SKUs (passam a usar o geral)?` : `Aplicar ${massaTxt}% de desconto máximo a ${skus.length} SKUs?`)) return;
    setSalvando("massa");
    setErro(null);
    setAviso(null);
    for (let i = 0; i < skus.length; i += 8) {
      await Promise.all(
        skus.slice(i, i + 8).map((s) =>
          fetch("/api/robos/limites", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sku: s.sku, precoMin: s.precoMin, precoMax: s.precoMax, descMaxPct: n, precoRelampago: s.precoRelampago }),
          })
        )
      );
    }
    await carregar();
    setSalvando(null);
    setAviso(vazio ? "Desconto por SKU limpo em todos." : `${massaTxt}% aplicado a ${skus.length} SKUs.`);
  }

  async function usarNaPrecificacao(s: SkuLimite) {
    if (!(s.precoML > 0)) return;
    if (!confirm(`Usar R$ ${s.precoML.toFixed(2).replace(".", ",")} como preço da Precificação de ${s.sku}?`)) return;
    setSalvando(s.sku);
    setErro(null);
    const r = await fetch("/api/robos/limites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sku: s.sku, preco: s.precoML }),
    });
    if (r.ok) setSkus((prev) => prev.map((x) => (x.sku === s.sku ? { ...x, precoPrecificacao: s.precoML } : x)));
    else setErro(`${s.sku}: ${(await r.json().catch(() => ({}))).error ?? "erro ao salvar"}`);
    setSalvando(null);
  }

  // modo "vazios": só preenche quem ainda não tem Preço a anunciar. modo "todos": iguala todos ao precificado.
  async function preencherComPrecificado(modo: "vazios" | "todos") {
    const alvo = skus.filter(
      (s) => s.precoPrecificacao > 0 && (modo === "todos" ? s.precoMin !== s.precoPrecificacao : s.precoMin == null)
    );
    if (!alvo.length) {
      setAviso(modo === "vazios" ? "Nenhum SKU vazio para preencher." : "Todos já estão iguais ao precificado.");
      return;
    }
    const sobrescreve = alvo.filter((s) => s.precoMin != null).length;
    const texto =
      modo === "vazios"
        ? `Preencher ${alvo.length} SKUs sem Preço a anunciar com o Preço precificado?`
        : `Igualar ${alvo.length} SKUs ao Preço precificado${sobrescreve ? ` (${sobrescreve} já têm outro valor e serão substituídos)` : ""}?`;
    if (!confirm(texto)) return;
    setSalvando("todos");
    setErro(null);
    setAviso(null);
    for (let i = 0; i < alvo.length; i += 8) {
      await Promise.all(
        alvo.slice(i, i + 8).map((s) =>
          fetch("/api/robos/limites", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              sku: s.sku,
              precoMin: s.precoPrecificacao,
              precoMax: s.precoMax != null && s.precoMax < s.precoPrecificacao ? null : s.precoMax,
              descMaxPct: s.descMaxPct,
              precoRelampago: s.precoRelampago,
            }),
          })
        )
      );
    }
    await carregar();
    setSalvando(null);
    setAviso(`${alvo.length} SKUs preenchidos com o Preço precificado.`);
  }

  const lista = skus.filter((s) => (s.sku + " " + s.nome).toLowerCase().includes(busca.toLowerCase()));
  const vazios = skus.filter((s) => s.precoMin == null && s.precoPrecificacao > 0).length;
  const fmt = (v: number | null) => (v == null ? "" : v.toFixed(2).replace(".", ","));
  const fmtPct = (v: number | null) => (v == null ? "" : String(v).replace(".", ","));

  return (
    <section>
      <div className="mb-3">
        <h2 className="text-sm font-semibold text-gray-900">Preço e desconto por SKU</h2>
        <p className="mt-1 text-xs text-gray-500">
          <b>Preço precificado</b> (da aba Precificação) é o teto: o robô nunca entra acima dele. O robô entra primeiro no{" "}
          <b>Preço a anunciar</b>. Se o ML não aceitar esse preço, ele desce só o necessário, até o{" "}
          <b>desconto máximo permitido</b> (% abaixo do Preço a anunciar). Se o ML exigir mais desconto que isso, o anúncio é ignorado.
        </p>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-gray-200 bg-white p-3">
        <div className="flex items-center gap-2">
          <label htmlFor="desc-global" className="text-xs font-medium text-gray-800">
            Desconto máximo permitido (geral)
          </label>
          <div className="flex items-center rounded border border-gray-200">
            <input
              id="desc-global"
              value={descGlobalTxt}
              onChange={(e) => setDescGlobalTxt(e.target.value)}
              onBlur={salvarDescGlobal}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
              inputMode="decimal"
              className="w-14 bg-transparent px-2 py-1 text-right text-xs text-gray-900"
            />
            <span className="pr-2 text-xs text-gray-500">%</span>
          </div>
          {salvando === "global" && <span className="text-xs text-yellow-500">salvando…</span>}
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="desc-relampago" className="text-xs font-medium text-gray-800">
            Oferta relâmpago
          </label>
          <div className="flex items-center rounded border border-gray-200">
            <input
              id="desc-relampago"
              value={descRelampagoTxt}
              onChange={(e) => setDescRelampagoTxt(e.target.value)}
              onBlur={salvarDescRelampago}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
              inputMode="decimal"
              className="w-14 bg-transparent px-2 py-1 text-right text-xs text-gray-900"
            />
            <span className="pr-2 text-xs text-gray-500">%</span>
          </div>
          {salvando === "relampago" && <span className="text-xs text-yellow-500">salvando…</span>}
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="desc-massa" className="text-xs font-medium text-gray-800">
            Aplicar a todos os SKUs
          </label>
          <div className="flex items-center rounded border border-gray-200">
            <input
              id="desc-massa"
              value={massaTxt}
              onChange={(e) => setMassaTxt(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && aplicarDescEmMassa()}
              inputMode="decimal"
              placeholder="—"
              className="w-14 bg-transparent px-2 py-1 text-right text-xs text-gray-900"
            />
            <span className="pr-2 text-xs text-gray-500">%</span>
          </div>
          <button
            type="button"
            disabled={salvando != null}
            onClick={aplicarDescEmMassa}
            className="rounded-md border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700 disabled:opacity-50"
          >
            {salvando === "massa" ? "Aplicando..." : "Aplicar"}
          </button>
        </div>
        <span className="hidden h-5 w-px bg-gray-200 sm:block" />
        <button
          type="button"
          disabled={salvando != null || vazios === 0}
          onClick={() => preencherComPrecificado("vazios")}
          className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
        >
          {salvando === "todos" ? "Preenchendo..." : `Preencher vazios com o preço precificado${vazios ? ` (${vazios})` : ""}`}
        </button>
        <button
          type="button"
          disabled={salvando != null}
          onClick={() => preencherComPrecificado("todos")}
          className="rounded-md border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700 disabled:opacity-50"
        >
          Igualar todos ao precificado
        </button>
        <input
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          placeholder="Buscar SKU"
          className="ml-auto rounded-md border border-gray-200 bg-white px-2 py-1 text-xs text-gray-900"
        />
      </div>
      <p className="mb-2 text-[11px] text-gray-500">
        O desconto máximo se aplica a qualquer SKU que estiver com a coluna “Desc. máx. %” vazia. Preencha a coluna só para abrir
        exceção em um SKU (0 = esse SKU nunca desce do Preço a anunciar).
      </p>
      {erro && <p className="mb-2 text-xs text-red-500">{erro}</p>}
      {aviso && !erro && <p className="mb-2 text-xs text-green-500">{aviso}</p>}
      <div className="max-h-[480px] overflow-auto rounded-lg border border-gray-200 bg-white">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-white text-gray-500">
            <tr>
              <th className="px-3 py-2">SKU</th>
              <th className="px-3 py-2 text-right">Preço ML</th>
              <th className="px-3 py-2 text-right">Margem</th>
              <th className="px-3 py-2 text-right">Margem pior cenário</th>
              <th className="px-3 py-2 text-right">Preço a anunciar</th>
              <th className="px-3 py-2 text-right">Desc. máx. %</th>
              <th className="px-3 py-2 text-right" title="Menor preço em que o robô entra na promoção usando o desconto máximo (Preço a anunciar menos o Desc. máx. %)">
                Preço c/ desc. máx.
              </th>
              <th className="px-3 py-2 text-right">Preço relâmpago</th>
              <th className="px-3 py-2 text-right">Preço precificado</th>
            </tr>
          </thead>
          <tbody>
            {lista.map((s) => {
              return (
                <tr key={s.sku} className="border-t border-gray-200">
                  <td className="px-3 py-1.5 text-gray-900">
                    {s.sku}
                    {salvando === s.sku && <span className="ml-2 text-yellow-500">salvando…</span>}
                  </td>
                  <td className="valor-sensivel px-3 py-1.5 text-right text-gray-700">{brl(s.precoML)}</td>
                  <td className="valor-sensivel px-3 py-1.5 text-right text-gray-700">{pct(s.margemPct)}</td>
                  <td className="valor-sensivel px-3 py-1.5 text-right text-red-500">{pct(s.margemPiorPct)}</td>
                  <td className="px-3 py-1 text-right">
                    <input
                      key={`${s.sku}-min-${s.precoMin ?? ""}`}
                      defaultValue={fmt(s.precoMin)}
                      inputMode="decimal"
                      placeholder="—"
                      onBlur={(e) => salvar(s, "precoMin", e.target.value)}
                      className="valor-sensivel w-24 rounded border border-gray-200 bg-transparent px-2 py-1 text-right text-gray-900"
                    />
                  </td>
                  <td className="px-3 py-1 text-right">
                    <input
                      key={`${s.sku}-desc-${s.descMaxPct ?? ""}-${descGlobal}`}
                      defaultValue={fmtPct(s.descMaxPct == null ? null : Math.round(s.descMaxPct * 100) / 100)}
                      inputMode="decimal"
                      placeholder={String(descGlobal).replace(".", ",")}
                      onBlur={(e) => {
                        if (e.target.value === e.target.defaultValue) return;
                        // Campo apagado = 0% (esse SKU não desce do Preço a anunciar), e não "volta ao geral".
                        salvar(s, "descMaxPct", e.target.value.trim() === "" ? "0" : e.target.value);
                      }}
                      className="w-16 rounded border border-gray-200 bg-transparent px-2 py-1 text-right text-gray-900"
                    />
                  </td>
                  <td className="px-3 py-1 text-right">
                    {(() => {
                      const base = s.precoMin != null && s.precoMin > 0 ? s.precoMin : s.precoPrecificacao;
                      if (!(base > 0)) return <span className="text-gray-500">—</span>;
                      const d = s.descMaxPct != null ? s.descMaxPct : descGlobal;
                      const precoDesc = Math.round(base * (1 - d / 100) * 100) / 100;
                      return (
                        <input
                          key={`${s.sku}-pdesc-${base}-${d}`}
                          defaultValue={fmt(precoDesc)}
                          inputMode="decimal"
                          title="Menor preço em que o robô entra usando o desconto máximo. Edite o preço e o Desc. máx. % é recalculado."
                          onBlur={(e) => {
                            if (e.target.value === e.target.defaultValue) return;
                            const p = num(e.target.value);
                            if (p == null || p > base) {
                              e.target.value = e.target.defaultValue;
                              return;
                            }
                            const pctNovo = Math.round((1 - p / base) * 100 * 10000) / 10000;
                            if (pctNovo > 90) {
                              e.target.value = e.target.defaultValue;
                              return;
                            }
                            salvar(s, "descMaxPct", String(pctNovo).replace(".", ","));
                          }}
                          className="valor-sensivel w-24 rounded border border-gray-200 bg-transparent px-2 py-1 text-right text-yellow-500"
                        />
                      );
                    })()}
                  </td>
                  <td className="px-3 py-1 text-right">
                    <input
                      key={`${s.sku}-rel-${s.precoRelampago ?? ""}`}
                      defaultValue={fmt(s.precoRelampago)}
                      inputMode="decimal"
                      placeholder="—"
                      title="Preço que o robô usa só em oferta relâmpago deste SKU (vazio = usa o Preço a anunciar)"
                      onBlur={(e) => salvar(s, "precoRelampago", e.target.value)}
                      className="valor-sensivel w-24 rounded border border-gray-200 bg-transparent px-2 py-1 text-right text-gray-900"
                    />
                  </td>
                  <td className="valor-sensivel px-3 py-1.5 text-right text-gray-700">
                    {s.precoML > 0 && s.precoPrecificacao > 0 && Math.abs(s.precoML - s.precoPrecificacao) >= 0.005 && (
                      <span
                        title={s.precoML < s.precoPrecificacao ? "Preço do ML abaixo do precificado" : "Preço do ML acima do precificado"}
                        className={`mr-2 ${s.precoML < s.precoPrecificacao ? "text-red-500" : "text-green-500"}`}
                      >
                        {s.precoML < s.precoPrecificacao ? "▼" : "▲"}
                      </span>
                    )}
                    {brl(s.precoPrecificacao > 0 ? s.precoPrecificacao : null)}
                    {s.precoML > 0 && Math.abs(s.precoML - (s.precoPrecificacao || 0)) >= 0.005 && (
                      <button
                        type="button"
                        disabled={salvando != null}
                        onClick={() => usarNaPrecificacao(s)}
                        title="Grava o preço atual do ML como preço da Precificação"
                        className="ml-2 rounded border border-gray-200 px-2 py-0.5 text-[10px] font-medium text-gray-700 disabled:opacity-50"
                      >
                        Usar na precificação
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default function RobosPage() {
  const [robos, setRobos] = useState<Robo[]>([]);
  const [acoes, setAcoes] = useState<Acao[]>([]);
  const [execs, setExecs] = useState<Execucao[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [rodando, setRodando] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [mostrarAcoes, setMostrarAcoes] = useState(false);
  const [pendentes, setPendentes] = useState<
    { id: string; nome: string; tipo: string; fim: string | null; candidatos: number; maisDe: boolean }[] | null
  >(null);
  const [pendentesErro, setPendentesErro] = useState<string | null>(null);

  const carregarPendentes = useCallback(async () => {
    try {
      const r = await fetch("/api/robos/pendentes", { cache: "no-store" });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j) {
        setPendentesErro((j && (j.erro ?? j.error)) ?? `Erro ${r.status} ao consultar o ML`);
        return;
      }
      setPendentesErro(null);
      setPendentes(j.promocoes ?? []);
    } catch {
      setPendentesErro("Não consegui consultar o ML agora");
    }
  }, []);

  const [agente, setAgente] = useState<{
    aberto: { id: number; status: string; criado_em: string; origem: string } | null;
    ultimos: { id: number; status: string; criado_em: string; concluido_em: string | null; origem: string; resumo: Record<string, unknown> | null }[];
  } | null>(null);

  const carregar = useCallback(async () => {
    const r = await fetch("/api/robos", { cache: "no-store" });
    if (!r.ok) return;
    const j = await r.json();
    setRobos(j.robos);
    setAcoes(j.acoes);
    setExecs(j.execucoes);
    setCarregando(false);
    try {
      const ra = await fetch("/api/robos/agente-12", { cache: "no-store" });
      if (ra.ok) setAgente(await ra.json());
    } catch {
      /* o card do agente é só informativo */
    }
  }, []);

  useEffect(() => {
    carregar();
    carregarPendentes();
  }, [carregar, carregarPendentes]);

  async function patch(body: Record<string, unknown>) {
    await fetch("/api/robos", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    await carregar();
  }

  async function rodarAgora() {
    setRodando(true);
    setMsg(null);
    try {
      // Repete a rodada sozinho até terminar tudo (cada chamada tem limite de tempo no servidor).
      let propostas = 0;
      let executadas = 0;
      let erros = 0;
      let candidatos = 0;
      let promocoes = 0;
      let semProgresso = 0;
      for (let rodada = 1; rodada <= 40; rodada++) {
        const r = await fetch("/api/robos/promocoes-ml/executar", { method: "POST" });
        const j = await r.json().catch(() => null);
        if (!r.ok || !j) {
          setMsg((j && (j.error ?? j.erro)) ?? `Erro ao rodar (rodada ${rodada}). Clique de novo para continuar de onde parou.`);
          return;
        }
        propostas += j.propostas;
        executadas += j.executadas;
        erros += j.erros;
        candidatos = j.candidatosLidos;
        promocoes = j.promocoesLidas;
        const feitas = j.propostas + j.executadas + j.erros;
        semProgresso = feitas === 0 ? semProgresso + 1 : 0;
        const total = `${candidatos} candidatos em ${promocoes} promoções · ${propostas} propostas · ${executadas} executadas · ${erros} erros`;
        if (!j.parcial) {
          const ign = Object.values((j.ignorados ?? {}) as Record<string, number>).reduce((a, b) => a + b, 0);
          setMsg(
            `Terminou (${rodada} rodada${rodada > 1 ? "s" : ""}): ${total} · ${j.jaTratados} já tratados antes · ${ign} ignorados pelas regras`
          );
          return;
        }
        if (semProgresso >= 3) {
          setMsg(`Parou sem avanço: ${total}. O restante está ignorado pelas regras (veja o resumo da última rodada).`);
          return;
        }
        setMsg(`Rodando… rodada ${rodada}: ${total}`);
        carregar();
      }
      setMsg("Chegou a 40 rodadas; clique em Rodar agora de novo para continuar.");
    } finally {
      setRodando(false);
      carregar();
      carregarPendentes();
    }
  }

  async function decidir(id: number, acao: "aprovar" | "recusar" | "desfazer") {
    const r = await fetch(`/api/robos/acoes/${id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ acao }),
    });
    const j = await r.json();
    if (!r.ok) setMsg(j.erro ?? j.error ?? "Erro");
    carregar();
  }

  if (carregando) return <p className="text-sm text-gray-400">Carregando robôs...</p>;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-gray-900">Robôs</h1>
          <p className="text-xs text-gray-500">
            Cada robô segue regras escritas, registra tudo e pode ser desligado a qualquer momento.
          </p>
        </div>
        <button
          type="button"
          onClick={() => confirm("Desligar TODOS os robôs?") && patch({ desligarTodos: true })}
          className="rounded-md border border-red-500 px-3 py-1.5 text-xs font-medium text-red-500 hover:bg-red-500/10"
        >
          Desligar todos
        </button>
      </div>

      {robos.map((r) => {
        const resumo = r.ultimo_resumo as Record<string, number | string> | null;
        return (
          <section key={r.slug} className="rounded-lg border border-gray-200 bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${r.ativo ? "bg-green-500" : "bg-gray-500"}`} />
                  <h2 className="font-semibold text-gray-900">{r.nome}</h2>
                </div>
                <p className="mt-0.5 text-xs text-gray-500">{r.descricao}</p>
                <p className="mt-1 text-xs text-gray-500">
                  Última rodada: {quando(r.ultima_execucao)}
                  {resumo && !resumo.erro && (
                    <>
                      {" "}
                      · {String(resumo.candidatosLidos ?? 0)} candidatos · {String(resumo.propostas ?? 0)} propostas ·{" "}
                      {String(resumo.executadas ?? 0)} executadas
                    </>
                  )}
                  {resumo?.erro && <span className="text-red-500"> · erro: {String(resumo.erro)}</span>}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-lg border border-gray-200 p-0.5 text-xs">
                  {(["simulacao", "autonomo"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() =>
                        (m === "simulacao" ||
                          confirm(
                            "Modo AUTÔNOMO: o robô vai entrar nas promoções sozinho, dentro das travas. Confirmar?"
                          )) &&
                        patch({ slug: r.slug, modo: m })
                      }
                      className={`rounded-md px-3 py-1 font-medium ${
                        r.modo === m ? "bg-white text-gray-900 shadow-sm" : "text-gray-500"
                      }`}
                    >
                      {m === "simulacao" ? "Simulação" : "Autônomo"}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => patch({ slug: r.slug, ativo: !r.ativo })}
                  className="rounded-md border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700"
                >
                  {r.ativo ? "Desligar" : "Ligar"}
                </button>
                <button
                  type="button"
                  disabled={rodando || !r.ativo}
                  onClick={rodarAgora}
                  className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  {rodando ? "Rodando..." : "Rodar agora"}
                </button>
              </div>
            </div>

            <p className="mt-3 text-xs text-gray-500">
              Desconto máximo permitido: <b className="text-gray-800">{String(r.config.desconto_max_pct ?? 0).replace(".", ",")}%</b> abaixo
              do Preço a anunciar · Oferta relâmpago: <b className="text-gray-800">{String(r.config.desconto_max_relampago_pct ?? 0).replace(".", ",")}%</b> · Piso de margem: <b className="text-gray-800">{String(r.config.piso_margem_pct ?? 0)}%</b> · Sem limite de ações: roda até terminar
            </p>
            {msg && <p className="mt-2 text-xs text-yellow-500">{msg}</p>}
            {(() => {
              const novas = (Array.isArray(r.config.promos_novas) ? r.config.promos_novas : []) as unknown as {
                id: string;
                nome: string;
                tipo: string;
                fim?: string | null;
              }[];
              if (!novas.length) return null;
              return (
                <div className="mt-3 rounded-md border border-yellow-500/60 bg-yellow-500/10 p-3 text-xs text-yellow-500">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <b>
                      {novas.length === 1 ? "1 promoção nova disponível" : `${novas.length} promoções novas disponíveis`} para
                      entrar
                    </b>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={rodando || !r.ativo}
                        onClick={rodarAgora}
                        className="rounded-md bg-blue-600 px-3 py-1 font-medium text-white disabled:opacity-50"
                      >
                        {rodando ? "Rodando..." : "Entrar agora"}
                      </button>
                      <button
                        type="button"
                        onClick={() => patch({ slug: r.slug, config: { promos_novas: [] } })}
                        className="rounded-md border border-yellow-500/60 px-3 py-1 font-medium"
                      >
                        Marcar como vista
                      </button>
                    </div>
                  </div>
                  <ul className="mt-2 list-disc space-y-0.5 pl-5">
                    {novas.map((p) => (
                      <li key={p.id}>
                        {p.nome} <span className="opacity-70">({p.tipo}{p.fim ? ` · até ${quando(p.fim)}` : ""})</span>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })()}
          </section>
        );
      })}

      {pendentesErro && <p className="text-xs text-red-500">Promoções disponíveis: {pendentesErro}</p>}
      {pendentes && pendentes.length > 0 && (
        <div className="rounded-md border border-yellow-500/60 bg-yellow-500/10 p-3 text-xs text-yellow-500">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <b>
              {pendentes.length === 1 ? "1 promoção" : `${pendentes.length} promoções`} no Mercado Livre com anúncios para
              entrar ({pendentes.reduce((s, p) => s + p.candidatos, 0)}
              {pendentes.some((p) => p.maisDe) ? "+" : ""} candidatos)
            </b>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={rodando || !robos.some((r) => r.ativo)}
                onClick={rodarAgora}
                className="rounded-md bg-blue-600 px-3 py-1 font-medium text-white disabled:opacity-50"
              >
                {rodando ? "Rodando..." : "Entrar agora"}
              </button>
              <button
                type="button"
                onClick={carregarPendentes}
                className="rounded-md border border-yellow-500/60 px-3 py-1 font-medium"
              >
                Atualizar
              </button>
            </div>
          </div>
          <ul className="mt-2 list-disc space-y-0.5 pl-5">
            {pendentes.map((p) => (
              <li key={p.id}>
                {p.nome} <span className="opacity-70">({p.tipo})</span> — {p.candidatos}
                {p.maisDe ? "+" : ""} anúncios{p.fim ? ` · até ${quando(p.fim)}` : ""}
              </li>
            ))}
          </ul>
          {msg && <p className="mt-2 rounded bg-black/30 p-2 font-medium">{msg}</p>}
          <p className="mt-2 opacity-70">
            O robô entra pelos seus preços. O que ele não puder aceitar (SKU sem preço, margem abaixo do piso, tipo não
            suportado) fica de fora e aparece como ignorado.
          </p>
        </div>
      )}

      {agente && (
        <div className="rounded-md border border-gray-200 bg-white p-3 text-xs text-gray-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <b className="text-gray-900">Agente 12 · Precificador de Promoção</b>
            <span
              className={
                agente.aberto
                  ? agente.aberto.status === "em_andamento"
                    ? "font-medium text-blue-500"
                    : "font-medium text-yellow-500"
                  : "font-medium text-green-500"
              }
            >
              {agente.aberto
                ? agente.aberto.status === "em_andamento"
                  ? `Trabalhando no pedido #${agente.aberto.id}`
                  : `Pedido #${agente.aberto.id} enviado, aguardando o agente começar`
                : "Sem pedido em aberto"}
            </span>
          </div>
          <p className="mt-1 text-gray-500">
            Toda vez que o robô roda, o sistema abre um pedido para o agente 12 entrar, pelo painel do ML, nas promoções
            que o robô não cobre. O que ele entrar aparece na tabela de ações abaixo (por: Agente 12).
          </p>
          {agente.ultimos.length > 0 && (
            <ul className="mt-2 space-y-0.5">
              {agente.ultimos.slice(0, 3).map((p) => (
                <li key={p.id}>
                  #{p.id} · {p.origem === "cron" ? "agendado" : "manual"} · {quando(p.criado_em)} · {p.status}
                  {p.concluido_em ? ` (concluído ${quando(p.concluido_em)})` : ""}
                  {p.resumo && typeof p.resumo.texto === "string" ? ` — ${p.resumo.texto}` : ""}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <section>
        <button
          type="button"
          onClick={() => setMostrarAcoes((v) => !v)}
          className="mb-2 flex w-full items-center justify-between rounded-lg border border-gray-200 bg-white px-3 py-2 text-left text-sm font-semibold text-gray-900"
        >
          <span>
            {mostrarAcoes ? "▾" : "▸"} Ações{" "}
            <span className="font-normal text-gray-500">
              · {acoes.length} no total · {acoes.filter((a) => a.status === "executada").length} executadas ·{" "}
              {acoes.filter((a) => a.status === "proposta").length} propostas ·{" "}
              {acoes.filter((a) => a.status === "erro").length} erros
            </span>
          </span>
          <span className="text-xs font-normal text-gray-500">{mostrarAcoes ? "minimizar" : "mostrar"}</span>
        </button>
        {!mostrarAcoes ? null : acoes.length === 0 ? (
          <p className="text-xs text-gray-500">Nenhuma ação ainda. Clique em “Rodar agora” para o primeiro diagnóstico.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead className="text-gray-500">
                <tr>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Anúncio / SKU</th>
                  <th className="px-3 py-2">Promoção</th>
                  <th className="px-3 py-2">Data da promoção</th>
                  <th className="px-3 py-2 text-right">Cheio</th>
                  <th className="px-3 py-2 text-right">Preço</th>
                  <th className="px-3 py-2 text-right">Margem</th>
                  <th className="px-3 py-2">Motivo</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody>
                {acoes.map((a) => (
                  <tr key={a.id} className="border-t border-gray-200 align-top">
                    <td className={`px-3 py-2 font-medium ${COR_STATUS[a.status]}`}>
                      {a.status}
                      <div className="font-normal text-gray-500">{quando(a.criado_em)}</div>
                    </td>
                    <td className="px-3 py-2">
                      <div className="text-gray-900">{a.titulo}</div>
                      <div className="text-gray-500">
                        {a.alvo} · {a.sku}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-gray-700">
                      {a.promocao_nome}
                      <div className="text-gray-500">{a.promocao_tipo}</div>
                      <div className="text-gray-500">por: {origemAcao(a.detalhes)}</div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-gray-700">{periodoPromo(a.detalhes)}</td>
                    <td className="valor-sensivel px-3 py-2 text-right text-gray-700">{brl(a.preco_atual)}</td>
                    <td className="valor-sensivel px-3 py-2 text-right font-medium text-gray-900">
                      {brl(a.preco_proposto)}
                    </td>
                    <td className="valor-sensivel px-3 py-2 text-right text-gray-700">
                      {pct(a.margem_nova)}
                      <div className="text-gray-500">ref. {pct(a.margem_ref)}</div>
                    </td>
                    <td className="px-3 py-2 text-gray-600">
                      {a.motivo}
                      {a.status === "erro" && a.detalhes?.erro ? (
                        <div className="text-red-500">{String(a.detalhes.erro)}</div>
                      ) : null}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {a.status === "proposta" && (
                        <>
                          <button
                            type="button"
                            onClick={() => decidir(a.id, "aprovar")}
                            className="mr-1 rounded bg-green-600 px-2 py-1 font-medium text-white"
                          >
                            Aprovar
                          </button>
                          <button
                            type="button"
                            onClick={() => decidir(a.id, "recusar")}
                            className="rounded border border-gray-200 px-2 py-1 text-gray-700"
                          >
                            Recusar
                          </button>
                        </>
                      )}
                      {a.status === "executada" && (
                        <button
                          type="button"
                          onClick={() =>
                            confirm("Tirar este anúncio da promoção?") && decidir(a.id, "desfazer")
                          }
                          className="rounded border border-gray-200 px-2 py-1 text-gray-700"
                        >
                          Desfazer
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <LimitesSkus />

      <details className="text-xs">
        <summary className="cursor-pointer select-none text-gray-500">Histórico de rodadas</summary>
        <ul className="mt-2 space-y-1 text-gray-600">
          {execs.map((e) => (
            <li key={e.id}>
              {quando(e.iniciado_em)} · {e.robo_slug} · {e.origem} · {e.modo}
              {e.erro && <span className="text-red-500"> · {e.erro}</span>}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
