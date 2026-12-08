import { NextResponse } from "next/server";
import { createHmac } from "crypto";

export const dynamic = "force-dynamic";

const DURACAO_MS = 12 * 60 * 60 * 1000; // 12h

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const senha = String((body as { senha?: unknown }).senha ?? "");
  const correta = process.env.FINANCEIRO_SENHA || "0102";
  const secret = process.env.AUTH_SESSION_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "Servidor sem segredo configurado" }, { status: 500 });
  }
  if (senha !== correta) {
    return NextResponse.json({ error: "Senha incorreta" }, { status: 401 });
  }
  const exp = String(Date.now() + DURACAO_MS);
  const sig = createHmac("sha256", secret).update("fin:" + exp).digest("hex");
  const res = NextResponse.json({ ok: true });
  res.cookies.set("fin_ok", `${exp}.${sig}`, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: DURACAO_MS / 1000,
  });
  return res;
}
