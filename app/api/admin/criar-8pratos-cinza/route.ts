import { NextResponse } from "next/server";
import { sql } from "@/lib/db";

export const dynamic = "force-dynamic";

// Rota temporária (2026-11-29): cria a placa "Suporte 8 Pratos (Cinza)"
// copiando os dados da placa Branco (id 26) e o vínculo sku_placa.
// Idempotente. Remover depois de rodar.
export async function GET() {
  const nome = "Suporte 8 Pratos (Cinza)";
  const sku = "SUPORTE 8 PRATOS CINZA";
  const existente = (await sql`SELECT id FROM placas WHERE nome = ${nome}`) as { id: number }[];
  let id: number;
  let criada = false;
  if (existente.length > 0) {
    id = existente[0].id;
  } else {
    const num = (await sql`SELECT COALESCE(MAX(numero), 0) + 1 AS n FROM placas`) as { n: number }[];
    const rows = (await sql`
      INSERT INTO placas (
        numero, nome, tipo, sku_ou_kit, pecas_por_placa, tempo_placa_horas,
        tier, descontinuada, peso_placa_gramas
      )
      SELECT ${num[0].n}, ${nome}, tipo, ${sku}, pecas_por_placa, tempo_placa_horas,
             tier, false, peso_placa_gramas
      FROM placas WHERE id = 26
      RETURNING id
    `) as { id: number }[];
    id = rows[0].id;
    criada = true;
  }
  await sql`
    INSERT INTO estoque_placas (placa_id, quantidade_pecas) VALUES (${id}, 0)
    ON CONFLICT (placa_id) DO NOTHING
  `;
  const vinc = (await sql`SELECT 1 FROM sku_placa WHERE sku = ${sku} AND placa_id = ${id}`) as unknown[];
  if (vinc.length === 0) {
    await sql`INSERT INTO sku_placa (sku, placa_id, pecas_por_unidade) VALUES (${sku}, ${id}, 1)`;
  }
  return NextResponse.json({ ok: true, id, criada });
}
