import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"
import { Slot } from "radix-ui"

const badgeVariants = cva("badge", {
  variants: { variant: { default: "badge-neutral", secondary: "badge-info", destructive: "badge-danger", outline: "badge-neutral", ghost: "badge-neutral", link: "badge-info" } },
  defaultVariants: { variant: "default" },
})

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(className ?? badgeVariants({ variant }))}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
