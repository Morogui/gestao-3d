import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import {
  corFilamentoDaPlaca,
  corPetgDe,
  CORES_COM_PETG,
  CORES_FILAMENTO,
  CorFilamento,
} from "@/lib/placas";

export const dynamic = "force-dynamic";

// Coluna adicionada em 2026-07-29 — ver mesma nota em
// /api/producoes/route.ts.
async function garantirColunaMaterial() {
  await sql`ALTER TABLE producoes ADD COLUMN IF NOT EXISTS material TEXT`;
  await sql`ALTER TABLE producoes ADD COLUMN IF NOT EXISTS cor_filamento TEXT`;
  await sql`ALTER TABLE producoes ADD COLUMN IF NOT EXISTS pecas_por_placa_usada INTEGER`;
}

// 2026-12-08: falhas_peca.quantidade — quantas peças cada registro cobre.
async function garantirColunaQuantidadeFalha() {
  await sql`
    ALTER TABLE falhas_peca
    ADD COLUMN IF NOT EXISTS quantidade INTEGER NOT NULL DEFAULT 1
  `;
}

// Resolve qual entrada de estoque deve ser descontada, a partir da cor
// que o NOME da placa indica. 2026-11-08: o Guilherme passou a trabalhar
// SÓ com PETG (PLA removido) — toda cor que tem variante PETG desconta
// sempre dela, independente do material gravado na produção.
function corEfetiva(
  corBase: CorFilamento | null,
  _material: string | null
): CorFilamento | null {
  if (!corBase) return null;
  if (CORES_COM_PETG.includes(corBase)) {
    return corPetgDe(corBase);
  }
  return corBase;
}

// Cor escolhida pelo operador ao carregar a placa (6X3, Regua, Bolo 10/12)
// tem prioridade sobre a cor deduzida do nome da placa. 2026-11-19: pedido do
// Guilherme - separar o estoque de filamento por cor certinho.
async function corDaProducao(
  producaoId: number,
  corBase: CorFilamento | null
): Promise<CorFilamento | null> {
  const r = (await sql`
    SELECT cor_filamento FROM producoes WHERE id = ${producaoId}
  `) as { cor_filamento: string | null }[];
  const escolhida = r[0]?.cor_filamento ?? null;
  const base =
    escolhida && (CORES_FILAMENTO as readonly string[]).includes(escolhida)
      ? (escolhida as CorFilamento)
      : corBase;
  return corEfetiva(base, null);
}

// Desconta gramas do estoque de filamento (por cor) — pedido do
// Guilherme em 2026-07-27: "toda sku vendida tem cor... quando for
// produzida, dar baixa do meu estoque de filamento por cor". Mesmo
// padrão de upsert-e-desconta já usado em /api/producao/perda-filamento.
// Null-safe: se a placa não tiver uma cor controlada em estoque (ex:
// cinza, laranja — corFilamentoDaPlaca retorna null pra essas) ou não
// tiver gramas pra descontar, não faz nada.
async function descontarFilamento(cor: string | null, gramas: number) {
  if (!cor || !Number.isFinite(gramas) || gramas <= 0) return;
  await sql`
    INSERT INTO estoque_filamento (cor, quantidade_gramas, atualizado_em)
    VALUES (${cor}, 0, now())
    ON CONFLICT (cor) DO NOTHING
  `;
  await sql`
    UPDATE estoque_filamento
    SET quantidade_gramas = GREATEST(0, quantidade_gramas - ${gramas}), atualizado_em = now()
    WHERE cor = ${cor}
  `;
}

