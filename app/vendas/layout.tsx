import { Suspense } from "react";
import SkuBusca from "@/components/SkuBusca";

export default function VendasLayout({ children }: { children: React.ReactNode }) {
  return (
    <div>
      <Suspense fallback={null}>
        <SkuBusca />
      </Suspense>
      {children}
    </div>
  );
}
