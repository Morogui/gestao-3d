"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

// Aba Devolucoes: registro de cada devolucao, acao tomada, reclamacao aberta,
// reembolso e custo real. Percentual = devolucoes do mes / pedidos do mes
// (pedidos_cache, sem cancelados). TikTok ainda nao entra na base de pedidos.

type Dev = {
  id: number;
  data_recebimento: string;
  plataforma: string;
  conta: string | null;
  pedido_id: string | null;
  sku: string | null;
  produto: string | null;
  qtd: number;
  motivo: string | null;
  estado: string | null;
  acao: string;
  placa_id: number | null;
  pecas_estoque: number;
  estoque_aplicado: number;
  placas_estoque?: { placaId: number; pecas: number }[];
  reclamacao: string;
  reclamacao_numero: string | null;
  reembolso: number | string;
  frete_devolucao: number | string;
  produto_perdido: number | string;
  ressarcimento: number | string;
  valor_pedido: number | string;
  observacao: string | null;
};

type PlatResumo = { devolucoes: number; pedidos: number; pct: number | null; custo: number };
type Resposta = {
  mes: string;
  devolucoes: Dev[];
  resumo: {
    total: number;
    pctTotal: number | null;
    pedidosBase: number;
    porPlataforma: Record<string, PlatResumo>;
    custoLiquido: number;
    reembolsado: number;
    reclamacoesAbertas: number;
    topSkus: { sku: string; n: number; custo: number }[];
    motivos: [string, number][];
  };
};
type Placa = { id: number; nome: string; descontinuada?: boolean };
// placa que volta ao estoque: porUnidade = pecas dessa placa em 1 unidade vendida (0 = lancada a mao)
type LinhaPlaca = { placaId: number; nome: string; porUnidade: number; pecas: string };
type ItemPedido = { titulo: string; sku: string; qtd: number; placas: { placaId: number; nome: string; porUnidade: number }[] };

const PLAT: Record<string, string> = { ml: "Mercado Livre", shopee: "Shopee", tiktok: "TikTok Shop" };
const ACAO: Record<string, string> = {
  aguardando: "Aguardando análise",
  volta_estoque: "Volta ao estoque",
  descarte: "Descarte",
  retrabalho: "Retrabalho",
};
const RECL: Record<string, string> = {
  nenhuma: "Sem reclamação",
  aberta: "Aberta",
  ganha: "Ganha (a favor)",
  perdida: "Perdida",
  encerrada: "Encerrada",
};
const MOTIVOS = [
  "Arrependimento",
  "Produto com defeito",
  "Produto diferente do anúncio",
  "Avaria no transporte",
  "Não retirado / não recebido",
  "Cor ou modelo errado",
  "Outro",
];
const ESTADOS = ["Perfeito (lacrado)", "Bom (usado)", "Danificado", "Incompleto"];

const brl = (v: number | string) =>
  Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const pct = (v: number | null) => (v === null ? "—" : v.toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + "%");

function hoje() {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
}

const VAZIO = {
  data_recebimento: hoje(),
  plataforma: "ml",
  conta: "",
  pedido_id: "",
  sku: "",
  produto: "",
  qtd: "1",
  motivo: "Arrependimento",
  estado: "Perfeito (lacrado)",
  acao: "aguardando",
  reclamacao: "nenhuma",
  reclamacao_numero: "",
  reembolso: "0",
  frete_devolucao: "0",
  produto_perdido: "0",
  ressarcimento: "0",
  valor_pedido: "0",
  observacao: "",
};
type Form = typeof VAZIO;

const card: React.CSSProperties = {
  border: "1px solid rgba(128,128,128,0.35)",
  borderRadius: 12,
  padding: "12px 14px",
  background: "rgba(128,128,128,0.08)",
};
const campo: React.CSSProperties = {
  width: "100%",
  padding: "7px 9px",
  borderRadius: 8,
  border: "1px solid rgba(128,128,128,0.45)",
  background: "transparent",
  color: "inherit",
  fontSize: 14,
};
const rotulo: React.CSSProperties = { fontSize: 12, opacity: 0.75, marginBottom: 3, display: "block" };
const botao: React.CSSProperties = {
  padding: "8px 14px",
  borderRadius: 8,
  border: "1px solid rgba(128,128,128,0.55)",
  background: "transparent",
  color: "inherit",
  cursor: "pointer",
  fontSize: 14,
};

