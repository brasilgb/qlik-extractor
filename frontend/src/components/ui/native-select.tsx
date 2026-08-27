import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * `<select>` nativo estilizado como os demais controles do shadcn/ui, para os
 * poucos lugares onde precisamos do elemento HTML de verdade (ex.: testes
 * usando `userEvent.selectOptions`, que só funciona com um `<select>` real —
 * o `Select` do shadcn é baseado em Radix e não renderiza um).
 */
function NativeSelect({ className, children, ...props }: React.ComponentProps<"select">) {
  return (
    <select
      data-slot="native-select"
      className={cn(
        "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80",
        className
      )}
      {...props}
    >
      {children}
    </select>
  );
}

export { NativeSelect };
