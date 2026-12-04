import { Suspense } from "react";
import SkuBusca from "@/components/SkuBusca";
import ResumoMargem from "@/components/ResumoMargem";

export default function VendasLayout({ children }: { children: React.ReactNode }) {
  return (
    <div>
      <Suspense fallback={null}>
        <SkuBusca />
      </Suspense>
      <Suspense fallback={null}>
        <ResumoMargem />
      </Suspense>
      {children}
    </div>
  );
}
