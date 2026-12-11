/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextResponse } from "next/server";
import { getValidMLAccessToken } from "@/lib/ml-auth";

// Somente leitura: lista as promoções do ML que ainda têm anúncios candidatos (que ainda não entraram).
// A tela de Robôs usa isso para avisar "tem promoção para entrar".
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
  if (lp.status >= 400) return NextResponse.json({ erro: `ML HTTP ${lp.status}` }, { status: 502 });
  // Cupons do vendedor (SELLER_COUPON_CAMPAIGN) são criados pelo próprio Guilherme, não são promoções para entrar.
  const promos: any[] = (lp.json?.results ?? []).filter(
    (p: any) => ["started", "pending"].includes(p.status) && p.type !== "SELLER_COUPON_CAMPAIGN"
  );
  const lista = await Promise.all(
    promos.map(async (p) => {
      // O "total" do ML conta todos os itens da promoção (inclusive os que já entraram),
      // então conto só os itens com status "candidate" percorrendo as páginas.
      let candidatos = 0;
      let after: string | null = null;
      let maisDe = false;
      for (let pg = 0; pg < 8; pg++) {
        const r = await ml(
          `/seller-promotions/promotions/${p.id}/items?promotion_type=${p.type}&app_version=v2&status=candidate&limit=50` +
            (after ? `&search_after=${encodeURIComponent(after)}` : ""),
          tk.accessToken
        );
        const lote: any[] = r.json?.results ?? [];
        candidatos += lote.filter((x: any) => x.status === "candidate").length;
        after = r.json?.paging?.searchAfter ?? r.json?.paging?.search_after ?? null;
        if (!after || lote.length === 0) break;
        if (pg === 7) maisDe = true;
      }
      return {
        id: String(p.id),
        nome: String(p.name ?? p.id),
        tipo: String(p.type ?? ""),
        status: String(p.status ?? ""),
        fim: p.finish_date ?? null,
        candidatos,
        maisDe,
      };
    })
  );
  const comCandidatos = lista.filter((x) => x.candidatos > 0).sort((a, b) => b.candidatos - a.candidatos);
  return NextResponse.json({
    promocoes: comCandidatos,
    totalCandidatos: comCandidatos.reduce((s, x) => s + x.candidatos, 0),
  });
}
