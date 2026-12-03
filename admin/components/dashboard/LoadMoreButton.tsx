"use client";

import { Button } from "@/components/ui/button";
import { RefreshCwIcon } from "lucide-react";

// Listelerin altında: daha eski kayıtları yükler. Gösterilecek başka kayıt yoksa hiç çizilmez.
export function LoadMoreButton({
  hasMore,
  isLoading,
  onClick,
  label = "Daha fazla yükle",
}: {
  hasMore: boolean;
  isLoading?: boolean;
  onClick: () => void;
  label?: string;
}) {
  if (!hasMore) return null;
  return (
    <div className="flex justify-center pt-2">
      <Button variant="outline" size="sm" onClick={onClick} disabled={isLoading}>
        {isLoading && <RefreshCwIcon className="size-4 animate-spin me-2" />}
        {label}
      </Button>
    </div>
  );
}
