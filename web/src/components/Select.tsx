import * as SelectPrimitive from "@radix-ui/react-select";

export interface Option {
  value: string;
  label: string;
}

/**
 * 下拉框：外观走统一的 Liquid Glass .dd / .dd-btn / .dd-item，
 * 行为由 Radix Select 接管 —— 方向键、Home/End、首字母跳转、
 * 长列表滚动、弹层自动翻转、Checkmark 指示一致对齐。
 */
export default function Select({
  value,
  options,
  onChange,
  placeholder = "请选择",
  className = "",
  ariaLabel,
  onOpenChange,
}: {
  value: string;
  options: Option[];
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
  /** 展开/收起回调：外层据此决定「这次点外面」先收起下拉还是连面板一起收 */
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <div className={"dd " + className}>
      <SelectPrimitive.Root
        value={value || undefined}
        onValueChange={onChange}
        onOpenChange={onOpenChange}
      >
        <SelectPrimitive.Trigger className="dd-btn" aria-label={ariaLabel}>
          <SelectPrimitive.Value placeholder={placeholder} />
          <SelectPrimitive.Icon className="dd-caret" aria-hidden="true">
            <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="m3 4.5 3 3 3-3" />
            </svg>
          </SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>

        <SelectPrimitive.Portal>
          <SelectPrimitive.Content
            className="dd-menu dd-pop"
            position="popper"
            sideOffset={6}
            collisionPadding={10}
          >
            <SelectPrimitive.Viewport>
              {options.map((o) => (
                <SelectPrimitive.Item key={o.value} value={o.value} className="dd-item">
                  <SelectPrimitive.ItemText>{o.label}</SelectPrimitive.ItemText>
                  <SelectPrimitive.ItemIndicator className="dd-check" aria-hidden="true">
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M3.5 8.5 6.5 11.5 12.5 5" />
                    </svg>
                  </SelectPrimitive.ItemIndicator>
                </SelectPrimitive.Item>
              ))}
            </SelectPrimitive.Viewport>
          </SelectPrimitive.Content>
        </SelectPrimitive.Portal>
      </SelectPrimitive.Root>
    </div>
  );
}
