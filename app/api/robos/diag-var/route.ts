/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextResponse } from "next/server";
import { getValidMLAccessToken } from "@/lib/ml-auth";

// TEMPORARIA (somente leitura): mostra por que anuncios aparecem "sem SKU" nas promocoes.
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
  const promos: any[] = (lp.json?.results ?? []).filter((p: any) => ["started", "pending"].includes(p.status));
  const semSku: any[] = [];
  const porPromo: any[] = [];
  const vistos = new Set<string>();
  for (const p of promos) {
    const q = `/seller-promotions/promotions/${p.id}/items?promotion_type=${p.type}&app_version=v2&status=candidate&limit=50`;
    const r = await ml(q, tk.accessToken);
    const cands: any[] = r.json?.results ?? [];
    porPromo.push({ id: p.id, nome: p.name, tipo: p.type, status: p.status, candidatos: cands.length, http: r.status });
    const ids = cands.map((c) => c.id).filter((i) => !vistos.has(i));
    ids.forEach((i) => vistos.add(i));
    for (let i = 0; i < ids.length; i += 20) {
      const lote = ids.slice(i, i + 20);
      const it = await ml(`/items?ids=${lote.join(",")}&attributes=id,title,seller_custom_field,variations,attributes,user_product_id,catalog_listing`, tk.accessToken);
      if (!Array.isArray(it.json)) continue;
      for (const e of it.json) {
        const b = e?.body;
        if (!b?.id) continue;
        const sku = b.seller_custom_field || (b.attributes ?? []).find((a: any) => a?.id === "SELLER_SKU")?.value_name;
        const vars = Array.isArray(b.variations) ? b.variations : [];
        const skusVar = vars.map((v: any) => v.seller_custom_field || (v.attributes ?? []).find((a: any) => a?.id === "SELLER_SKU")?.value_name || null);
        if (!sku && !skusVar.some(Boolean)) {
          semSku.push({
            id: b.id,
            titulo: b.title,
            promo: p.name,
            tipo: p.type,
            nVariacoes: vars.length,
            userProductId: b.user_product_id ?? null,
            varAmostra: vars.slice(0, 2).map((v: any) => ({ id: v.id, up: v.user_product_id ?? null, scf: v.seller_custom_field ?? null, attrs: (v.attributes ?? []).map((a: any) => a.id) })),
            attrsItem: (b.attributes ?? []).map((a: any) => a.id).slice(0, 12),
          });
        }
      }
    }
  }
  return NextResponse.json({ promos: porPromo, semSku: semSku.slice(0, 15), totalSemSku: semSku.length });
}
