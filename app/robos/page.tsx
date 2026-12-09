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
}

// Faixa de preço por SKU: o robô tenta entrar sempre pelo mínimo e só sobe até o máximo
// (sempre respeitando a margem da Precificação). O Preço ML da Precificação é sempre o
// teto: se o máximo estiver vazio (ou acima do Preço ML), vale o Preço ML.
function LimitesSkus() {
  const [skus, setSkus] = useState<SkuLimite[]>([]);
  const [busca, setBusca] = useState("");
  const [salvando, setSalvando] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    const r = await fetch("/api/robos/limites", { cache: "no-store" });
    if (r.ok) setSkus((await r.json()).skus);
  }, []);
  useEffect(() => {
    carregar();
  }, [carregar]);

  const num = (v: string) => {
    const n = Number(v.replace(/\./g, "").replace(",", "."));
    return v.trim() && n > 0 ? n : null;
  };

  async function salvar(s: SkuLimite, campo: "precoMin" | "precoMax", valor: string) {
    const novo = { ...s, [campo]: num(valor) };
    if (novo[campo] === s[campo]) return;
    setSalvando(s.sku);
    setErro(null);
    const r = await fetch("/api/robos/limites", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sku: s.sku, precoMin: novo.precoMin, precoMax: novo.precoMax }),
    });
    if (!r.ok) setErro(`${s.sku}: ${(await r.json()).error ?? "erro ao salvar"}`);
    await carregar();
    setSalvando(null);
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

  async function usarPrecificado() {
    const alvo = skus.filter((s) => s.precoPrecificacao > 0 && s.precoMin !== s.precoPrecificacao);
    if (!alvo.length) return;
    const sobrescreve = alvo.filter((s) => s.precoMin != null).length;
    if (sobrescreve && !confirm(`Substituir ${sobrescreve} preços já preenchidos pelo preço precificado?`)) return;
    setSalvando("todos");
    setErro(null);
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
            }),
          })
        )
      );
    }
    await carregar();
    setSalvando(null);
  }

  const lista = skus.filter((s) => (s.sku + " " + s.nome).toLowerCase().includes(busca.toLowerCase()));
  const comFaixa = skus.filter((s) => s.precoMin != null || s.precoMax != null).length;
  const fmt = (v: number | null) => (v == null ? "" : v.toFixed(2).replace(".", ","));

  return (
    <section>
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">Faixa de preço por SKU</h2>
          <p className="text-xs text-gray-500">
            <b>Preço ML</b> é o preço de venda ao vivo (promoção, se houver). O <b>Preço precificado</b> é o da aba Precificação e é o teto: o robô nunca entra acima dele.
            Em <b>Preço a anunciar</b> vai o preço que você quer na promoção: o robô tenta entrar por ele e só sobe se a margem do painel não fechar, até o
            Preço precificado. {comFaixa} de {skus.length} com faixa própria.
          </p>
        </div>
        <input
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          placeholder="Buscar SKU"
          className="rounded-md border border-gray-200 bg-white px-2 py-1 text-xs text-gray-900"
        />
      </div>
      {erro && <p className="mb-2 text-xs text-red-500">{erro}</p>}
      <div className="max-h-[480px] overflow-auto rounded-lg border border-gray-200 bg-white">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-white text-gray-500">
            <tr>
              <th className="px-3 py-2">SKU</th>
              <th className="px-3 py-2 text-right">Preço ML</th>
              <th className="px-3 py-2 text-right">Margem</th>
              <th className="px-3 py-2 text-right">Margem pior cenário</th>
              <th className="px-3 py-2 text-right">
                Preço a anunciar
                <button
                  type="button"
                  disabled={salvando != null}
                  onClick={usarPrecificado}
                  className="ml-2 rounded border border-gray-200 px-2 py-0.5 text-[10px] font-medium text-gray-700 disabled:opacity-50"
                >
                  {salvando === "todos" ? "Preenchendo..." : "Usar preço precificado"}
                </button>
              </th>
              <th className="px-3 py-2 text-right">Preço precificado</th>
            </tr>
          </thead>
          <tbody>
            {lista.map((s) => (
              <tr key={s.sku} className="border-t border-gray-200">
                <td className="px-3 py-1.5 text-gray-900">
                  {s.sku}
                  {salvando === s.sku && <span className="ml-2 text-yellow-500">salvando…</span>}
                </td>
                <td className="valor-sensivel px-3 py-1.5 text-right text-gray-700">{brl(s.precoML)}</td>
                <td className="valor-sensivel px-3 py-1.5 text-right text-gray-700">{pct(s.margemPct)}</td>
                <td className="valor-sensivel px-3 py-1.5 text-right text-red-500">{pct(s.margemPiorPct)}</td>
                {(["precoMin", "precoPrecificacao"] as const).map((c) => c === "precoPrecificacao" ? (
                  <td key={c} className="valor-sensivel px-3 py-1.5 text-right text-gray-700">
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
                ) : (
                  <td key={c} className="px-3 py-1 text-right">
                    <input
                      key={`${s.sku}-${c}-${s[c] ?? ""}`}
                      defaultValue={fmt(s[c])}
                      inputMode="decimal"
                      placeholder="—"
                      onBlur={(e) => salvar(s, c, e.target.value)}
                      className="valor-sensivel w-24 rounded border border-gray-200 bg-transparent px-2 py-1 text-right text-gray-900"
                    />
                  </td>
                ))}
              </tr>
            ))}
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

  const carregar = useCallback(async () => {
    const r = await fetch("/api/robos", { cache: "no-store" });
    if (!r.ok) return;
    const j = await r.json();
    setRobos(j.robos);
    setAcoes(j.acoes);
    setExecs(j.execucoes);
    setCarregando(false);
  }, []);

  useEffect(() => {
    carregar();
  }, [carregar]);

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
      const r = await fetch("/api/robos/promocoes-ml/executar", { method: "POST" });
      const j = await r.json();
      if (!r.ok) setMsg(j.error ?? "Erro ao rodar");
      else
        setMsg(
          `Rodou: ${j.candidatosLidos} candidatos em ${j.promocoesLidas} promoções · ${j.propostas} propostas · ${j.executadas} executadas · ${j.erros} erros${j.parcial ? " (parcial)" : ""}`
        );
    } finally {
      setRodando(false);
      carregar();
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
              Trava de margem: <b className="text-gray-800">{String(r.config.trava_pp ?? 4)} p.p.</b> abaixo da margem do
              Preço ML · Piso: <b className="text-gray-800">{String(r.config.piso_margem_pct ?? 0)}%</b> · Máx.{" "}
              <b className="text-gray-800">{String(r.config.max_acoes_por_execucao ?? 40)}</b> ações por rodada
            </p>
            {msg && <p className="mt-2 text-xs text-yellow-500">{msg}</p>}
          </section>
        );
      })}

      <section>
        <h2 className="mb-2 text-sm font-semibold text-gray-900">Ações</h2>
        {acoes.length === 0 ? (
          <p className="text-xs text-gray-500">Nenhuma ação ainda. Clique em “Rodar agora” para o primeiro diagnóstico.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead className="text-gray-500">
                <tr>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Anúncio / SKU</th>
                  <th className="px-3 py-2">Promoção</th>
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
                    </td>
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
