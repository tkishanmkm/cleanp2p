
"use client";

import { DashboardHeader } from "@/components/dashboard/header";
import { Footer } from "@/components/layout/footer";
import { usePathname } from 'next/navigation';
import { cn } from "@/lib/utils";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const isTradePage = pathname.startsWith('/trade/');

  return (
    <div className={cn(
        "flex flex-col w-full",
        isTradePage ? "h-screen" : "min-h-screen"
      )}
    >
      <DashboardHeader />
      <main className={cn(
        "flex-1 flex min-w-0 max-w-full flex-col overflow-x-clip bg-secondary/30",
        isTradePage ? "overflow-hidden min-h-0" : "min-w-0 w-full max-w-full gap-4 p-2 sm:p-4 lg:p-6"
      )}>
        {children}
      </main>
      {!isTradePage && <Footer />}
    </div>
  );
}
