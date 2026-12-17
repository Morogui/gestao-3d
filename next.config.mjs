/** @type {import('next').NextConfig} */
const nextConfig = {
  // Trava da baixa automatica de estoque (2026-12-17). Simulacao (?simular) continua funcionando.
  // Para destravar, apague este bloco "rewrites".
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: "/api/estoque/sincronizar-vendas",
          missing: [{ type: "query", key: "simular" }],
          destination: "/api/estoque/baixa-travada",
        },
      ],
    };
  },
};

export default nextConfig;
