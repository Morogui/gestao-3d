"use client";

import { useEffect, useMemo, useState } from "react";
import {
  calcularCusto,
  DEFAULT_PARAMS,
  formatBRL,
  GlobalParams,
  PlacaComponenteInput,
  ProdutoInput,
} from "@/lib/custo";
import {
  atualizarProduto,
  criarProduto,
  excluirProduto,
  loadParams,
  loadProdutos,
  saveParams,
} from "@/lib/storage";
import ProdutosTable from "./ProdutosTable";

function normalizarBusca(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(new RegExp("[\\u0300-\\u036f]", "g"), "");
}

function palavrasSignificativas(s: string): string[] {
  return normalizarBusca(s)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
}

// Pedido do Guilherme em 2026-08-18: avisar quando o SKU digitado no
// Custo parece divergir do SKU real usado nas vendas (ex: "REGUA BOLO
// 5X10" cadastrado, mas a venda real usa "REGUA 5X10") — nesses casos
// o vinculo automatico cria a placa, mas a venda continua aparecendo
// como nao identificada na Producao porque o SKU nao bate exatamente.
function acharDivergenciaSku(
  produto: Pick<ProdutoInput, "nome" | "sku">,
  vendasNaoIdentificadas: { titulo: string; sku: string }[]
): { titulo: string; sku: string } | null {
  const skuProduto = normalizarBusca(produto.sku || produto.nome);
  const palavrasProduto = palavrasSignificativas(produto.nome);
  if (palavrasProduto.length === 0) return null;
  for (const venda of vendasNaoIdentificadas) {
    const skuVenda = normalizarBusca(venda.sku || "");
    if (!skuVenda || skuVenda === skuProduto) continue;
    const palavrasVenda = palavrasSignificativas(`${venda.titulo} ${venda.sku}`);
    const overlap = palavrasProduto.filter((w) => palavrasVenda.includes(w)).length;
    if (overlap >= 2) return venda;
  }
  return null;
}

function novaPlacaAdicional(): PlacaComponenteInput {
  return {
    nome: "",
    pesoPlacaG: 0,
    tempoPlacaH: 0,
    pecasNaPlaca: 1,
    pecasNaPlacaA2l: null,
    pesoPlacaA2lG: null,
    tempoPlacaA2lH: null,
    pecasPorUnidade: 1,
  };
}

const EMPTY_FORM: Omit<ProdutoInput, "id"> = {
  nome: "",
  sku: "",
  nomePlaca: null,
  pesoPlacaG: 0,
  tempoPlacaH: 0,
  pecasNaPlaca: 1,
  pecasNaPlacaA2l: null,
  pesoPlacaA2lG: null,
  tempoPlacaA2lH: null,
  pecasPorUnidade: 1,
  placasAdicionais: [],
};

