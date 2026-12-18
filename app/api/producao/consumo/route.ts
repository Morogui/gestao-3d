import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";

export const dynamic = "force-dynamic";

// Consumo de filamento (aba Produção): quanto já foi impresso com
// sucesso e quanto já foi desperdiçado, em gramas, desde sempre.
//
// "Impresso" tem duas fontes que se somam:
// 1) Calculado automaticamente a partir das produções concluídas, só pra
//    placas com peso/placa (g) já cadastrado (campo
//    `placas.peso_placa_gramas`, editável na tela de Produção) — cresce
//    sozinho a partir de agora, conforme mais placas ganham peso
//    confirmado e mais produções são concluídas.
// 2) Um valor informado manualmente (`consumo_filamento_manual`), pra
//    cobrir tudo que já foi impresso ANTES desse cadastro de peso/placa
//    existir — sem isso, o total ficaria zerado do zero até hoje, o que
//    não reflete a operação real (o Guilherme já roda a operação há um
//    tempo). Editável na tela de Produção (em kg, por ser a unidade mais
//    prática pra declarar um total histórico).
//
// "Desperdiçado" já era rastreado desde a v21 (falha de placa inteira +
// falha de peça avulsa) — aqui somamos os três:
// - `producoes.gramas_desperdicadas`: preenchido quando o operador marca
//   "falha na placa" (aborta a impressão inteira, digita quanto foi
//   perdido).
// - `falhas_peca.gramas`: cada peça individual descartada numa placa que
//   continuou imprimindo normalmente.
// - `perdas_filamento_manual.gramas`: perda avulsa registrada à parte
//   (2026-07-26) — cobre perda que não veio de uma produção rastreada
//   (purga, calibração, filamento emaranhado etc.), com a cor de cada
//   registro (ver /api/producao/perda-filamento).
// Garante a tabela de perdas avulsas antes de consultá-la — evita que
// essa rota (chamada o tempo todo pela aba Produção) quebre com "relation
// does not exist" caso a migração da rota /api/producao/perda-filamento
// ainda não tenha sido criada nesse ambiente. Idempotente e rápida.
async function garantirTabelaPerdaManual() {
  await sql`
    CREATE TABLE IF NOT EXISTS perdas_filamento_manual (
      id SERIAL PRIMARY KEY,
      cor TEXT NOT NULL,
      gramas INTEGER NOT NULL,
      motivo TEXT,
      criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
}

// 2026-12-08: falhas_peca.quantidade — quantas peças cada registro cobre.
async function garantirColunaQuantidadeFalha() {
  await sql`
    ALTER TABLE falhas_peca
    ADD COLUMN IF NOT EXISTS quantidade INTEGER NOT NULL DEFAULT 1
  `;
}

// 2026-12-17 (pedido do Guilherme): desperdício, impresso e taxa de falha
// são MENSAIS. `?mes=AAAA-MM` escolhe o mês; sem o parâmetro vale o mês
// atual (horário de Brasília, UTC-3). Cada registro entra no mês de
// `producoes.concluido_em` (placa concluída ou com falha),
// `falhas_peca.criado_em` e `perdas_filamento_manual.criado_em`.
// O "impresso manual" (consumo_filamento_manual) é um total histórico
// de antes do cadastro de peso/placa e NÃO entra no mês; segue no retorno
// só como referência (`gramasImpressasManual`).
function intervaloDoMes(mesParam: string | null) {
  const agora = new Date(Date.now() - 3 * 60 * 60 * 1000);
  let ano = agora.getUTCFullYear();
  let mes = agora.getUTCMonth() + 1;
  const m = /^(\d{4})-(\d{2})$/.exec(mesParam ?? "");
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) {
    ano = Number(m[1]);
    mes = Number(m[2]);
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  const proxAno = mes === 12 ? ano + 1 : ano;
  const proxMes = mes === 12 ? 1 : mes + 1;
  return {
    mes: `${ano}-${pad(mes)}`,
    inicio: `${ano}-${pad(mes)}-01T00:00:00-03:00`,
    fim: `${proxAno}-${pad(proxMes)}-01T00:00:00-03:00`,
  };
}

export async function GET(request: NextRequest) {
  await garantirTabelaPerdaManual();
  await garantirColunaQuantidadeFalha();

  const { mes, inicio, fim } = intervaloDoMes(
    request.nextUrl.searchParams.get("mes")
  );

  const [
    impressoRows,
    desperdicoPlacaRows,
    desperdicoPecaRows,
    desperdicoManualRows,
    cobertura,
    manualRows,
    falhaRows,
  ] = await Promise.all([
      sql`
        SELECT COALESCE(SUM(pr.quantidade_placas * pl.peso_placa_gramas), 0) AS total
        FROM producoes pr
        JOIN placas pl ON pl.id = pr.placa_id
        WHERE pr.status = 'concluida' AND pl.peso_placa_gramas IS NOT NULL
          AND pr.concluido_em >= ${inicio}::timestamptz
          AND pr.concluido_em < ${fim}::timestamptz
      `,
      sql`
        SELECT COALESCE(SUM(gramas_desperdicadas), 0) AS total
        FROM producoes
        WHERE status = 'falha_placa'
          AND concluido_em >= ${inicio}::timestamptz
          AND concluido_em < ${fim}::timestamptz
      `,
      sql`
        SELECT COALESCE(SUM(gramas), 0) AS total FROM falhas_peca
        WHERE criado_em >= ${inicio}::timestamptz
          AND criado_em < ${fim}::timestamptz
      `,
      sql`
        SELECT COALESCE(SUM(gramas), 0) AS total FROM perdas_filamento_manual
        WHERE criado_em >= ${inicio}::timestamptz
          AND criado_em < ${fim}::timestamptz
      `,
      sql`
        SELECT
          count(*) FILTER (WHERE peso_placa_gramas IS NULL) AS sem_peso,
          count(*) AS total
        FROM placas
        WHERE descontinuada = false
      `,
      sql`
        SELECT gramas_impressas_manual
        FROM consumo_filamento_manual
        ORDER BY id DESC
        LIMIT 1
      `,
      // Taxa de falha real: peças rodadas (concluída ou falha_placa) vs
      // peças com falha. Numa produção com falha_placa a placa inteira é
      // considerada perdida (não credita nada no estoque, então todas as
      // peças daquela placa contam como falha). Numa produção concluída,
      // só as peças avulsas marcadas em falhas_peca contam como falha —
      // o resto foi creditado normalmente no estoque. 2026-12-08: soma a
      // coluna quantidade (um registro pode cobrir várias peças).
      sql`
        SELECT
          COALESCE(SUM(pr.quantidade_placas * pl.pecas_por_placa), 0) AS pecas_rodadas,
          COALESCE(SUM(
            CASE
              WHEN pr.status = 'falha_placa' THEN pr.quantidade_placas * pl.pecas_por_placa
              ELSE COALESCE(fp.count, 0)
            END
          ), 0) AS pecas_com_falha
        FROM producoes pr
        JOIN placas pl ON pl.id = pr.placa_id
        LEFT JOIN (
          SELECT producao_id, COALESCE(SUM(quantidade), 0) AS count
          FROM falhas_peca GROUP BY producao_id
        ) fp ON fp.producao_id = pr.id
        WHERE pr.status IN ('concluida', 'falha_placa')
          AND pr.concluido_em >= ${inicio}::timestamptz
          AND pr.concluido_em < ${fim}::timestamptz
      `,
    ]);

  const gramasImpressasCalculadas = Number(
    (impressoRows as { total: string }[])[0]?.total ?? 0
  );
  const gramasDesperdicadasPlaca = Number(
    (desperdicoPlacaRows as { total: string }[])[0]?.total ?? 0
  );
  const gramasDesperdicadasPeca = Number(
    (desperdicoPecaRows as { total: string }[])[0]?.total ?? 0
  );
  const gramasDesperdicadasManual = Number(
    (desperdicoManualRows as { total: string }[])[0]?.total ?? 0
  );
  const { sem_peso: placasSemPeso, total: totalPlacas } = (
    cobertura as { sem_peso: string; total: string }[]
  )[0];
  const gramasImpressasManual = Number(
    (manualRows as { gramas_impressas_manual: string }[])[0]?.gramas_impressas_manual ?? 0
  );

  const { pecas_rodadas: pecasRodadas, pecas_com_falha: pecasComFalha } = (
    falhaRows as { pecas_rodadas: string; pecas_com_falha: string }[]
  )[0];
  const pecasRodadasNum = Number(pecasRodadas);
  const pecasComFalhaNum = Number(pecasComFalha);
  const gramasDesperdicadasTotal =
    gramasDesperdicadasPlaca + gramasDesperdicadasPeca + gramasDesperdicadasManual;
  // Mensal: só o calculado do mês (o manual é histórico, ver acima).
  const gramasImpressasTotal = gramasImpressasCalculadas;
  const gramasConsumidasTotal = gramasImpressasTotal + gramasDesperdicadasTotal;
  // Taxa de falha REAL da operação (2026-08-15, pedido do Guilherme): por
  // peso de filamento perdido, não por contagem de peças — uma peça grande
  // que falha pesa muito mais que uma pequena, e o que importa pro
  // prejuízo real da operação é o material desperdiçado.
  const percentualFalha =
    gramasConsumidasTotal > 0
      ? (gramasDesperdicadasTotal / gramasConsumidasTotal) * 100
      : 0;
  const percentualImpresso = gramasConsumidasTotal > 0 ? 100 - percentualFalha : 0;
  // Mantido só como referência/comparação — não é mais a taxa oficial.
  const percentualFalhaPecas =
    pecasRodadasNum > 0 ? (pecasComFalhaNum / pecasRodadasNum) * 100 : 0;

  return NextResponse.json({
    mes,
    gramasImpressas: gramasImpressasTotal,
    gramasImpressasCalculadas,
    gramasImpressasManual,
    gramasDesperdicadas: gramasDesperdicadasTotal,
    gramasDesperdicadasPlaca,
    gramasDesperdicadasPeca,
    gramasDesperdicadasManual,
    placasSemPeso: Number(placasSemPeso),
    totalPlacas: Number(totalPlacas),
    pecasRodadas: pecasRodadasNum,
    pecasComFalha: pecasComFalhaNum,
    percentualFalha,
    percentualImpresso,
    percentualFalhaPecas,
  });
}

// Define (valor absoluto, não delta) o total impresso informado
// manualmente — cobre o que já foi impresso antes do cadastro de
// peso/placa existir. Guilherme digita o total que ele sabe que já
// gastou até agora (ex: N kg de spools já consumidos) e o sistema soma
// isso ao que for calculado automaticamente daqui pra frente.
export async function PUT(request: NextRequest) {
  const body = await request.json();
  const { gramasImpressasManual } = body as { gramasImpressasManual: number };

  if (!Number.isFinite(gramasImpressasManual) || gramasImpressasManual < 0) {
    return NextResponse.json(
      { error: "gramasImpressasManual precisa ser um número >= 0" },
      { status: 400 }
    );
  }

  const existing = (await sql`
    SELECT id FROM consumo_filamento_manual ORDER BY id DESC LIMIT 1
  `) as { id: number }[];

  let rows: { gramas_impressas_manual: string }[];
  if (existing.length > 0) {
    rows = (await sql`
      UPDATE consumo_filamento_manual
      SET gramas_impressas_manual = ${gramasImpressasManual}, atualizado_em = now()
      WHERE id = ${existing[0].id}
      RETURNING gramas_impressas_manual
    `) as { gramas_impressas_manual: string }[];
  } else {
    rows = (await sql`
      INSERT INTO consumo_filamento_manual (gramas_impressas_manual)
      VALUES (${gramasImpressasManual})
      RETURNING gramas_impressas_manual
    `) as { gramas_impressas_manual: string }[];
  }

  return NextResponse.json({
    gramasImpressasManual: Number(rows[0].gramas_impressas_manual),
  });
}