export default function DevolucoesPage() {
  const [mes, setMes] = useState(hoje().slice(0, 7));
  const [dados, setDados] = useState<Resposta | null>(null);
  const [placas, setPlacas] = useState<Placa[]>([]);
  const [form, setForm] = useState<Form>(VAZIO);
  const [editId, setEditId] = useState<number | null>(null);
  const [aberto, setAberto] = useState(false);
  const [msg, setMsg] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [linhas, setLinhas] = useState<LinhaPlaca[]>([]);
  const [itensPedido, setItensPedido] = useState<ItemPedido[]>([]);
  const [itemSel, setItemSel] = useState(0);
  const [qtdVendida, setQtdVendida] = useState<number | null>(null);

  const carregar = useCallback(async () => {
    const r = await fetch(`/api/devolucoes?mes=${mes}`, { cache: "no-store" });
    if (r.ok) setDados(await r.json());
  }, [mes]);

  useEffect(() => {
    carregar();
  }, [carregar]);

  useEffect(() => {
    fetch("/api/placas")
      .then((r) => r.json())
      .then((p) => {
        const l: Placa[] = Array.isArray(p) ? p : p.placas || [];
        setPlacas(l.filter((x) => !x.descontinuada).sort((a, b) => a.nome.localeCompare(b.nome)));
      })
      .catch(() => {});
  }, []);

  const set = (k: keyof Form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  async function buscarPedido() {
    const n = form.pedido_id.trim();
    if (n.length < 5) return setMsg("Digite o número do pedido para buscar.");
    const r = await fetch(`/api/devolucoes/pedido?numero=${encodeURIComponent(n)}`);
    const j = await r.json();
    if (!j.achou) return setMsg("Pedido não encontrado na base do 7x7. Preencha à mão.");
    const lista: ItemPedido[] = Array.isArray(j.itens) ? j.itens : [];
    setItensPedido(lista);
    setItemSel(0);
    setForm((f) => ({
      ...f,
      plataforma: j.plataforma || f.plataforma,
      conta: j.conta || f.conta,
      valor_pedido: String(j.total || 0),
    }));
    if (lista[0]) aplicarItem(lista[0]);
    const semPlaca = lista.filter((x) => x.placas.length === 0).length;
    setMsg(
      `Pedido encontrado (${lista.length} item). ` +
        (semPlaca ? "Algum item não tem placa vinculada: escolha a placa à mão." : "As placas saíram do SKU da venda; ajuste a quantidade se devolveu menos.")
    );
  }

  // Preenche produto/SKU e as placas do item da venda. A quantidade devolvida
  // comeca igual a vendida e pode ser reduzida (as pecas acompanham).
  function aplicarItem(it: ItemPedido) {
    setQtdVendida(it.qtd);
    setForm((f) => ({ ...f, produto: it.titulo || f.produto, sku: it.sku || f.sku, qtd: String(it.qtd || 1) }));
    setLinhas(
      it.placas.map((p) => ({ placaId: p.placaId, nome: p.nome, porUnidade: p.porUnidade, pecas: String(p.porUnidade * (it.qtd || 1)) }))
    );
  }

  function mudarQtd(v: string) {
    set("qtd", v);
    const q = Math.max(0, Math.round(Number(v) || 0));
    setLinhas((ls) => ls.map((l) => (l.porUnidade > 0 ? { ...l, pecas: String(l.porUnidade * q) } : l)));
  }

  function adicionarPlaca(id: string) {
    const p = placas.find((x) => String(x.id) === id);
    if (!p || linhas.some((l) => l.placaId === p.id)) return;
    setLinhas((ls) => [...ls, { placaId: p.id, nome: p.nome, porUnidade: 0, pecas: String(Math.max(1, Math.round(Number(form.qtd) || 1))) }]);
  }

  async function salvar() {
    setSalvando(true);
    setMsg("");
    const url = editId ? `/api/devolucoes/${editId}` : "/api/devolucoes";
    const r = await fetch(url, {
      method: editId ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...form,
        placas_estoque: linhas.map((l) => ({ placaId: l.placaId, pecas: Math.max(0, Math.round(Number(l.pecas) || 0)) })),
      }),
    });
    setSalvando(false);
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      return setMsg(j.error || "Não consegui salvar.");
    }
    setMsg(editId ? "Devolução atualizada." : "Devolução registrada.");
    setForm({ ...VAZIO, data_recebimento: hoje() });
    setLinhas([]);
    setItensPedido([]);
    setQtdVendida(null);
    setEditId(null);
    setAberto(false);
    carregar();
  }

  function editar(d: Dev) {
    setEditId(d.id);
    setAberto(true);
    setForm({
      data_recebimento: String(d.data_recebimento).slice(0, 10),
      plataforma: d.plataforma,
      conta: d.conta || "",
      pedido_id: d.pedido_id || "",
      sku: d.sku || "",
      produto: d.produto || "",
      qtd: String(d.qtd),
      motivo: d.motivo || "Outro",
      estado: d.estado || "Perfeito (lacrado)",
      acao: d.acao,
      reclamacao: d.reclamacao,
      reclamacao_numero: d.reclamacao_numero || "",
      reembolso: String(d.reembolso),
      frete_devolucao: String(d.frete_devolucao),
      produto_perdido: String(d.produto_perdido),
      ressarcimento: String(d.ressarcimento),
      valor_pedido: String(d.valor_pedido),
      observacao: d.observacao || "",
    });
    setItensPedido([]);
    setQtdVendida(null);
    const antigas = Array.isArray(d.placas_estoque) && d.placas_estoque.length
      ? d.placas_estoque
      : d.placa_id && d.pecas_estoque > 0
        ? [{ placaId: d.placa_id, pecas: d.pecas_estoque }]
        : [];
    setLinhas(
      antigas.map((x) => ({
        placaId: x.placaId,
        nome: placas.find((p) => p.id === x.placaId)?.nome || `Placa ${x.placaId}`,
        porUnidade: 0,
        pecas: String(x.pecas),
      }))
    );
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function excluir(d: Dev) {
    const aviso = d.estoque_aplicado > 0 ? " As peças que ela devolveu ao estoque serão retiradas de novo." : "";
    if (!window.confirm(`Excluir a devolução do pedido ${d.pedido_id || d.id}?${aviso}`)) return;
    await fetch(`/api/devolucoes/${d.id}`, { method: "DELETE" });
    carregar();
  }

  const custoForm = useMemo(
    () =>
      Number(form.reembolso) + Number(form.frete_devolucao) + Number(form.produto_perdido) - Number(form.ressarcimento),
    [form]
  );

  const r = dados?.resumo;

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", justifyContent: "space-between" }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, margin: 0 }}>Devoluções</h1>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input type="month" value={mes === "todos" ? "" : mes} onChange={(e) => e.target.value && setMes(e.target.value)} style={{ ...campo, width: 160 }} />
          <button style={botao} onClick={() => setMes("todos")}>Todos os meses</button>
          <button
            style={{ ...botao, fontWeight: 600 }}
            onClick={() => {
              setEditId(null);
              setForm({ ...VAZIO, data_recebimento: hoje() });
              setLinhas([]);
              setItensPedido([]);
              setQtdVendida(null);
              setAberto(!aberto);
            }}
          >
            {aberto ? "Fechar" : "+ Registrar devolução"}
          </button>
        </div>
      </div>

      {msg && <div style={{ ...card, fontSize: 14 }}>{msg}</div>}

      {r && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10 }}>
          <div style={card}>
            <div style={rotulo}>Devoluções no período</div>
            <div style={{ fontSize: 24, fontWeight: 700 }}>{r.total}</div>
          </div>
          <div style={card}>
            <div style={rotulo}>% de devolução (total)</div>
            <div style={{ fontSize: 24, fontWeight: 700 }}>{pct(r.pctTotal)}</div>
            <div style={{ fontSize: 12, opacity: 0.7 }}>base: {r.pedidosBase} pedidos (ML + Shopee)</div>
          </div>
          {["ml", "shopee", "tiktok"].map((p) => {
            const x = r.porPlataforma[p];
            return (
              <div style={card} key={p}>
                <div style={rotulo}>% {PLAT[p]}</div>
                <div style={{ fontSize: 24, fontWeight: 700 }}>{pct(x.pct)}</div>
                <div style={{ fontSize: 12, opacity: 0.7 }}>
                  {x.devolucoes} dev.{x.pedidos > 0 ? ` / ${x.pedidos} pedidos` : " (sem base de pedidos)"}
                </div>
              </div>
            );
          })}
          <div style={card}>
            <div style={rotulo}>Custo líquido das devoluções</div>
            <div style={{ fontSize: 24, fontWeight: 700 }}>{brl(r.custoLiquido)}</div>
            <div style={{ fontSize: 12, opacity: 0.7 }}>reembolsado: {brl(r.reembolsado)}</div>
          </div>
          <div style={card}>
            <div style={rotulo}>Reclamações abertas (agora)</div>
            <div style={{ fontSize: 24, fontWeight: 700 }}>{r.reclamacoesAbertas}</div>
          </div>
        </div>
      )}

      {aberto && (
        <div style={{ ...card, display: "grid", gap: 12 }}>
          <div style={{ fontWeight: 600 }}>{editId ? `Editando devolução #${editId}` : "Nova devolução"}</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10 }}>
            <div>
              <label style={rotulo}>Nº do pedido</label>
              <div style={{ display: "flex", gap: 6 }}>
                <input style={campo} value={form.pedido_id} onChange={(e) => set("pedido_id", e.target.value)} />
                <button style={botao} onClick={buscarPedido} type="button">Buscar</button>
              </div>
            </div>
            <div>
              <label style={rotulo}>Plataforma</label>
              <select style={campo} value={form.plataforma} onChange={(e) => set("plataforma", e.target.value)}>
                {Object.entries(PLAT).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </div>
            <div>
              <label style={rotulo}>Conta</label>
              <input style={campo} value={form.conta} onChange={(e) => set("conta", e.target.value)} placeholder="MOROLAR, Macan Home..." />
            </div>
            <div>
              <label style={rotulo}>Data que recebeu</label>
              <input type="date" style={campo} value={form.data_recebimento} onChange={(e) => set("data_recebimento", e.target.value)} />
            </div>
            <div>
              <label style={rotulo}>SKU</label>
              <input style={campo} value={form.sku} onChange={(e) => set("sku", e.target.value)} />
            </div>
            <div>
              <label style={rotulo}>Produto</label>
              <input style={campo} value={form.produto} onChange={(e) => set("produto", e.target.value)} />
            </div>
            <div>
              <label style={rotulo}>Quantidade devolvida{qtdVendida ? ` (venda: ${qtdVendida})` : ""}</label>
              <input type="number" min={1} style={campo} value={form.qtd} onChange={(e) => mudarQtd(e.target.value)} />
            </div>
            <div>
              <label style={rotulo}>Motivo</label>
              <select style={campo} value={form.motivo} onChange={(e) => set("motivo", e.target.value)}>
                {MOTIVOS.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </div>
            <div>
              <label style={rotulo}>Como chegou</label>
              <select style={campo} value={form.estado} onChange={(e) => set("estado", e.target.value)}>
                {ESTADOS.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </div>
            <div>
              <label style={rotulo}>Ação tomada</label>
              <select style={campo} value={form.acao} onChange={(e) => set("acao", e.target.value)}>
                {Object.entries(ACAO).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </div>
            {itensPedido.length > 1 && (
              <div style={{ gridColumn: "1 / -1" }}>
                <label style={rotulo}>Item do pedido que foi devolvido</label>
                <select
                  style={campo}
                  value={itemSel}
                  onChange={(e) => {
                    const i = Number(e.target.value);
                    setItemSel(i);
                    aplicarItem(itensPedido[i]);
                  }}
                >
                  {itensPedido.map((it, i) => (
                    <option key={i} value={i}>{`${it.titulo} (x${it.qtd})`}</option>
                  ))}
                </select>
              </div>
            )}
            {form.acao === "volta_estoque" && (
              <div style={{ gridColumn: "1 / -1" }}>
                <label style={rotulo}>
                  Peças que voltam ao estoque (saem do SKU da venda; edite se voltou menos)
                </label>
                <div style={{ display: "grid", gap: 6 }}>
                  {linhas.length === 0 && (
                    <div style={{ opacity: 0.7, fontSize: 13 }}>
                      Nenhuma placa ainda. Busque o pedido ou adicione a placa abaixo.
                    </div>
                  )}
                  {linhas.map((l) => (
                    <div key={l.placaId} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      <div style={{ flex: 1 }}>{l.nome}</div>
                      <input
                        type="number"
                        min={0}
                        style={{ ...campo, width: 100 }}
                        value={l.pecas}
                        onChange={(e) =>
                          setLinhas((ls) => ls.map((x) => (x.placaId === l.placaId ? { ...x, pecas: e.target.value } : x)))
                        }
                      />
                      <button
                        style={botao}
                        onClick={() => setLinhas((ls) => ls.filter((x) => x.placaId !== l.placaId))}
                        title="Tirar esta placa"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                  <select style={campo} value="" onChange={(e) => adicionarPlaca(e.target.value)}>
                    <option value="">+ Adicionar outra placa…</option>
                    {placas
                      .filter((p) => !linhas.some((l) => l.placaId === p.id))
                      .map((p) => (
                        <option key={p.id} value={p.id}>{p.nome}</option>
                      ))}
                  </select>
                </div>
              </div>
            )}
          </div>

          <div style={{ fontWeight: 600, marginTop: 4 }}>Reclamação e custo</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10 }}>
            <div>
              <label style={rotulo}>Reclamação / chamado</label>
              <select style={campo} value={form.reclamacao} onChange={(e) => set("reclamacao", e.target.value)}>
                {Object.entries(RECL).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </div>
            <div>
              <label style={rotulo}>Nº do chamado</label>
              <input style={campo} value={form.reclamacao_numero} onChange={(e) => set("reclamacao_numero", e.target.value)} />
            </div>
            <div>
              <label style={rotulo}>Valor do pedido (R$)</label>
              <input type="number" step="0.01" style={campo} value={form.valor_pedido} onChange={(e) => set("valor_pedido", e.target.value)} />
            </div>
            <div>
              <label style={rotulo}>Reembolso ao cliente (R$)</label>
              <input type="number" step="0.01" style={campo} value={form.reembolso} onChange={(e) => set("reembolso", e.target.value)} />
            </div>
            <div>
              <label style={rotulo}>Frete de devolução (R$)</label>
              <input type="number" step="0.01" style={campo} value={form.frete_devolucao} onChange={(e) => set("frete_devolucao", e.target.value)} />
            </div>
            <div>
              <label style={rotulo}>Produto perdido, custo (R$)</label>
              <input type="number" step="0.01" style={campo} value={form.produto_perdido} onChange={(e) => set("produto_perdido", e.target.value)} />
            </div>
            <div>
              <label style={rotulo}>Ressarcido pela plataforma (R$)</label>
              <input type="number" step="0.01" style={campo} value={form.ressarcimento} onChange={(e) => set("ressarcimento", e.target.value)} />
            </div>
            <div>
              <label style={rotulo}>Custo líquido desta devolução</label>
              <div style={{ ...campo, fontWeight: 700 }}>{brl(custoForm)}</div>
            </div>
          </div>
          <div>
            <label style={rotulo}>Observação</label>
            <textarea style={{ ...campo, minHeight: 56 }} value={form.observacao} onChange={(e) => set("observacao", e.target.value)} />
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button style={{ ...botao, fontWeight: 700 }} onClick={salvar} disabled={salvando}>
              {salvando ? "Salvando…" : editId ? "Salvar alterações" : "Registrar devolução"}
            </button>
            <button
              style={botao}
              onClick={() => {
                setAberto(false);
                setEditId(null);
                setLinhas([]);
                setItensPedido([]);
                setQtdVendida(null);
              }}
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      <div style={{ ...card, overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: "left", opacity: 0.8 }}>
              {["Data", "Pedido", "Plataforma", "Produto / SKU", "Qtd", "Motivo", "Chegou", "Ação", "Reclamação", "Custo líquido", ""].map((h) => (
                <th key={h} style={{ padding: "6px 8px", whiteSpace: "nowrap" }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(dados?.devolucoes || []).map((d) => {
              const c = Number(d.reembolso) + Number(d.frete_devolucao) + Number(d.produto_perdido) - Number(d.ressarcimento);
              return (
                <tr key={d.id} style={{ borderTop: "1px solid rgba(128,128,128,0.25)" }}>
                  <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }}>{String(d.data_recebimento).slice(0, 10).split("-").reverse().join("/")}</td>
                  <td style={{ padding: "6px 8px" }}>{d.pedido_id || "—"}</td>
                  <td style={{ padding: "6px 8px" }}>{PLAT[d.plataforma] || d.plataforma}{d.conta ? ` · ${d.conta}` : ""}</td>
                  <td style={{ padding: "6px 8px", maxWidth: 280 }}>
                    <div>{d.produto || "—"}</div>
                    <div style={{ opacity: 0.65 }}>{d.sku || ""}</div>
                  </td>
                  <td style={{ padding: "6px 8px" }}>{d.qtd}</td>
                  <td style={{ padding: "6px 8px" }}>{d.motivo || "—"}</td>
                  <td style={{ padding: "6px 8px" }}>{d.estado || "—"}</td>
                  <td style={{ padding: "6px 8px" }}>
                    {ACAO[d.acao] || d.acao}
                    {d.estoque_aplicado > 0 ? ` (+${d.estoque_aplicado})` : ""}
                  </td>
                  <td style={{ padding: "6px 8px" }}>
                    {RECL[d.reclamacao] || d.reclamacao}
                    {d.reclamacao_numero ? ` · ${d.reclamacao_numero}` : ""}
                  </td>
                  <td style={{ padding: "6px 8px", whiteSpace: "nowrap", fontWeight: 600 }}>{brl(c)}</td>
                  <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }}>
                    <button style={{ ...botao, padding: "3px 9px", fontSize: 12 }} onClick={() => editar(d)}>Editar</button>{" "}
                    <button style={{ ...botao, padding: "3px 9px", fontSize: 12 }} onClick={() => excluir(d)}>Excluir</button>
                  </td>
                </tr>
              );
            })}
            {dados && dados.devolucoes.length === 0 && (
              <tr>
                <td colSpan={11} style={{ padding: 16, textAlign: "center", opacity: 0.7 }}>
                  Nenhuma devolução registrada neste período.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {r && (r.topSkus.length > 0 || r.motivos.length > 0) && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 10 }}>
          <div style={card}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Quem mais devolve</div>
            {r.topSkus.map((s) => (
              <div key={s.sku} style={{ display: "flex", justifyContent: "space-between", fontSize: 13, padding: "2px 0" }}>
                <span>{s.sku}</span>
                <span>{s.n} dev. · {brl(s.custo)}</span>
              </div>
            ))}
          </div>
          <div style={card}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Motivos</div>
            {r.motivos.map(([m, n]) => (
              <div key={m} style={{ display: "flex", justifyContent: "space-between", fontSize: 13, padding: "2px 0" }}>
                <span>{m}</span>
                <span>{n}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
