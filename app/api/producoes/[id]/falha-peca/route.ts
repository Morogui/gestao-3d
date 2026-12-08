import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";

export const dynamic = "force-dynamic";

// 2026-12-08: coluna `quantidade` — um registro pode cobrir várias peças
// (ex: "falhou em 3 peças, 125 g no total"). Antes cada registro contava
// como 1 peça. Registros antigos ficam com quantidade = 1.
async function garantirColunaQuantidade() {
  await sql`
    ALTER TABLE falhas_peca
    ADD COLUMN IF NOT EXISTS quantidade INTEGER NOT NULL DEFAULT 1
  `;
}

// Registra a falha de uma ou mais peças dentro de uma placa que continua
// imprimindo normalmente (não encerra a produção — isso é diferente de
// "falha na placa", que aborta tudo). As peças perdidas são descontadas do
// estoque creditado quando a produção for marcada como concluída.
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const id = Number(params.id);
  if (!Number.isInteger(id)) {
    return NextResponse.json({ error: "id inválido" }, { status: 400 });
  }
  await garantirColunaQuantidade();

  const body = await request.json();
  const { pecaDescricao, gramas, quantidade } = body as {
    pecaDescricao?: string;
    gramas?: number;
    quantidade?: number;
  };

  const qtd = Math.floor(Number(quantidade ?? 1));
  if (!Number.isFinite(qtd) || qtd < 1) {
    return NextResponse.json(
      { error: "quantidade precisa ser um inteiro >= 1" },
      { status: 400 }
    );
  }

  const producaoRows = await sql`
    SELECT id FROM producoes WHERE id = ${id} AND status = 'em_andamento'
  `;
  if (producaoRows.length === 0) {
    return NextResponse.json(
      { error: "produção não encontrada ou não está em andamento" },
      { status: 404 }
    );
  }

  // Descrição virou opcional: se vier vazia, usa um texto padrão.
  const descricao =
    pecaDescricao && pecaDescricao.trim()
      ? pecaDescricao.trim()
      : `${qtd} peça(s) com falha`;

  const rows = await sql`
    INSERT INTO falhas_peca (producao_id, peca_descricao, gramas, quantidade)
    VALUES (${id}, ${descricao}, ${gramas ?? 0}, ${qtd})
    RETURNING id, producao_id, peca_descricao, gramas, quantidade, criado_em
  `;

  return NextResponse.json(rows[0], { status: 201 });
}

// Lista as falhas de peça já registradas pra essa produção (usada pro
// card da impressora mostrar o histórico da placa em andamento).
export async function GET(
  _request: NextRequest,
  { params }: { params: { id: string } }
) {
  const id = Number(params.id);
  if (!Number.isInteger(id)) {
    return NextResponse.json({ error: "id inválido" }, { status: 400 });
  }
  await garantirColunaQuantidade();

  const rows = await sql`
    SELECT id, producao_id, peca_descricao, gramas, quantidade, criado_em
    FROM falhas_peca
    WHERE producao_id = ${id}
    ORDER BY criado_em DESC
  `;

  return NextResponse.json(rows);
}
