import type { ReactNode } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Sobrepõe a largura padrão (`sm:max-w-lg`) — ex.: "sm:max-w-3xl" para conteúdo mais largo (tabelas, JSON). */
  className?: string;
}

/**
 * Primitivo genérico de modal, sobre o Dialog do shadcn/ui — fecha ao clicar
 * fora, no X ou em Esc, sem persistir nada (quem chama decide o que fazer com
 * as alterações locais ao fechar).
 */
export function Modal({ title, onClose, children, className }: ModalProps) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={cn("max-h-[85vh] overflow-y-auto sm:max-w-lg", className)}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}
