import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { ensureRobosTables } from "@/lib/robos/schema";

export const dynamic = "force-dynamic";

interface EntradaIn {
  anuncio: string; // MLB...
  sku?: string;
  titulo?: string;
  promocao_id?: string;
  promocao_nome: string;
  promocao_tipo?: string;
  preco: number; // preço em que entrou
  preco_cheio?: number;
  margem_pct?: number; // margem no preço em que entrou
  margem_ref_pct?: number; // margem no preço ML (referência)
  promo_inicio?: string; // data/hora ISO ou texto
  promo_fim?: string;
  observacao?: string;
  pedido_id?: number;
}

// O agente 12 registra aqui cada promoção em que entrou pelo painel do ML.
// Cada entrada vira uma linha em robo_acoes (status 'executada', origem 'agente-12'), junto com as do robô.
// Protegida pela sessão (o agente usa o portal já logado no 7x7).
export async function POST(request: NextRequest) {
  await ensureRobosTables();
  const body = (await request.json().catch(() => null)) as { entradas?: EntradaIn[] } | null;
  const lista = body?.entradas ?? [];
  if (!Array.isArray(lista) || lista.length === 0) {
    return NextResponse.json({ error: "envie { entradas: [...] }" }, { status: 400 });
  }
  const gravadas: number[] = [];
  for (const e of lista) {
    if (!e.anuncio || !e.promocao_nome || !(Number(e.preco) > 0)) continue;
    const detalhes = {
      origem: "agente-12",
      promo_inicio: e.promo_inicio ?? null,
      promo_fim: e.promo_fim ?? null,
      preco_cheio: e.preco_cheio ?? null,
      observacao: e.observacao ?? null,
      pedido_id: e.pedido_id ?? null,
    };
    const desfazer = e.promocao_id
      ? {
          method: "DELETE",
          path: `/seller-promotions/items/${e.anuncio}?promotion_id=${e.promocao_id}&promotion_type=${e.promocao_tipo ?? ""}&app_version=v2`,
        }
      : null;
    const margemNova = e.margem_pct != null ? Number(e.margem_pct) : null;
    const margemRef = e.margem_ref_pct != null ? Number(e.margem_ref_pct) : null;
    const motivo = `Entrou pelo painel do ML (agente 12) em ${Number(e.preco).toFixed(2).replace(".", ",")}${
      e.observacao ? `; ${e.observacao}` : ""
    }`;
    const ins = (await sql`
      INSERT INTO robo_acoes
        (robo_slug, tipo, alvo, sku, titulo, promocao_id, promocao_nome, promocao_tipo,
         preco_atual, preco_proposto, margem_ref, margem_nova, motivo, status, detalhes, desfazer, decidido_em)
      VALUES
        ('promocoes-ml', 'entrar_promocao', ${e.anuncio}, ${e.sku ?? null}, ${e.titulo ?? null},
         ${e.promocao_id ?? null}, ${e.promocao_nome}, ${e.promocao_tipo ?? null},
         ${e.preco_cheio ?? null}, ${Number(e.preco)}, ${margemRef}, ${margemNova}, ${motivo}, 'executada',
         ${JSON.stringify(detalhes)}::jsonb, ${desfazer ? JSON.stringify(desfazer) : null}::jsonb, now())
      RETURNING id
    `) as any[];
    gravadas.push(Number(ins[0].id));
  }
  return NextResponse.json({ ok: true, gravadas });
}