// Credita peças no estoque_placas de uma placa — 2026-08-21: passou a
// usar o mesmo padrão de upsert (INSERT ... ON CONFLICT DO NOTHING antes
// do UPDATE) já usado em ajustarFilamentoPorPecas/POST /api/estoque.
// Motivo: nem toda placa tem uma linha em estoque_placas ainda na hora
// de concluir a primeira produção dela; UPDATE sem linha nenhuma pra
// atualizar falha em silêncio (foi o caso da REGUA BOLO 3X10, placa 89).
async function creditarPecas(placaId: number, pecas: number) {
  if (!Number.isFinite(pecas) || pecas === 0) return;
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

// Marca uma produção como concluída (credita o estoque da placa) ou
// cancelada (não credita nada). É aqui que a peça "sai da impressora e
// entra no estoque".
export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const id = Number(params.id);
  if (!Number.isInteger(id)) {
    return NextResponse.json({ error: "id inválido" }, { status: 400 });
  }
  await garantirColunaMaterial();

  const body = await request.json();
  const { status, gramasDesperdicadas } = body as {
    status?: "concluida" | "cancelada" | "falha_placa";
    gramasDesperdicadas?: number;
  };

  // "Alterar placa" (2026-12-08): corrige, com a producao ainda rodando,
  // quantas pecas saem por placa e/ou quantas placas foram carregadas.
  // Ex: STAM-01 na A2L sao 3 pecas, nao 2. Sem "status" no corpo.
  if (!status) {
    const temPecas = body.pecasPorPlacaUsada !== undefined;
    const temQtd = body.quantidadePlacas !== undefined;
    if (!temPecas && !temQtd) {
      return NextResponse.json({ error: "status inválido" }, { status: 400 });
    }
    const pecas = Number(body.pecasPorPlacaUsada);
    const qtd = Number(body.quantidadePlacas);
    if (temPecas && (!Number.isInteger(pecas) || pecas <= 0)) {
      return NextResponse.json(
        { error: "pecasPorPlacaUsada precisa ser um inteiro > 0" },
        { status: 400 }
      );
    }
    if (temQtd && (!Number.isInteger(qtd) || qtd <= 0)) {
      return NextResponse.json(
        { error: "quantidadePlacas precisa ser um inteiro > 0" },
        { status: 400 }
      );
    }
    const upd = (await sql`
      UPDATE producoes
      SET pecas_por_placa_usada = CASE WHEN ${temPecas} THEN ${temPecas ? pecas : null} ELSE pecas_por_placa_usada END,
          quantidade_placas = CASE WHEN ${temQtd} THEN ${temQtd ? qtd : null} ELSE quantidade_placas END
      WHERE id = ${id} AND status = 'em_andamento'
      RETURNING id, quantidade_placas, pecas_por_placa_usada
    `) as { id: number }[];
    if (upd.length === 0) {
      return NextResponse.json(
        { error: "produção não encontrada ou já encerrada" },
        { status: 404 }
      );
    }
    return NextResponse.json({ ok: true, producao: upd[0] });
  }

  if (status === "cancelada") {
    await sql`
      UPDATE producoes SET status = 'cancelada'
      WHERE id = ${id} AND status = 'em_andamento'
    `;
    return NextResponse.json({ ok: true });
  }

  // Falha na placa inteira: encerra a produção sem creditar nada no
  // estoque, e registra quantos gramas de filamento foram perdidos.
  if (status === "falha_placa") {
    const rows = (await sql`
      UPDATE producoes
      SET status = 'falha_placa', concluido_em = now(),
          gramas_desperdicadas = ${gramasDesperdicadas ?? 0}
      WHERE id = ${id} AND status = 'em_andamento'
      RETURNING id, placa_id, material
    `) as { id: number; placa_id: number; material: string | null }[];

    if (rows.length === 0) {
      return NextResponse.json(
        { error: "produção não encontrada ou já encerrada" },
        { status: 404 }
      );
    }

    // Baixa do estoque de filamento por cor — numa falha de placa
    // inteira o gasto real é o que o operador informou em
    // gramasDesperdicadas (pode ser menor que o peso total da placa).
    if (gramasDesperdicadas && gramasDesperdicadas > 0) {
      const placaRows = (await sql`
        SELECT nome FROM placas WHERE id = ${rows[0].placa_id}
      `) as { nome: string }[];
      const corBase = placaRows[0] ? corFilamentoDaPlaca(placaRows[0].nome) : null;
      const cor = await corDaProducao(id, corBase);
      await descontarFilamento(cor, gramasDesperdicadas);
    }

    return NextResponse.json({ ok: true });
  }

  if (status === "concluida") {
    const rows = (await sql`
      UPDATE producoes
      SET status = 'concluida', concluido_em = now()
      WHERE id = ${id} AND status = 'em_andamento'
      RETURNING placa_id, quantidade_placas, material, machine_id, pecas_por_placa_usada
    `) as {
      placa_id: number;
      quantidade_placas: string;
      material: string | null;
      machine_id: number;
      pecas_por_placa_usada: number | null;
    }[];

    if (rows.length === 0) {
      return NextResponse.json(
        { error: "produção não encontrada ou já concluída" },
        { status: 404 }
      );
    }

    const { placa_id: placaId, quantidade_placas: quantidadePlacas, material } = rows[0];
    const machineRows = (await sql`
      SELECT nome FROM machines WHERE id = ${rows[0].machine_id}
    `) as { nome: string }[];
    const ehA2L = /a2l/i.test(machineRows[0]?.nome ?? "");
    const placaRows = (await sql`
      SELECT nome, pecas_por_placa, pecas_por_placa_a2l, saida_extra_placa_id, saida_extra_pecas, peso_placa_gramas
      FROM placas WHERE id = ${placaId}
    `) as {
      nome: string;
      pecas_por_placa: string;
      pecas_por_placa_a2l: string | null;
      saida_extra_placa_id: number | null;
      saida_extra_pecas: string | null;
      peso_placa_gramas: string | null;
    }[];
    // Prioridade: ajuste desta producao > padrao da A2L (se a maquina for
    // A2L) > padrao da placa.
    const pecasA2l = Number(placaRows[0]?.pecas_por_placa_a2l ?? 0);
    const pecasPorPlaca =
      rows[0].pecas_por_placa_usada && rows[0].pecas_por_placa_usada > 0
        ? rows[0].pecas_por_placa_usada
        : ehA2L && pecasA2l > 0
        ? pecasA2l
        : Number(placaRows[0]?.pecas_por_placa ?? 0);
    const saidaExtraPlacaId = placaRows[0]?.saida_extra_placa_id ?? null;
    const saidaExtraPecas = placaRows[0]?.saida_extra_pecas
      ? Number(placaRows[0].saida_extra_pecas)
      : 0;
    const pesoPlacaGramas = placaRows[0]?.peso_placa_gramas
      ? Number(placaRows[0].peso_placa_gramas)
      : null;

    // Peças perdidas em falhas pontuais (a impressão continuou, só essas
    // peças específicas foram descartadas) são descontadas do total
    // creditado no estoque. 2026-12-08: cada registro pode cobrir várias
    // peças (coluna quantidade), então soma a quantidade em vez de contar
    // linhas.
    await garantirColunaQuantidadeFalha();
    const falhaRows = (await sql`
      SELECT COALESCE(SUM(quantidade), 0)::int AS total
      FROM falhas_peca WHERE producao_id = ${id}
    `) as { total: number }[];
    const pecasComFalha = falhaRows[0]?.total ?? 0;

    const pecasProduzidas = Math.max(
      0,
      Number(quantidadePlacas) * pecasPorPlaca - pecasComFalha
    );

    await creditarPecas(placaId, pecasProduzidas);

    // Placa "mista" (ex: Suporte Carro - Mista): cada impressão também
    // rende peças de uma OUTRA placa (saida_extra_placa_id), além da
    // sua própria. Credita esse extra também (pedido 2026-07-24).
    let pecasExtraProduzidas = 0;
    if (saidaExtraPlacaId && saidaExtraPecas > 0) {
      pecasExtraProduzidas = Number(quantidadePlacas) * saidaExtraPecas;
      await creditarPecas(saidaExtraPlacaId, pecasExtraProduzidas);
    }

    // Baixa do estoque de filamento por cor — usa o peso da PLACA (não
    // da peça) × quantidade de placas impressas; o peso gasto na
    // impressora não muda se uma peça específica depois é rejeitada por
    // falha (falhas_peca), então não descontamos pecasComFalha aqui.
    let gramasFilamentoDescontadas = 0;
    if (pesoPlacaGramas) {
      gramasFilamentoDescontadas = Number(quantidadePlacas) * pesoPlacaGramas;
      const corBase = corFilamentoDaPlaca(placaRows[0].nome);
      const cor = await corDaProducao(id, corBase);
      await descontarFilamento(cor, gramasFilamentoDescontadas);
    }

    return NextResponse.json({
      ok: true,
      pecasProduzidas,
      pecasComFalha,
      pecasExtraProduzidas,
      gramasFilamentoDescontadas,
    });
  }

  return NextResponse.json({ error: "status inválido" }, { status: 400 });
}
