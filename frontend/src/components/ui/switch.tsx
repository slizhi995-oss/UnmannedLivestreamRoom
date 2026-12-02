import * as React from "react"
import { cn } from "@/lib/utils"
import { Label } from "@/components/ui/label"

type SwitchFieldProps = Omit<React.ComponentProps<"input">, "type"> & {
  label: React.ReactNode
  labelId?: string
  reverse?: boolean
}

function SwitchField({
  id,
  label,
  labelId,
  reverse = false,
  className,
  ...props
}: SwitchFieldProps) {
  return (
    <Label className={cn("switch-item", reverse && "switch-item-reverse", className)} htmlFor={id}>
      <span className="switch-control">
        <input
          type="checkbox"
          id={id}
          role="switch"
          data-slot="switch"
          className="switch-input"
          {...props}
        />
        <span className="switch-track" aria-hidden="true">
          <span className="switch-thumb" />
        </span>
      </span>
      <span className="switch-label" id={labelId}>{label}</span>
    </Label>
  )
}

export { SwitchField }
