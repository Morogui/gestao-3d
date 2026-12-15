import { sql } from "@/lib/db";
import { ensureRobosTables } from "./schema";

// Pedido para o agente 12 (Precificador de Promoção) começar o processo manual no painel do ML.
// Só abre um pedido novo se não houver outro aberto (pendente ou em andamento).
export async function abrirPedidoAgente12(origem: "manual" | "cron"): Promise<{ id: number; novo: boolean }> {
  await ensureRobosTables();
  const abertos = (await sql`
    SELECT id FROM robo_pedidos_agente
    WHERE agente = 'agente-12' AND status IN ('pendente', 'em_andamento')
      AND criado_em > now() - interval '6 hours'
    ORDER BY id DESC LIMIT 1
  `) as any[];
  if (abertos.length) return { id: Number(abertos[0].id), novo: false };
  const msg =
    origem === "manual"
      ? "O robô de promoções rodou agora (manual). Comece o processo no painel do ML: entre nas promoções que o robô deixou de fora, com a mesma lógica de preço, e registre cada entrada no sistema 7x7."
      : "O robô de promoções rodou (agendado). Comece o processo no painel do ML com a mesma lógica de preço e registre cada entrada no sistema 7x7.";
  const ins = (await sql`
    INSERT INTO robo_pedidos_agente (robo_slug, origem, mensagem)
    VALUES ('promocoes-ml', ${origem}, ${msg}) RETURNING id
  `) as any[];
  return { id: Number(ins[0].id), novo: true };
}
