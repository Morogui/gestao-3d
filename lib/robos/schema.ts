import { sql } from "@/lib/db";

// Estrutura comum dos robos (2026-12-07). Todo robo tem:
// - uma linha em `robos` (liga/desliga, modo, config, ultimo resumo);
// - um log em `robo_acoes` (cada coisa que ele fez ou propoe fazer, com
//   antes/depois, motivo e como desfazer);
// - um historico de rodadas em `robo_execucoes`.
// Modos: 'simulacao' (so propoe; voce aprova na aba Robos) e 'autonomo'
// (executa sozinho dentro das travas da config).

export type ModoRobo = "simulacao" | "autonomo";
export type StatusAcao = "proposta" | "executada" | "recusada" | "erro" | "desfeita";

export interface RoboRow {
  slug: string;
  nome: string;
  descricao: string | null;
  ativo: boolean;
  modo: ModoRobo;
  config: Record<string, unknown>;
  ultima_execucao: string | null;
  ultimo_resumo: Record<string, unknown> | null;
}

export interface AcaoRow {
  id: number;
  robo_slug: string;
  criado_em: string;
  tipo: string;
  alvo: string;
  sku: string | null;
  titulo: string | null;
  promocao_id: string | null;
  promocao_nome: string | null;
  promocao_tipo: string | null;
  preco_atual: string | null;
  preco_proposto: string | null;
  margem_ref: string | null;
  margem_nova: string | null;
  motivo: string | null;
  status: StatusAcao;
  detalhes: Record<string, unknown> | null;
  desfazer: Record<string, unknown> | null;
  decidido_em: string | null;
}

export const CONFIG_PADRAO_PROMOCOES_ML = {
  // Desconto maximo permitido (09/12/2026): ate quantos % ABAIXO do preco a anunciar
  // (ou do preco precificado, se nao houver) o robo pode entrar numa promocao quando
  // o ML nao aceita o preco a anunciar. 0 = nunca desce do preco a anunciar.
  // Cada SKU pode ter o proprio valor (coluna desc_max_pct em robo_promo_limites).
  desconto_max_pct: 0,
  // Desconto maximo especifico para OFERTA RELAMPAGO (LIGHTNING). Pode ser maior que o geral.
  // Em LIGHTNING vale o maior entre este e o desconto do SKU/geral.
  desconto_max_relampago_pct: 0,
  // (legado) trava relativa de margem; nao e mais usada pelo robo.
  trava_pp: 4,
  // Piso absoluto: nunca entra com margem abaixo disso.
  piso_margem_pct: 0,
  // So estes tipos de promocao (o ML define o preco nos demais).
  tipos_permitidos: ["DEAL", "SELLER_CAMPAIGN", "PRICE_DISCOUNT", "LIGHTNING", "DOD"],
  max_acoes_por_execucao: 40,
  max_itens_por_promocao: 300,
};

let pronto = false;

export async function ensureRobosTables() {
  if (pronto) return;
  await sql`
    CREATE TABLE IF NOT EXISTS robos (
      slug TEXT PRIMARY KEY,
      nome TEXT NOT NULL,
      descricao TEXT,
      ativo BOOLEAN NOT NULL DEFAULT true,
      modo TEXT NOT NULL DEFAULT 'simulacao',
      config JSONB NOT NULL DEFAULT '{}'::jsonb,
      ultima_execucao TIMESTAMPTZ,
      ultimo_resumo JSONB,
      atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS robo_acoes (
      id SERIAL PRIMARY KEY,
      robo_slug TEXT NOT NULL,
      criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
      tipo TEXT NOT NULL,
      alvo TEXT NOT NULL,
      sku TEXT,
      titulo TEXT,
      promocao_id TEXT,
      promocao_nome TEXT,
      promocao_tipo TEXT,
      preco_atual NUMERIC,
      preco_proposto NUMERIC,
      margem_ref NUMERIC,
      margem_nova NUMERIC,
      motivo TEXT,
      status TEXT NOT NULL DEFAULT 'proposta',
      detalhes JSONB,
      desfazer JSONB,
      decidido_em TIMESTAMPTZ
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS robo_acoes_slug_idx ON robo_acoes (robo_slug, criado_em DESC)`;
  await sql`
    CREATE TABLE IF NOT EXISTS robo_execucoes (
      id SERIAL PRIMARY KEY,
      robo_slug TEXT NOT NULL,
      iniciado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
      terminou_em TIMESTAMPTZ,
      origem TEXT NOT NULL,
      modo TEXT NOT NULL,
      resumo JSONB,
      erro TEXT
    )
  `;
  // Faixa de preco por SKU que o robo de promocoes pode trabalhar
  // (preco_min = "Preco a anunciar"; preco_max = teto opcional;
  //  desc_max_pct = desconto maximo permitido so para este SKU).
  await sql`
    CREATE TABLE IF NOT EXISTS robo_promo_limites (
      sku_norm TEXT PRIMARY KEY,
      sku TEXT NOT NULL,
      preco_min NUMERIC(12,2),
      preco_max NUMERIC(12,2),
      atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  await sql`ALTER TABLE robo_promo_limites ADD COLUMN IF NOT EXISTS desc_max_pct NUMERIC(5,2)`;
  // Preço que o robô deve usar só em OFERTA RELÂMPAGO (LIGHTNING) para este SKU (vazio = usa o Preço a anunciar).
  await sql`ALTER TABLE robo_promo_limites ADD COLUMN IF NOT EXISTS preco_relampago NUMERIC(12,2)`;
  // Pedidos para o agente 12 (Precificador de Promoção): cada vez que o robô roda, o sistema abre um pedido
  // 'pendente'. O agente vê, marca 'em_andamento' e, ao terminar, 'concluido' com um resumo.
  await sql`
    CREATE TABLE IF NOT EXISTS robo_pedidos_agente (
      id SERIAL PRIMARY KEY,
      criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
      robo_slug TEXT NOT NULL,
      agente TEXT NOT NULL DEFAULT 'agente-12',
      origem TEXT NOT NULL,
      mensagem TEXT,
      status TEXT NOT NULL DEFAULT 'pendente',
      iniciado_em TIMESTAMPTZ,
      concluido_em TIMESTAMPTZ,
      resumo JSONB
    )
  `;
  const cfg = JSON.stringify(CONFIG_PADRAO_PROMOCOES_ML);
  await sql`
    INSERT INTO robos (slug, nome, descricao, ativo, modo, config)
    VALUES (
      'promocoes-ml',
      'Promoções Mercado Livre',
      'Entra nas promoções do ML pelo preço a anunciar e, só se o ML não aceitar, até o desconto máximo que você liberar.',
      true, 'simulacao', ${cfg}::jsonb
    )
    ON CONFLICT (slug) DO NOTHING
  `;
  pronto = true;
}
