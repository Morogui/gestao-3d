/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextResponse } from "next/server";
import { getValidMLAccessToken } from "@/lib/ml-auth";

// TEMPORARIA (somente leitura): lista TODAS as promocoes do vendedor (qualquer tipo/status),
// quantos candidatos cada uma tem e um candidato de amostra, para mapear o formato de cada tipo.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const API = "https://api.mercadolibre.com";

async function ml(path: string, token: string) {
  const r = await fetch(API + path, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  let json: any = null;
  try {
    json = await r.json();
  } catch {}
  return { status: r.status, json };
}

export async function GET() {
  const tk = await getValidMLAccessToken();
  if (!tk) return NextResponse.json({ erro: "ML desconectado" }, { status: 400 });
  const lp = await ml(`/seller-promotions/users/${tk.userId}?app_version=v2`, tk.accessToken);
  const promos: any[] = lp.json?.results ?? [];
  const out: any[] = [];
  for (const p of promos) {
    const q = `/seller-promotions/promotions/${p.id}/items?promotion_type=${p.type}&app_version=v2&status=candidate&limit=50`;
    const r = await ml(q, tk.accessToken);
    const res: any[] = r.json?.results ?? [];
    const detalhe = await ml(`/seller-promotions/promotions/${p.id}?promotion_type=${p.type}&app_version=v2`, tk.accessToken);
    out.push({
      id: p.id,
      nome: p.name ?? null,
      tipo: p.type,
      status: p.status,
      inicio: p.start_date ?? null,
      fim: p.finish_date ?? null,
      http: r.status,
      candidatosPrimeiraPagina: res.length,
      paging: r.json?.paging ?? null,
      amostra: res[0] ?? null,
      erro: r.status >= 400 ? JSON.stringify(r.json).slice(0, 200) : null,
      detalheHttp: detalhe.status,
      detalhe: detalhe.status < 400 ? detalhe.json : null,
    });
  }
  return NextResponse.json({ total: promos.length, promos: out });
}
