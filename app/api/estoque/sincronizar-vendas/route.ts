import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { pedidoFoiVendido, OrderSummary } from "@/lib/ml-orders";
// Le do registro local (pedidos_cache) em vez de bater na API ao vivo —
// ver lib/pedidos-cache.ts. Antes de ler, chama sincronizarPedidos() pra
// atualizar o registro na hora (essa rota roda toda vez que a aba Estoque
// e aberta, alem do cron de 1 em 1 minuto).
import {
  getOrdersRangeML,
  getOrdersRangeShopee,
  sincronizarPedidos,
} from "@/lib/pedidos-cache";
import { DbPlacaRow, toPlacaRow } from "@/lib/placas";
import { resolverBaixaDoPedido, SkuPlacaMap } from "@/lib/demanda";
import { todaySP, diasAtras } from "@/lib/date";
// 2026-12-15: com upseller_config.modo = 'ativo', os pedidos do UpSeller
// (todas as contas, SKU certo) viram a fonte das baixas; a API segue so
// para o Full e como reforco. A chave (plataforma, pedido, placa) e a
// mesma, entao nunca desconta duas vezes.
import { mesclarSeAtivo } from "@/lib/upseller/pedidos";

export const dynamic = "force-dynamic";

function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(new RegExp("[\\u0300-\\u036f]", "g"), "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Credita/debita pecas em estoque_placas. O INSERT ... ON CONFLICT DO
// NOTHING garante que a linha exista antes do UPDATE (um UPDATE direto
// falha em silencio quando a placa ainda nao tem linha na tabela).
async function creditarPecas(placaId: number, pecas: number) {
  if (!Number.isFinite(pecas) || pecas <= 0) return;
  await sql`
    INSERT INTO estoque_placas (placa_id, quantidade_pecas, atualizado_em)
    VALUES (${placaId}, 0, now())
    ON CONFLICT (placa_id) DO NOTHING
  `;
  await sql`
    UPDATE estoque_placas
    SET quantidade_pecas = quantidade_pecas + ${pecas}, atualizado_em = now()
    WHERE placa_id = ${placaId}
  `;
}

async function debitarPecas(placaId: number, pecas: number) {
  if (!Number.isFinite(pecas) || pecas <= 0) return;
  await sql`
    INSERT INTO estoque_placas (placa_id, quantidade_pecas, atualizado_em)
    VALUES (${placaId}, 0, now())
    ON CONFLICT (placa_id) DO NOTHING
  `;
  await sql`
    UPDATE estoque_placas
    SET quantidade_pecas = GREATEST(0, quantidade_pecas - ${pecas}), atualizado_em = now()
    WHERE placa_id = ${placaId}
  `;
}

// So olha pedidos CRIADOS nos ultimos N dias — de proposito curto, pra nao
// descontar de novo pecas que o Guilherme ja tirou manualmente do estoque
// antes dessa automacao existir.
const DIAS_JANELA = 10;

interface SincronizarResult {
  connected: boolean;
  fonte?: "paralelo" | "ativo";
  simulacao?: boolean;
  pedidosVerificados?: number;
  pedidosDoUpseller?: number;
  combosNovos?: number;
  pecasBaixadas?: number;
  // Pedidos que ja tinham dado baixa e deixaram de ser "vendido" (ex:
  // cancelado/estornado depois de pago) — a peca volta pro estoque sozinha.
  combosRevertidos?: number;
  pecasDevolvidas?: number;
  detalhes?: { plataforma: string; pedidoId: string; placaId: number; pecas: number }[];
  // So na simulacao: quanto cada placa mudaria.
  porPlaca?: { placaId: number; nome: string; baixar: number; devolver: number }[];
}

// POST /api/estoque/sincronizar-vendas?simular=1 mostra o que seria baixado
// ou devolvido SEM gravar nada.
export async function POST(req: Request) {
  const qs = new URL(req.url).searchParams;
  const simular = qs.get("simular") === "1";
  // So na simulacao: ?modo=ativo mostra como ficaria com o UpSeller como
  // fonte, mesmo com o modo ainda em paralelo.
  // ?baseline=enviados (com &modo=ativo): marca como "ja considerados" os
  // pedidos do UpSeller que ja foram ENVIADOS — a peca ja saiu do estoque
  // fisico, entao nao desconta de novo. So grava o registro de baixa, sem
  // mexer em quantidade_pecas. Os pedidos ainda nao enviados seguem normal.
  const baselineEnviados = qs.get("baseline") === "enviados";
  const forcarAtivo = (simular || baselineEnviados) && qs.get("modo") === "ativo";
  let baselineGravados = 0;
  const hoje = todaySP();
  const inicio = diasAtras(hoje, DIAS_JANELA - 1);

  // Atualiza o registro de pedidos ANTES de ler dele.
  await sincronizarPedidos(DIAS_JANELA);

  const [resultML, resultShopee] = await Promise.all([
    getOrdersRangeML(inicio, hoje),
    getOrdersRangeShopee(inicio, hoje),
  ]);

  if (!resultML.connected && !resultShopee.connected) {
    const resultado: SincronizarResult = { connected: false };
    return NextResponse.json(resultado);
  }

  const ordersML: OrderSummary[] =
    resultML.connected && !resultML.error ? resultML.orders : [];
  const ordersShopee: OrderSummary[] =
    resultShopee.connected && !resultShopee.error ? resultShopee.orders : [];
  const mesclado = await mesclarSeAtivo(
    [...ordersML, ...ordersShopee],
    DIAS_JANELA + 1,
    forcarAtivo
  );
  const todosOsPedidos: OrderSummary[] = mesclado.pedidos;
  const apiKeys = new Set(
    [...ordersML, ...ordersShopee].map((o) => `${o.plataforma}|${o.id}`)
  );
  const detalhesSim: {
    pedidoId: string;
    conta: string;
    placaId: number;
    pecas: number;
    naApi: boolean;
    baixaEmOutraPlaca: number[];
  }[] = [];

  // SEM filtro de descontinuada — um produto descontinuado ainda pode
  // vender o que sobrou em estoque, e essa venda tambem precisa dar baixa.
  const placaRows = (await sql`
    SELECT
      p.id, p.numero, p.nome, p.tipo, p.papel, p.grupo_composto,
      p.sku_ou_kit, p.frases_correspondencia, p.pecas_por_placa, p.tempo_placa_horas, p.tier,
      p.descontinuada,
      COALESCE(e.quantidade_pecas, 0) AS estoque
    FROM placas p
    LEFT JOIN estoque_placas e ON e.placa_id = p.id
  `) as DbPlacaRow[];
  const placas = placaRows.map(toPlacaRow);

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

  // A baixa acontece quando o pedido e "vendido" (pago), nao no envio. Um
  // pedido pode "desvender" depois (cancelado/estornado) — pra esses,
  // devolvemos a peca pro estoque.
  let combosNovos = 0;
  let pecasBaixadas = 0;
  let combosRevertidos = 0;
  let pecasDevolvidas = 0;
  const detalhes: NonNullable<SincronizarResult["detalhes"]> = [];
  const sim = new Map<number, { baixar: number; devolver: number }>();
  const somaSim = (placaId: number, campo: "baixar" | "devolver", n: number) => {
    const atual = sim.get(placaId) ?? { baixar: 0, devolver: 0 };
    atual[campo] += n;
    sim.set(placaId, atual);
  };
  const pedidosVendidos = todosOsPedidos.filter(pedidoFoiVendido);

  // Devolve ao estoque (e apaga o registro) toda baixa ja feita para o
  // pedido. Serve para pedido cancelado/estornado e, no modo UpSeller, para
  // pedido pago que ainda nao foi enviado (ver abaixo).
  const reverterBaixas = async (plataforma: string, pedidoId: string) => {
    const existentes = (await sql`
      SELECT id, placa_id, pecas FROM baixas_estoque_vendas
      WHERE plataforma = ${plataforma} AND pedido_id = ${pedidoId}
    `) as { id: number; placa_id: number; pecas: number }[];
    for (const row of existentes) {
      if (simular) {
        combosRevertidos += 1;
        pecasDevolvidas += Number(row.pecas);
        somaSim(row.placa_id, "devolver", Number(row.pecas));
        continue;
      }
      await creditarPecas(row.placa_id, row.pecas);
      await sql`DELETE FROM baixas_estoque_vendas WHERE id = ${row.id}`;
      combosRevertidos += 1;
      pecasDevolvidas += row.pecas;
    }
  };

  for (const pedido of todosOsPedidos) {
    // Vendas do Full nao descontam o estoque fisico local: a peca ja saiu
    // do estoque local quando o ENVIO pro Full foi confirmado (PATCH
    // /api/full/envios/[id]). Descontar aqui contaria a mesma peca 2x.
    if (pedido.shippingMode === "Full") continue;

    const vendido = pedidoFoiVendido(pedido);

    if (
      baselineEnviados &&
      vendido &&
      pedido.shippingMode === "Upseller" &&
      pedido.shippingStatus === "shipped"
    ) {
      const baixasBase = resolverBaixaDoPedido(pedido, placas, skuPlacaMap);
      for (const { placaId, pecas } of baixasBase) {
        if (pecas <= 0) continue;
        const ins = (await sql`
          INSERT INTO baixas_estoque_vendas (plataforma, pedido_id, placa_id, pecas)
          VALUES (${pedido.plataforma}, ${String(pedido.id)}, ${placaId}, ${pecas})
          ON CONFLICT (plataforma, pedido_id, placa_id) DO NOTHING
          RETURNING id
        `) as { id: number }[];
        if (ins.length > 0) baselineGravados += 1;
      }
      continue;
    }

    // Regra do UpSeller (Guilherme, 16/12): o pedido pago RESERVA a SKU e a
    // quantidade, mas a peca so SAI do estoque quando o pedido e ENVIADO.
    // Ate la nao baixa nada (e desfaz qualquer baixa antecipada). A reserva
    // entra na conta de producao pela rota /api/producao/demanda.
    if (vendido && pedido.shippingMode === "Upseller" && pedido.shippingStatus !== "shipped") {
      await reverterBaixas(pedido.plataforma, String(pedido.id));
      continue;
    }

    if (vendido) {
      const baixas = resolverBaixaDoPedido(pedido, placas, skuPlacaMap);
      for (const { placaId, pecas } of baixas) {
        if (pecas <= 0) continue;

        if (simular) {
          const ja = (await sql`
            SELECT 1 AS ok FROM baixas_estoque_vendas
            WHERE plataforma = ${pedido.plataforma} AND pedido_id = ${String(pedido.id)}
              AND placa_id = ${placaId}
          `) as { ok: number }[];
          if (ja.length === 0) {
            combosNovos += 1;
            pecasBaixadas += pecas;
            somaSim(placaId, "baixar", pecas);
            // Diagnostico: o pedido tambem existe na lista da API? Ja tem
            // alguma baixa (em outra placa)? Ajuda a achar chave divergente.
            const algumaBaixa = (await sql`
              SELECT placa_id FROM baixas_estoque_vendas
              WHERE plataforma = ${pedido.plataforma} AND pedido_id = ${String(pedido.id)}
            `) as { placa_id: number }[];
            if (detalhesSim.length < 400) {
              detalhesSim.push({
                pedidoId: String(pedido.id),
                conta: pedido.conta ?? "",
                placaId,
                pecas,
                naApi: apiKeys.has(`${pedido.plataforma}|${pedido.id}`),
                baixaEmOutraPlaca: algumaBaixa.map((b) => b.placa_id),
              });
            }
          }
          continue;
        }

        // INSERT ... ON CONFLICT DO NOTHING garante idempotencia: so se a
        // linha for realmente inserida (pedido+placa ainda nao processado)
        // e que aplicamos o desconto no estoque.
        const inseridos = (await sql`
          INSERT INTO baixas_estoque_vendas (plataforma, pedido_id, placa_id, pecas)
          VALUES (${pedido.plataforma}, ${String(pedido.id)}, ${placaId}, ${pecas})
          ON CONFLICT (plataforma, pedido_id, placa_id) DO NOTHING
          RETURNING id
        `) as { id: number }[];

        if (inseridos.length > 0) {
          await debitarPecas(placaId, pecas);
          combosNovos += 1;
          pecasBaixadas += pecas;
          detalhes.push({
            plataforma: pedido.plataforma,
            pedidoId: String(pedido.id),
            placaId,
            pecas,
          });
        }
      }
    } else {
      // Pedido nao (mais) vendido — se uma sincronizacao anterior ja tinha
      // dado baixa nele, devolve a peca e apaga o registro.
      const existentes = (await sql`
        SELECT id, placa_id, pecas FROM baixas_estoque_vendas
        WHERE plataforma = ${pedido.plataforma} AND pedido_id = ${String(pedido.id)}
      `) as { id: number; placa_id: number; pecas: number }[];

      for (const row of existentes) {
        if (simular) {
          combosRevertidos += 1;
          pecasDevolvidas += Number(row.pecas);
          somaSim(row.placa_id, "devolver", Number(row.pecas));
          continue;
        }
        await creditarPecas(row.placa_id, row.pecas);
        await sql`DELETE FROM baixas_estoque_vendas WHERE id = ${row.id}`;
        combosRevertidos += 1;
        pecasDevolvidas += row.pecas;
      }
    }
  }

  const resultado: SincronizarResult = {
    connected: true,
    fonte: mesclado.modo,
    simulacao: simular,
    pedidosVerificados: pedidosVendidos.length,
    pedidosDoUpseller: mesclado.doUpseller,
    combosNovos,
    pecasBaixadas,
    combosRevertidos,
    pecasDevolvidas,
    detalhes: detalhes.slice(0, 20),
  };
  if (baselineEnviados) {
    (resultado as unknown as { baselineGravados: number }).baselineGravados = baselineGravados;
  }
  if (simular) {
    (resultado as unknown as { diagnostico: typeof detalhesSim }).diagnostico = detalhesSim;
    resultado.porPlaca = Array.from(sim.entries())
      .map(([placaId, v]) => ({
        placaId,
        nome: placas.find((p) => p.id === placaId)?.nome ?? String(placaId),
        baixar: v.baixar,
        devolver: v.devolver,
      }))
      .sort((a, b) => b.baixar - a.baixar);
  }
  return NextResponse.json(resultado);
}
