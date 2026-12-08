import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import {
  corFilamentoDaPlaca,
  CORES_FILAMENTO,
  CorFilamento,
  corPetgDe,
  CORES_COM_PETG,
  labelCorFilamento,
} from "@/lib/placas";

export const dynamic = "force-dynamic";

// Lista as produções em andamento e as concluídas mais recentes (últimas
// 50), já com o nome da máquina e da placa pra exibir na tela sem round
// trips extras.
export async function GET() {
  await garantirColunaMaterial();
  await garantirColunaQuantidadeFalha();
  const rows = await sql`
    SELECT
      pr.id, pr.machine_id, pr.placa_id, pr.quantidade_placas, pr.status,
      pr.iniciado_em, pr.concluido_em, pr.gramas_desperdicadas, pr.material, pr.cor_filamento,
      pr.pecas_por_placa_usada,
      m.nome AS machine_nome,
      pl.nome AS placa_nome, pl.pecas_por_placa,
      COALESCE(fp.count, 0) AS falhas_peca_count,
      COALESCE(fp.gramas, 0) AS falhas_peca_gramas
    FROM producoes pr
    JOIN machines m ON m.id = pr.machine_id
    JOIN placas pl ON pl.id = pr.placa_id
    LEFT JOIN (
      SELECT producao_id,
             COALESCE(SUM(quantidade), 0) AS count,
             COALESCE(SUM(gramas), 0) AS gramas
      FROM falhas_peca GROUP BY producao_id
    ) fp ON fp.producao_id = pr.id
    ORDER BY
      CASE WHEN pr.status = 'em_andamento' THEN 0 ELSE 1 END,
      pr.iniciado_em DESC
    LIMIT 50
  `;
  return NextResponse.json(rows);
}

// Coluna adicionada em 2026-07-29 — guarda o material da produção.
// 2026-11-08: o Guilherme passou a trabalhar SÓ com PETG; toda produção
// nova é gravada como PETG, independente do que a tela enviar.
async function garantirColunaMaterial() {
  await sql`ALTER TABLE producoes ADD COLUMN IF NOT EXISTS material TEXT`;
  await sql`ALTER TABLE producoes ADD COLUMN IF NOT EXISTS cor_filamento TEXT`;
  // 2026-12-08: pecas por placa DESTA producao (botao "Alterar placa" e
  // cargas parciais). Null = usa o padrao da placa (ou o da A2L).
  await sql`ALTER TABLE producoes ADD COLUMN IF NOT EXISTS pecas_por_placa_usada INTEGER`;
}

// 2026-12-08: falhas_peca.quantidade — quantas peças cada registro cobre.
async function garantirColunaQuantidadeFalha() {
  await sql`
    ALTER TABLE falhas_peca
    ADD COLUMN IF NOT EXISTS quantidade INTEGER NOT NULL DEFAULT 1
  `;
}

// Inicia uma nova produção (carregar uma placa em uma máquina).
export async function POST(request: NextRequest) {
  await garantirColunaMaterial();

  const body = await request.json();
  const { machineId, placaId, quantidadePlacas } = body as {
    machineId: number;
    placaId: number;
    quantidadePlacas: number;
    material?: "PLA" | "PETG";
  };

  if (!machineId || !placaId || !quantidadePlacas || quantidadePlacas <= 0) {
    return NextResponse.json(
      { error: "machineId, placaId e quantidadePlacas (> 0) são obrigatórios" },
      { status: 400 }
    );
  }

  // Cor de filamento escolhida na hora de carregar (6X3, Regua, Bolo 10/12).
  // 2026-11-19: pedido do Guilherme - separar estoque de filamento por cor.
  const corEscolhida: CorFilamento | null =
    typeof body.corFilamento === "string" &&
    (CORES_FILAMENTO as readonly string[]).includes(body.corFilamento)
      ? (body.corFilamento as CorFilamento)
      : null;
  const materialNormalizado = "PETG";
  // Trava de segurança — bloqueia o carregamento quando o estoque de
  // filamento da cor (PETG) estiver zerado. Cores não identificáveis no
  // nome ou "colorido" (multicor) nunca são bloqueadas.
  const placaRows = await sql`SELECT nome FROM placas WHERE id = ${placaId}`;
  const nomePlaca = placaRows[0]?.nome as string | undefined;
  if (nomePlaca) {
    const cor = corEscolhida ?? corFilamentoDaPlaca(nomePlaca);
    if (cor && cor !== "colorido") {
      const corParaChecar = (CORES_COM_PETG as readonly string[]).includes(cor)
        ? corPetgDe(cor)
        : cor;
      const estoqueRows = await sql`
        SELECT quantidade_gramas FROM estoque_filamento WHERE cor = ${corParaChecar}
      `;
      const gramas = Number(estoqueRows[0]?.quantidade_gramas ?? 0);
      if (gramas <= 0) {
        return NextResponse.json(
          {
            error: `Estoque de filamento ${labelCorFilamento(corParaChecar)} zerado - nao e possivel carregar essa producao.`,
          },
          { status: 400 }
        );
      }
    }
  }

  const pecasUsadaBruto = Number(body.pecasPorPlacaUsada);
  const pecasUsada =
    Number.isInteger(pecasUsadaBruto) && pecasUsadaBruto > 0 ? pecasUsadaBruto : null;

  const rows = await sql`
    INSERT INTO producoes (machine_id, placa_id, quantidade_placas, status, material, cor_filamento, pecas_por_placa_usada)
    VALUES (${machineId}, ${placaId}, ${quantidadePlacas}, 'em_andamento', ${materialNormalizado}, ${corEscolhida}, ${pecasUsada})
    RETURNING id, machine_id, placa_id, quantidade_placas, status, iniciado_em, concluido_em, material, cor_filamento, pecas_por_placa_usada
  `;

  return NextResponse.json(rows[0], { status: 201 });
}
