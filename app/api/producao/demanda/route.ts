import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { OrderSummary, pedidoFoiVendido } from "@/lib/ml-orders";
// Le do registro local (pedidos_cache) em vez de bater na API da ML/Shopee
// ao vivo a cada carregamento da tela. Quem mantem esse registro atualizado
// e o cron de 1 em 1 minuto em /api/pedidos/sincronizar (ver
// lib/pedidos-cache.ts).
import {
  getOrdersRangeML,
  getOrdersRangeShopee,
} from "@/lib/pedidos-cache";
import { DbPlacaRow, toPlacaRow } from "@/lib/placas";
import { calcularDemandaSemanal, resolverBaixaDoPedido, SkuPlacaMap } from "@/lib/demanda";
import { carregarPrazos } from "@/lib/prazos-despacho";
import { todaySP } from "@/lib/date";
// 2026-12-15: com upseller_config.modo = 'ativo', os pedidos do UpSeller
// (todas as contas, SKU certo) entram na demanda e vencem a versao da API
// para o mesmo pedido. A API segue sendo a fonte do Full e do historico
// mais antigo que o UpSeller ainda nao leu.
import { mesclarSeAtivo } from "@/lib/upseller/pedidos";

// Mesma normalizacao usada em lib/demanda.ts pra chave do mapa (minusculo,
// sem acento, sem pontuacao).
function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(new RegExp("[\\u0300-\\u036f]", "g"), "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export const dynamic = "force-dynamic";
// Busca de prazos de despacho (ML/Shopee) pode levar alguns segundos na
// primeira carga; depois fica em cache na tabela pedido_prazos.
export const maxDuration = 60;

const DIAS_BASE = 30;

// Demanda (base: ultimos 30 dias, incluindo hoje) por placa, com meta de
// estoque de "1 semana no ritmo atual + 1 semana de reforco" — ver
// lib/demanda.ts. Usada pela aba Producao pra sugerir o que carregar nas
// maquinas.
export async function GET() {
  const hoje = todaySP();
  const inicioBaseDate = new Date(`${hoje}T12:00:00-03:00`);
  inicioBaseDate.setDate(inicioBaseDate.getDate() - (DIAS_BASE - 1));
  const inicio = inicioBaseDate.toISOString().slice(0, 10);

  const seteDiasAtrasDate = new Date(`${hoje}T12:00:00-03:00`);
  seteDiasAtrasDate.setDate(seteDiasAtrasDate.getDate() - 6);

  // ML + Shopee em paralelo. ML continua obrigatoria pra essa tela
  // funcionar; Shopee entra de bonus quando conectada.
  const [result, resultShopee] = await Promise.all([
    getOrdersRangeML(inicio, hoje),
    getOrdersRangeShopee(inicio, hoje),
  ]);

  if (!result.connected) {
    return NextResponse.json({ connected: false });
  }
  if (result.error) {
    return NextResponse.json({ connected: true, error: true });
  }

  const shopeeOrders: OrderSummary[] =
    resultShopee.connected && !resultShopee.error ? resultShopee.orders : [];
  const shopeeConectada = resultShopee.connected && !resultShopee.error;
  const mesclado = await mesclarSeAtivo(
    [...result.orders, ...shopeeOrders],
    DIAS_BASE + 1
  );
  const todosOsPedidos: OrderSummary[] = mesclado.pedidos;

  // IMPORTANTE: inclui placas descontinuadas aqui (sem WHERE
  // descontinuada = false) — senao as vendas de um produto descontinuado
  // nunca batem com nada e ficam presas no relatorio de "nao
  // identificado". A tela de Producao busca a lista separadamente em
  // /api/placas (que mantem esse filtro).
  const placaRows = (await sql`
    SELECT
      p.id, p.numero, p.nome, p.tipo, p.papel, p.grupo_composto,
      p.sku_ou_kit, p.frases_correspondencia, p.pecas_por_placa, p.tempo_placa_horas, p.tier,
      p.descontinuada,
      COALESCE(e.quantidade_pecas, 0) AS estoque
    FROM placas p
    LEFT JOIN estoque_placas e ON e.placa_id = p.id
    ORDER BY p.numero ASC
  `) as DbPlacaRow[];

  const placas = placaRows.map(toPlacaRow);

  // Catalogo exato SKU -> placa, 1a tentativa de casamento venda↔placa
  // antes do fallback por texto (ver lib/demanda.ts).
  const skuPlacaRows = (await sql`
    SELECT sku, placa_id, pecas_por_unidade FROM sku_placa
  `) as { sku: string; placa_id: number; pecas_por_unidade: string }[];

  const skuPlacaMap: SkuPlacaMap = new Map();
  for (const row of skuPlacaRows) {
    const chave = normalize(row.sku);
    const lista = skuPlacaMap.get(chave) ?? [];
    lista.push({
      placaId: row.placa_id,
      pecasPorUnidade: Number(row.pecas_por_unidade),
    });
    skuPlacaMap.set(chave, lista);
  }

  // Itens que o Guilherme ja marcou como "nao precisa aparecer" no aviso de
  // vendas nao identificadas — ver POST /api/producao/ignorar-item.
  const ignoradosRows = (await sql`
    SELECT chave FROM itens_demanda_ignorados
  `) as { chave: string }[];
  const ignorados = new Set(ignoradosRows.map((r) => r.chave));

  // Prazo de despacho dos pedidos pendentes — usado pela fila de prioridade
  // pra puxar primeiro o produto cujo pedido vence antes. Best effort: se a
  // ML/Shopee falhar, segue sem prazo.
  let prazos = new Map<string, number>();
  try {
    prazos = await carregarPrazos(todosOsPedidos);
  } catch (err) {
    console.error("[demanda] erro ao carregar prazos de despacho:", err);
  }

  // Base de 30 dias — define o ritmo semanal e a meta de estoque (ver
  // lib/demanda.ts). aProduzir e recomendadoEstoque vem daqui.
  const { porPlaca: demandaBase, naoIdentificado } = calcularDemandaSemanal(
    todosOsPedidos,
    placas,
    skuPlacaMap,
    DIAS_BASE,
    ignorados,
    prazos
  );

  // So pra alimentar o "Vendido no Full (semana)" — reaproveita os pedidos
  // ja buscados, filtrando pros ultimos 7 dias.
  const orders7d = todosOsPedidos.filter(
    (o) => new Date(o.dateCreated) >= seteDiasAtrasDate
  );
  const { porPlaca: demandaSemana, naoIdentificado: naoIdentificadoSemana } =
    calcularDemandaSemanal(orders7d, placas, skuPlacaMap, 7, ignorados);

  // Pedidos do UpSeller pagos e ainda NAO enviados RESERVAM pecas, mas o
  // estoque fisico so cai no envio (ver sincronizar-vendas). Entao o que
  // precisa existir e: meta de estoque + pecas reservadas. Produzir =
  // meta + reservado - estoque fisico.
  const reservadoPorPlaca = new Map<number, number>();
  for (const pedido of todosOsPedidos) {
    if (
      pedido.shippingMode !== "Upseller" ||
      !pedidoFoiVendido(pedido) ||
      pedido.shippingStatus === "shipped"
    ) {
      continue;
    }
    for (const { placaId, pecas } of resolverBaixaDoPedido(pedido, placas, skuPlacaMap)) {
      reservadoPorPlaca.set(placaId, (reservadoPorPlaca.get(placaId) ?? 0) + pecas);
    }
  }

  const demandaFinal = placas.map((placa) => {
    const base = demandaBase.get(placa.id)!;
    const semana = demandaSemana.get(placa.id);
    const reservado = reservadoPorPlaca.get(placa.id) ?? 0;
    const aProduzir = placa.descontinuada
      ? 0
      : Math.max(0, base.recomendadoEstoque + reservado - placa.estoque);
    return {
      ...base,
      aProduzir,
      reservadoUpseller: reservado,
      qtyVendidaFull: semana?.qtyVendidaFull ?? 0,
    };
  });

  return NextResponse.json({
    connected: true,
    error: false,
    periodo: { inicio, fim: hoje },
    totalPedidos: todosOsPedidos.length,
    // De onde vem a demanda: "ativo" = UpSeller + API (Full/historico),
    // "paralelo" = so API.
    fonte: mesclado.modo,
    pedidosDoUpseller: mesclado.doUpseller,
    // Se a Shopee nao estiver conectada, a demanda segue calculada so com
    // ML — isso avisa a tela que o numero esta parcial.
    shopeeConectada,
    demanda: demandaFinal,
    // Vendas (30 dias) que nao bateram com nenhuma placa do catalogo;
    // naoIdentificadoSemana e a mesma conta so pros ultimos 7 dias.
    naoIdentificado,
    naoIdentificadoSemana,
  });
}
