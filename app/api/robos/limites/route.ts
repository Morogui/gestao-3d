/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { GET as getPrecificacaoProdutos } from "@/app/api/precificacao/produtos/route";
import { ensureRobosTables } from "@/lib/robos/schema";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(new RegExp("[\\u0300-\\u036f]", "g"), "")
    .trim();
}

// Lista os SKUs da Precificacao (ML) com a faixa de preco do robo de promocoes.
export async function GET() {
  await ensureRobosTables();
  const resp = await getPrecificacaoProdutos();
  const lista = (await resp.json()) as any[];
  const lims = (await sql`SELECT sku_norm, preco_min, preco_max FROM robo_promo_limites`) as any[];
  const mapa = new Map(lims.map((l) => [l.sku_norm as string, l]));
  const skus = lista
    .filter((p) => p.sku && p.ativoML !== false)
    .map((p) => {
      const l = mapa.get(norm(p.sku));
      return {
        sku: p.sku as string,
        nome: (p.nome ?? p.titulo ?? "") as string,
        precoML: Number(p.precoVendaML ?? 0),
        margemPct: p.resultadoML ? Number(p.resultadoML.margemPct) : null,
        precoMin: l?.preco_min != null ? Number(l.preco_min) : null,
        precoMax: l?.preco_max != null ? Number(l.preco_max) : null,
      };
    })
    .sort((a, b) => a.sku.localeCompare(b.sku));
  return NextResponse.json({ skus });
}

// Salva (ou limpa) a faixa de um SKU: { sku, precoMin, precoMax } (null = sem limite).
export async function PUT(request: NextRequest) {
  await ensureRobosTables();
  const b = (await request.json()) as { sku?: string; precoMin?: number | null; precoMax?: number | null };
  if (!b.sku) return NextResponse.json({ error: "sku obrigatório" }, { status: 400 });
  const min = b.precoMin != null && Number(b.precoMin) > 0 ? Number(b.precoMin) : null;
  const max = b.precoMax != null && Number(b.precoMax) > 0 ? Number(b.precoMax) : null;
  if (min != null && max != null && min > max) {
    return NextResponse.json({ error: "O preço mínimo não pode ser maior que o máximo" }, { status: 400 });
  }
  if (min == null && max == null) {
    await sql`DELETE FROM robo_promo_limites WHERE sku_norm = ${norm(b.sku)}`;
  } else {
    await sql`
      INSERT INTO robo_promo_limites (sku_norm, sku, preco_min, preco_max, atualizado_em)
      VALUES (${norm(b.sku)}, ${b.sku}, ${min}, ${max}, now())
      ON CONFLICT (sku_norm) DO UPDATE
        SET sku = EXCLUDED.sku, preco_min = EXCLUDED.preco_min, preco_max = EXCLUDED.preco_max, atualizado_em = now()
    `;
  }
  return NextResponse.json({ ok: true });
}
