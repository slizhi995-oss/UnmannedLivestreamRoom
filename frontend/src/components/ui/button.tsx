import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"
import { Slot } from "radix-ui"

// shadcn variants use the existing console design tokens and exact CSS dimensions.
const buttonVariants = cva("btn", {
  variants: {
    variant: { default: "btn-primary", destructive: "btn-danger", outline: "btn-outline", secondary: "btn-primary-soft", ghost: "btn-ghost", link: "btn-ghost" },
    size: { default: "", xs: "btn-sm", sm: "btn-sm", lg: "", icon: "", "icon-xs": "btn-sm", "icon-sm": "btn-sm", "icon-lg": "" },
  },
  defaultVariants: { variant: "default", size: "default" },
})

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(className ?? buttonVariants({ variant, size }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
