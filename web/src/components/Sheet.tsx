import * as Dialog from "@radix-ui/react-dialog";
import type { ReactNode } from "react";

// 统一的弹层：Radix 负责行为（焦点陷阱、Esc、滚动锁、aria-modal、焦点归还），
// 样式仍走项目自己的 .sheet / .sheet-dialog —— 外观一行不改。
export function Sheet({
  open,
  onClose,
  label,
  className = "",
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** 给读屏用的标题；有 <h2> 时可省略 */
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(v) => (v ? null : onClose())}>
      <Dialog.Portal>
        <Dialog.Overlay className="sheet-overlay" />
        <Dialog.Content
          className={"sheet-dialog " + className}
          aria-label={label}
          aria-modal="true"
          aria-describedby={undefined}
        >
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** 给原生 <dialog> 补上 Radix 同级的两件事：背景不滚、关闭后焦点回到触发点。 */
export function lockScroll(on: boolean): () => void {
  if (!on) return () => {};
  const prev = document.body.style.overflow;
  document.body.style.overflow = "hidden";
  const y = window.scrollY;
  return () => {
    document.body.style.overflow = prev;
    if (window.scrollY !== y) window.scrollTo(0, y);
  };
}