export default function CustoCalculator() {
  const [params, setParams] = useState<GlobalParams>(DEFAULT_PARAMS);
  const [produtos, setProdutos] = useState<ProdutoInput[]>([]);
  const [form, setForm] = useState<Omit<ProdutoInput, "id">>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [salvandoParams, setSalvandoParams] = useState(false);
  const [paramsSalvos, setParamsSalvos] = useState(true);
  // Busca de produtos cadastrados — pedido do Guilherme em 2026-08-04,
  // olhando a tabela crescer (46+ produtos): "Deve ter um campo para
  // buscar os produtos cadastrados". Filtra por nome OU SKU, sem
  // acento/maiúscula (mesmo padrão de normalização usado em
  // lib/demanda.ts) pra achar mesmo digitando diferente do cadastro.
  const [busca, setBusca] = useState("");
  // Impressora cujos dados (peso, tempo, peças) estão sendo editados no
  // formulário. A1 e A2L ficam em abas separadas pra não misturar.
  const [impressoraForm, setImpressoraForm] = useState<"A1" | "A2L">("A1");
  const [naoIdentificados, setNaoIdentificados] = useState<
    { titulo: string; sku: string }[]
  >([]);

  // Carrega dados salvos do banco assim que o componente monta
  useEffect(() => {
    (async () => {
      const [paramsCarregados, produtosCarregados] = await Promise.all([
        loadParams(),
        loadProdutos(),
      ]);
      setParams(paramsCarregados);
      setProdutos(produtosCarregados);
      setLoading(false);
    })();
    (async () => {
      try {
        const res = await fetch("/api/producao/demanda");
        if (!res.ok) return;
        const data = await res.json();
        const amostras: { titulo: string; sku: string }[] = [
          ...(data?.naoIdentificado?.amostras ?? []),
          ...(data?.naoIdentificadoSemana?.amostras ?? []),
        ];
        const vistos = new Set<string>();
        const unicas = amostras.filter((a) => {
          const chave = `${a.titulo}__${a.sku}`;
          if (vistos.has(chave)) return false;
          vistos.add(chave);
          return true;
        });
        setNaoIdentificados(unicas);
      } catch {
        // silencioso — e so um alerta visual, nao deve travar a tela
      }
    })();
  }, []);

  const preview = useMemo(() => calcularCusto(form, params), [form, params]);

  // Extensão de 2026-09-18: custo total do produto já montado, somando
  // a placa principal + todas as placas adicionais, cada uma pesada
  // pela quantidade que ela realmente entra em 1 unidade do produto
  // final. Só aparece quando existe pelo menos 1 placa adicional.
  const custoTotalMontado = useMemo(() => {
    const principal = preview.custoUnitario * (form.pecasPorUnidade || 1);
    const adicionais = (form.placasAdicionais ?? []).reduce((soma, componente) => {
      const custoComponente = calcularCusto(componente, params).custoUnitario;
      return soma + custoComponente * (componente.pecasPorUnidade || 1);
    }, 0);
    return principal + adicionais;
  }, [preview, form.placasAdicionais, form.pecasPorUnidade, params]);

  const produtosFiltrados = useMemo(() => {
    const alvo = normalizarBusca(busca);
    if (!alvo) return produtos;
    return produtos.filter(
      (p) =>
        normalizarBusca(p.nome).includes(alvo) ||
        normalizarBusca(p.sku ?? "").includes(alvo)
    );
  }, [produtos, busca]);

  const divergencias = useMemo(() => {
    const mapa: Record<string, { titulo: string; sku: string }> = {};
    if (naoIdentificados.length === 0) return mapa;
    for (const produto of produtos) {
      const achado = acharDivergenciaSku(produto, naoIdentificados);
      if (achado) mapa[produto.id] = achado;
    }
    return mapa;
  }, [produtos, naoIdentificados]);

  function updateForm<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function updateParam<K extends keyof GlobalParams>(key: K, value: number) {
    setParams((prev) => ({ ...prev, [key]: value }));
    setParamsSalvos(false);
  }

  function addPlacaAdicional() {
    setForm((prev) => ({
      ...prev,
      placasAdicionais: [...(prev.placasAdicionais ?? []), novaPlacaAdicional()],
    }));
  }

  function updatePlacaAdicional(index: number, patch: Partial<PlacaComponenteInput>) {
    setForm((prev) => ({
      ...prev,
      placasAdicionais: (prev.placasAdicionais ?? []).map((p, i) =>
        i === index ? { ...p, ...patch } : p
      ),
    }));
  }

  function removePlacaAdicional(index: number) {
    setForm((prev) => ({
      ...prev,
      placasAdicionais: (prev.placasAdicionais ?? []).filter((_, i) => i !== index),
    }));
  }

  async function handleSalvarParams() {
    setSalvandoParams(true);
    try {
      const salvos = await saveParams(params);
      setParams(salvos);
      setParamsSalvos(true);
    } finally {
      setSalvandoParams(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.nome.trim()) return;

    if (editingId) {
      const atualizado = await atualizarProduto({ ...form, id: editingId });
      setProdutos((prev) => prev.map((p) => (p.id === editingId ? atualizado : p)));
    } else {
      const criado = await criarProduto(form);
      setProdutos((prev) =>
        [...prev, criado].sort((a, b) => a.nome.localeCompare(b.nome))
      );
    }
    setForm(EMPTY_FORM);
    setEditingId(null);
  }

  function handleEdit(produto: ProdutoInput) {
    const { id, ...rest } = produto;
    setForm({ ...EMPTY_FORM, ...rest });
    setEditingId(id);
  }

  async function handleDelete(id: string) {
    setProdutos((prev) => prev.filter((p) => p.id !== id));
    if (editingId === id) {
      setForm(EMPTY_FORM);
      setEditingId(null);
    }
    await excluirProduto(id);
  }

  function handleCancelEdit() {
    setForm(EMPTY_FORM);
    setEditingId(null);
  }

  // Pedido do Guilherme em 2026-09-18: "STAM-01 eu acabei de adicionar
  // uma nova variação de cor STAM-01 Vermelho. A placa do STAM-01 Bege
  // é a mesma que usa para o vermelho, só temos uma variação de cor,
  // preciso ter isso fácil quando eu criar uma cor de um produto que já
  // tem a placa cadastrada e ele conseguir puxar certinho." — em vez de
  // recadastrar peso/tempo/peças do zero pra cada variação de cor, isso
  // só adiciona o SKU novo à MESMA placa (principal + adicionais) que o
  // produto já tem, reaproveitando o cadastro por completo. É
  // literalmente um "editar produto, acrescentar SKU, salvar" — só que
  // em 1 clique + 1 SKU digitado.
  async function handleNovaCor(produto: ProdutoInput) {
    const novoSku = window.prompt(
      `Nova cor/variação de "${produto.nome}" — mesma placa "${
        produto.nomePlaca || produto.nome
      }".\n\nDigite o SKU da nova cor (ex: STAM-01 VERMELHO):`
    );
    if (!novoSku || !novoSku.trim()) return;
    const skuAtual = produto.sku ? produto.sku.trim() : "";
    const skuAtualizado = skuAtual
      ? `${skuAtual}, ${novoSku.trim()}`
      : novoSku.trim();
    const atualizado = await atualizarProduto({ ...produto, sku: skuAtualizado });
    setProdutos((prev) => prev.map((p) => (p.id === produto.id ? atualizado : p)));
  }

  if (loading) {
    return (
      <div className="rounded-lg border border-dashed border-gray-300 bg-white p-8 text-center text-gray-500">
        Carregando produtos...
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Parâmetros globais */}
      <section className="rounded-lg border border-gray-200 bg-white p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-gray-900">
            Parâmetros de custo
          </h2>
          <div className="flex items-center gap-2">
            {paramsSalvos ? (
              <span className="text-xs text-gray-400">Salvo</span>
            ) : (
              <span className="text-xs text-amber-600">Alterações não salvas</span>
            )}
            <button
              type="button"
              onClick={handleSalvarParams}
              disabled={salvandoParams || paramsSalvos}
              className="rounded-md bg-gray-900 px-3 py-1 text-xs font-medium text-white hover:bg-gray-700 disabled:opacity-40"
            >
              {salvandoParams ? "Salvando..." : "Salvar parâmetros"}
            </button>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div className="block">
            <span className="mb-1 flex items-center gap-1 text-xs font-medium text-gray-600">
              Filamento (R$/kg)
              <span className="rounded-full bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-600">
                Automatico
              </span>
            </span>
            <div className="w-full rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700">
              {params.precoFilamentoKg.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
            <span className="mt-1 block text-[11px] text-gray-400">
              Media do mes (compras de filamento chegadas) - nao editavel
            </span>
          </div>
          <NumberField
            label="Energia (R$/h)"
            value={params.energiaHora}
            onChange={(v) => updateParam("energiaHora", v)}
            step={0.01}
          />
          <NumberField
            label="Manutenção (R$/h)"
            value={params.manutencaoHora}
            onChange={(v) => updateParam("manutencaoHora", v)}
            step={0.01}
          />
          <NumberField
            label="Falha de impressão (%)"
            value={params.falhaImpressao * 100}
            onChange={(v) => updateParam("falhaImpressao", v / 100)}
            step={0.1}
          />
        </div>
      </section>

      {/* Formulário do produto + preview */}
      <section className="rounded-lg border border-gray-200 bg-white p-5">
        <h2 className="mb-4 text-sm font-semibold text-gray-900">
          {editingId ? "Editar produto" : "Novo produto"}
        </h2>
        <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <TextField
                label="Nome / código do produto"
                value={form.nome}
                onChange={(v) => updateForm("nome", v)}
                required
              />
              <TextField
                label="SKU (opcional) — separe por vírgula se mais de 1 SKU usar a mesma placa"
                value={form.sku}
                onChange={(v) => updateForm("sku", v)}
              />
              <TextField
                label="Nome desta placa (opcional — em branco usa o nome do produto)"
                value={form.nomePlaca ?? ""}
                onChange={(v) => updateForm("nomePlaca", v || null)}
              />
              <div className="sm:col-span-2">
                <ImpressoraToggle value={impressoraForm} onChange={setImpressoraForm} />
              </div>
              {impressoraForm === "A1" ? (
                <>
                  <NumberField
                    label="Peso da placa (g) — A1"
                    value={form.pesoPlacaG}
                    onChange={(v) => updateForm("pesoPlacaG", v)}
                    step={0.1}
                  />
                  <TimeField
                    label="Tempo da placa — A1"
                    totalHoras={form.tempoPlacaH}
                    onChange={(v) => updateForm("tempoPlacaH", v)}
                  />
                  <NumberField
                    label="Peças na placa — A1"
                    value={form.pecasNaPlaca}
                    onChange={(v) => updateForm("pecasNaPlaca", v)}
                    step={1}
                  />
                </>
              ) : (
                <>
                  <NumberField
                    label="Peso da placa (g) — A2L (0 = igual à A1)"
                    value={form.pesoPlacaA2lG ?? 0}
                    onChange={(v) => updateForm("pesoPlacaA2lG", v || null)}
                    step={0.1}
                  />
                  <TimeField
                    label="Tempo da placa — A2L (0 = igual à A1)"
                    totalHoras={form.tempoPlacaA2lH ?? 0}
                    onChange={(v) => updateForm("tempoPlacaA2lH", v || null)}
                  />
                  <NumberField
                    label="Peças na placa — A2L (0 = igual à A1)"
                    value={form.pecasNaPlacaA2l ?? 0}
                    onChange={(v) => updateForm("pecasNaPlacaA2l", v || null)}
                    step={1}
                  />
                </>
              )}
              <NumberField
                label="Peças desta placa por unidade do produto"
                value={form.pecasPorUnidade ?? 1}
                onChange={(v) => updateForm("pecasPorUnidade", v || 1)}
                step={1}
              />
            </div>

            {/* Placas adicionais — pedido do Guilherme em 2026-09-18:
                produtos como "Suporte Carro" e "Suporte Papel Toalha"
                são montados com mais de uma placa (cada uma imprimindo
                uma peça diferente do conjunto, em quantidades
                diferentes). A placa principal continua sendo cadastrada
                nos campos acima; aqui só entram as placas EXTRAS. */}
            <div className="flex flex-col gap-3 rounded-md border border-dashed border-gray-300 p-3">
              <span className="text-xs font-semibold text-gray-700">
                Placas adicionais (produto composto por mais de 1 placa)
              </span>
              {(form.placasAdicionais ?? []).map((componente, index) => (
                <ComponenteEditor
                  key={index}
                  componente={componente}
                  onChange={(patch) => updatePlacaAdicional(index, patch)}
                  onRemover={() => removePlacaAdicional(index)}
                />
              ))}
              <button
                type="button"
                onClick={addPlacaAdicional}
                className="w-fit rounded-md border border-blue-300 px-3 py-1.5 text-xs font-medium text-blue-600 hover:bg-blue-50"
              >
                + Nova placa
              </button>
            </div>

            <div className="flex gap-3">
              <button
                type="submit"
                className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
              >
                {editingId ? "Salvar alterações" : "Adicionar produto"}
              </button>
              {editingId && (
                <button
                  type="button"
                  onClick={handleCancelEdit}
                  className="rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
                >
                  Cancelar
                </button>
              )}
            </div>
          </div>

          {/* Preview do cálculo */}
          <div className="rounded-md bg-gray-50 p-4 text-sm">
            <h3 className="mb-3 font-semibold text-gray-900">
              Prévia do cálculo
            </h3>
            <dl className="space-y-1.5">
              <Row label="Custo filamento" value={formatBRL(preview.custoFilamento)} />
              <Row label="Custo energia" value={formatBRL(preview.custoEnergia)} />
              <Row label="Custo manutenção" value={formatBRL(preview.custoManutencao)} />
              <Row label="Custo da placa" value={formatBRL(preview.custoPlaca)} bold />
              <Row
                label="Custo da placa c/ falha"
                value={formatBRL(preview.custoPlacaComFalha)}
              />
              <Row
                label="Custo unitário A1 (por peça)"
                value={formatBRL(preview.custoUnitario)}
                bold
              />
              {Boolean(form.pecasNaPlacaA2l) && form.pecasNaPlacaA2l! > 0 && (
                <Row
                  label="Custo unitário A2L (por peça)"
                  value={formatBRL(
                    calcularCusto(
                      {
                        pesoPlacaG: form.pesoPlacaA2lG || form.pesoPlacaG,
                        tempoPlacaH: form.tempoPlacaA2lH || form.tempoPlacaH,
                        pecasNaPlaca: form.pecasNaPlacaA2l!,
                      },
                      params
                    ).custoUnitario
                  )}
                />
              )}
            </dl>

            {(form.placasAdicionais ?? []).length > 0 && (
              <div className="mt-3 border-t border-gray-200 pt-3">
                <p className="mb-1.5 text-xs font-semibold text-gray-600">
                  Placas adicionais
                </p>
                <dl className="space-y-1.5">
                  {(form.placasAdicionais ?? []).map((componente, index) => {
                    const custoComponente = calcularCusto(componente, params);
                    return (
                      <Row
                        key={index}
                        label={`${componente.nome || `Placa ${index + 2}`} (${
                          componente.pecasPorUnidade || 1
                        }× por unidade)`}
                        value={formatBRL(custoComponente.custoUnitario)}
                      />
                    );
                  })}
                  <Row
                    label="Custo total do produto (montado)"
                    value={formatBRL(custoTotalMontado)}
                    bold
                  />
                </dl>
              </div>
            )}
          </div>
        </form>
      </section>

      {/* Lista de produtos cadastrados */}
      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-gray-900">
            Produtos cadastrados
            <span className="ml-2 font-normal text-gray-400">
              ({produtosFiltrados.length}
              {busca.trim() ? ` de ${produtos.length}` : ""})
            </span>
          </h2>
          <div className="relative w-full sm:w-64">
            <input
              type="text"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder="Buscar por nome ou SKU..."
              className="w-full rounded-md border border-gray-300 py-1.5 pl-8 pr-7 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
            <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400">
              🔍
            </span>
            {busca && (
              <button
                type="button"
                onClick={() => setBusca("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                title="Limpar busca"
              >
                ✕
              </button>
            )}
          </div>
        </div>
        {produtos.length > 0 && produtosFiltrados.length === 0 ? (
          <div className="rounded-lg border border-dashed border-gray-300 bg-white p-6 text-center text-sm text-gray-500">
            Nenhum produto encontrado para &quot;{busca}&quot;.
          </div>
        ) : (
          <ProdutosTable
            produtos={produtosFiltrados}
            params={params}
            onEdit={handleEdit}
            onDelete={handleDelete}
            onNovaCor={handleNovaCor}
            divergencias={divergencias}
          />
        )}
      </section>
    </div>
  );
}

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className="flex justify-between">
      <dt className="text-gray-500">{label}</dt>
      <dd className={bold ? "font-semibold text-gray-900" : "text-gray-700"}>
        {value}
      </dd>
    </div>
  );
}

function TextField({
  label,
  value,
  onChange,
  required,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-gray-600">{label}</span>
      <input
        type="text"
        value={value}
        required={required}
        onChange={(e) => onChange(e.target.value)}
        onFocus={(e) => e.target.select()}
        className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
      />
    </label>
  );
}

function NumberField({
  label,
  value,
  onChange,
  step = 1,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  step?: number;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-gray-600">{label}</span>
      <input
        type="number"
        value={Number.isFinite(value) ? value : 0}
        step={step}
        min={0}
        onChange={(e) => onChange(parseFloat(e.target.value) || 0)}
        onFocus={(e) => e.target.select()}
        className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
      />
    </label>
  );
}

// Pedido do Guilherme em 2026-09-04: preencher "Tempo da placa" direto
// em horas + minutos, em vez de precisar converter pra hora decimal na
// cabeça (ex: 6h27min = 6,46). O valor continua guardado como hora
// decimal (tempoPlacaH) porque e o que calcularCusto() espera — este
// campo só troca a forma de digitar, convertendo pros dois lados.
// Também corrige o mesmo incômodo do NumberField: o campo sempre
// aparece com "0" e o Guilherme tinha que selecionar e apagar antes de
// digitar o valor certo — o onFocus com select() resolve isso em
// qualquer um dos dois campos (nao só nesse).
function TimeField({
  label,
  totalHoras,
  onChange,
}: {
  label: string;
  totalHoras: number;
  onChange: (value: number) => void;
}) {
  const base = Number.isFinite(totalHoras) ? totalHoras : 0;
  const horas = Math.floor(base);
  const minutos = Math.min(59, Math.max(0, Math.round((base - horas) * 60)));

  function onChangeHoras(novasHoras: number) {
    onChange(Math.max(0, novasHoras) + minutos / 60);
  }

  function onChangeMinutos(novosMinutos: number) {
    const clamped = Math.min(59, Math.max(0, novosMinutos));
    onChange(horas + clamped / 60);
  }

  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-gray-600">{label}</span>
      <div className="flex items-center gap-1.5">
        <div className="flex flex-1 items-center gap-1">
          <input
            type="number"
            value={horas}
            step={1}
            min={0}
            onChange={(e) => onChangeHoras(parseInt(e.target.value, 10) || 0)}
            onFocus={(e) => e.target.select()}
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
          <span className="text-xs text-gray-400">h</span>
        </div>
        <div className="flex flex-1 items-center gap-1">
          <input
            type="number"
            value={minutos}
            step={1}
            min={0}
            max={59}
            onChange={(e) => onChangeMinutos(parseInt(e.target.value, 10) || 0)}
            onFocus={(e) => e.target.select()}
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
          <span className="text-xs text-gray-400">min</span>
        </div>
      </div>
    </label>
  );
}

// Linha de edição de uma placa adicional (componente) do produto
// composto — mesmos campos da placa principal (nome, peso, tempo A1/
// A2L, peças A1/A2L), mais "peças por unidade do produto" pra cobrir
// casos como o Suporte Papel Toalha (1× Base + 2× Lateral por unidade
// vendida).
function ComponenteEditor({
  componente,
  onChange,
  onRemover,
}: {
  componente: PlacaComponenteInput;
  onChange: (patch: Partial<PlacaComponenteInput>) => void;
  onRemover: () => void;
}) {
  const [impressora, setImpressora] = useState<"A1" | "A2L">("A1");
  return (
    <div className="rounded-md bg-gray-50 p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <input
          type="text"
          value={componente.nome}
          onChange={(e) => onChange({ nome: e.target.value })}
          onFocus={(e) => e.target.select()}
          placeholder="Nome desta placa (ex: Lateral, Gancho)"
          required
          className="w-full max-w-xs rounded-md border border-gray-300 px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
        />
        <button
          type="button"
          onClick={onRemover}
          className="shrink-0 text-xs text-red-500 hover:underline"
        >
          remover
        </button>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="col-span-2 sm:col-span-3">
          <ImpressoraToggle value={impressora} onChange={setImpressora} />
        </div>
        {impressora === "A1" ? (
          <>
            <NumberField
              label="Peso da placa (g) — A1"
              value={componente.pesoPlacaG}
              onChange={(v) => onChange({ pesoPlacaG: v })}
              step={0.1}
            />
            <TimeField
              label="Tempo da placa — A1"
              totalHoras={componente.tempoPlacaH}
              onChange={(v) => onChange({ tempoPlacaH: v })}
            />
            <NumberField
              label="Peças na placa — A1"
              value={componente.pecasNaPlaca}
              onChange={(v) => onChange({ pecasNaPlaca: v })}
              step={1}
            />
          </>
        ) : (
          <>
            <NumberField
              label="Peso da placa (g) — A2L (0 = igual à A1)"
              value={componente.pesoPlacaA2lG ?? 0}
              onChange={(v) => onChange({ pesoPlacaA2lG: v || null })}
              step={0.1}
            />
            <TimeField
              label="Tempo da placa — A2L (0 = igual à A1)"
              totalHoras={componente.tempoPlacaA2lH ?? 0}
              onChange={(v) => onChange({ tempoPlacaA2lH: v || null })}
            />
            <NumberField
              label="Peças na placa — A2L (0 = igual à A1)"
              value={componente.pecasNaPlacaA2l ?? 0}
              onChange={(v) => onChange({ pecasNaPlacaA2l: v || null })}
              step={1}
            />
          </>
        )}
        <NumberField
          label="Peças por unidade do produto"
          value={componente.pecasPorUnidade ?? 1}
          onChange={(v) => onChange({ pecasPorUnidade: v || 1 })}
          step={1}
        />
      </div>
    </div>
  );
}

// Seletor A1 / A2L: mostra e edita os dados de uma impressora por vez.
function ImpressoraToggle({
  value,
  onChange,
}: {
  value: "A1" | "A2L";
  onChange: (v: "A1" | "A2L") => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-gray-600">
        Impressora que você está editando
      </span>
      <div className="inline-flex w-fit overflow-hidden rounded-md border border-gray-300">
        {(["A1", "A2L"] as const).map((op) => (
          <button
            key={op}
            type="button"
            onClick={() => onChange(op)}
            className={
              "px-4 py-1.5 text-sm font-medium " +
              (value === op
                ? "bg-blue-600 text-white"
                : "bg-transparent text-gray-500 hover:bg-gray-100")
            }
          >
            {op}
          </button>
        ))}
      </div>
    </div>
  );
}
