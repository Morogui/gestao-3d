import { NextRequest, NextResponse } from "next/server";
import { ML_API_BASE } from "@/lib/mercadolivre";
import { getValidMLAccessToken } from "@/lib/ml-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Rota TEMPORÁRIA (2026-12-04) — pedido do Guilherme: varrer todos os
// anúncios do ML e trocar "3D"/"PLA" por "PETG" (material). GET lista o
// que casa; POST aplica as alterações. Remover depois de usar.
const RE = /3d|\bpla\b/i;

async function ml(path: string, token: string, init?: RequestInit) {
  const r = await fetch(`${ML_API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    cache: "no-store",
  });
  let data: unknown = null;
  try {
    data = await r.json();
  } catch {}
  return { status: r.status, data };
}

function trechos(texto: string): string[] {
  const out: string[] = [];
  const re = /3d|\bpla\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(texto)) && out.length < 8) {
    out.push(texto.slice(Math.max(0, m.index - 40), m.index + 40).replace(/\s+/g, " "));
  }
  return out;
}

export async function GET(request: NextRequest) {
  const auth = await getValidMLAccessToken();
  if (!auth) return NextResponse.json({ error: "ML não conectado" }, { status: 401 });
  const { accessToken, userId } = auth;
  const offset = Number(request.nextUrl.searchParams.get("offset") || "0");
  const limit = Number(request.nextUrl.searchParams.get("limit") || "25");

  const lista = await ml(
    `/users/${userId}/items/search?status=active&limit=${limit}&offset=${offset}`,
    accessToken
  );
  const d = lista.data as { results?: string[]; paging?: { total: number } };
  const ids = d.results || [];
  const total = d.paging?.total ?? 0;

  const resultados = await Promise.all(
    ids.map(async (id) => {
      const [it, desc] = await Promise.all([
        ml(`/items/${id}`, accessToken),
        ml(`/items/${id}/description`, accessToken),
      ]);
      const item = it.data as {
        title?: string;
        attributes?: { id: string; name: string; value_name: string | null }[];
        variations?: { attributes?: { id: string; value_name: string | null }[]; attribute_combinations?: { id: string; value_name: string | null }[] }[];
      };
      const texto = ((desc.data as { plain_text?: string })?.plain_text) || "";
      const attrs = (item.attributes || [])
        .filter((a) => RE.test(a.value_name || "") || /material/i.test(a.id) || /material/i.test(a.name || ""))
        .map((a) => ({ id: a.id, name: a.name, value: a.value_name }));
      const attrMatch = attrs.some((a) => RE.test(a.value || ""));
      return {
        id,
        title: item.title,
        tituloMatch: RE.test(item.title || ""),
        attrs,
        attrMatch,
        descMatch: RE.test(texto),
        trechos: trechos(texto),
        descLen: texto.length,
      };
    })
  );
  return NextResponse.json({ total, offset, limit, resultados });
}

// body: { updates: [{ id, description?: string, attributes?: [{id, value_name}] }] }
export async function POST(request: NextRequest) {
  const auth = await getValidMLAccessToken();
  if (!auth) return NextResponse.json({ error: "ML não conectado" }, { status: 401 });
  const body = (await request.json()) as {
    updates: { id: string; description?: string; attributes?: { id: string; value_name: string }[] }[];
  };
  const out: unknown[] = [];
  for (const u of body.updates || []) {
    const r: Record<string, unknown> = { id: u.id };
    if (typeof u.description === "string") {
      const x = await ml(`/items/${u.id}/description?api_version=2`, auth.accessToken, {
        method: "PUT",
        body: JSON.stringify({ plain_text: u.description }),
      });
      r.desc = x.status;
      if (x.status >= 300) r.descErr = x.data;
    }
    if (u.attributes && u.attributes.length) {
      const x = await ml(`/items/${u.id}`, auth.accessToken, {
        method: "PUT",
        body: JSON.stringify({ attributes: u.attributes }),
      });
      r.attr = x.status;
      if (x.status >= 300) r.attrErr = x.data;
    }
    out.push(r);
  }
  return NextResponse.json({ out });
}
