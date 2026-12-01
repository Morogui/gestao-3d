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
  const rows = await sql`
    SELECT
      pr.id, pr.machine_id, pr.placa_id, pr.quantidade_placas, pr.status,
      pr.iniciado_em, pr.concluido_em, pr.gramas_desperdicadas, pr.material, pr.cor_filamento,
      pr.pecas_por_placa_usada, pr.gramas_por_placa_usada, pr.tempo_por_placa_usada_horas,
      m.nome AS machine_nome,
      pl.nome AS placa_nome, pl.pecas_por_placa,
      COALESCE(fp.count, 0) AS falhas_peca_count
    FROM producoes pr
    JOIN machines m ON m.id = pr.machine_id
    JOIN placas pl ON pl.id = pr.placa_id
    LEFT JOIN (
      SELECT producao_id, count(*) AS count FROM falhas_peca GROUP BY producao_id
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
// 2026-12-01: placa PARCIAL — quando não se imprime a placa cheia, guarda
// quantas peças entraram, o tempo e as gramas previstas POR placa nessa
// carga (null = placa cheia, usa o cadastro da placa).
async function garantirColunaMaterial() {
  await sql`ALTER TABLE producoes ADD COLUMN IF NOT EXISTS material TEXT`;
  await sql`ALTER TABLE producoes ADD COLUMN IF NOT EXISTS cor_filamento TEXT`;
  await sql`ALTER TABLE producoes ADD COLUMN IF NOT EXISTS pecas_por_placa_usada NUMERIC`;
  await sql`ALTER TABLE producoes ADD COLUMN IF NOT EXISTS gramas_por_placa_usada NUMERIC`;
  await sql`ALTER TABLE producoes ADD COLUMN IF NOT EXISTS tempo_por_placa_usada_horas NUMERIC`;
}

function numeroPositivoOuNull(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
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
  const placaRows = await sql`SELECT nome, pecas_por_placa FROM placas WHERE id = ${placaId}`;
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

  // Placa parcial: peças / gramas / tempo previstos POR placa nesta carga.
  // Só grava a quantidade de peças se for diferente do cadastro da placa —
  // assim a placa cheia continua com null e nada muda no fluxo normal.
  const pecasCadastro = Number(placaRows[0]?.pecas_por_placa ?? 0);
  let pecasUsada = numeroPositivoOuNull(body.pecasPorPlacaUsada);
  if (pecasUsada !== null && pecasCadastro > 0 && pecasUsada === pecasCadastro) {
    pecasUsada = null;
  }
  const gramasUsada = pecasUsada !== null ? numeroPositivoOuNull(body.gramasPorPlacaUsada) : null;
  const tempoUsada = pecasUsada !== null ? numeroPositivoOuNull(body.tempoPorPlacaUsadaHoras) : null;

  const rows = await sql`
    INSERT INTO producoes (
      machine_id, placa_id, quantidade_placas, status, material, cor_filamento,
      pecas_por_placa_usada, gramas_por_placa_usada, tempo_por_placa_usada_horas
    )
    VALUES (
      ${machineId}, ${placaId}, ${quantidadePlacas}, 'em_andamento', ${materialNormalizado}, ${corEscolhida},
      ${pecasUsada}, ${gramasUsada}, ${tempoUsada}
    )
    RETURNING id, machine_id, placa_id, quantidade_placas, status, iniciado_em, concluido_em, material, cor_filamento,
      pecas_por_placa_usada, gramas_por_placa_usada, tempo_por_placa_usada_horas
  `;

  return NextResponse.json(rows[0], { status: 201 });
}
