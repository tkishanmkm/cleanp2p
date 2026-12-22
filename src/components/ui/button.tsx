'use client';

import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";
import { useOptionalI18n } from "@/context/i18n-context";

const buttonVariants = cva(
  "inline-flex min-w-0 max-w-full items-center justify-center whitespace-normal break-words rounded-md text-sm font-medium ring-offset-background transition-colors motion-safe:transition-transform motion-safe:duration-150 motion-safe:active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 [overflow-wrap:anywhere]",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        destructive: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        outline: "border border-input bg-background hover:bg-accent hover:text-accent-foreground",
        secondary: "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost: "hover:bg-accent hover:text-accent-foreground",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-auto min-h-10 px-4 py-2",
        sm: "h-auto min-h-9 rounded-md px-3",
        lg: "h-auto min-h-11 px-8 py-2",
        icon: "h-10 w-10",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  }
);

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> { asChild?: boolean }

const localizeChild = (child: React.ReactNode, translateText: (value: string) => string): React.ReactNode => {
  if (typeof child === "string") return <span className="min-w-0 max-w-full whitespace-normal [overflow-wrap:anywhere]">{translateText(child)}</span>;
  if (Array.isArray(child)) {
    return React.Children.map(child, (nestedChild) => localizeChild(nestedChild, translateText));
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(child) && child.props.children !== undefined) {
    return React.cloneElement(child, { children: localizeChildren(child.props.children, translateText) });
  }
  return child;
};

// Preserve a single React element as a single element. Radix Slot requires this
// for Button asChild; React.Children.map() would turn a single <Link> into an
// array and trigger "Slot failed to slot onto its children" at runtime.
const localizeChildren = (children: React.ReactNode, translateText: (value: string) => string): React.ReactNode =>
  Array.isArray(children)
    ? React.Children.map(children, (child) => localizeChild(child, translateText))
    : localizeChild(children, translateText);

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, children, title, 'aria-label': ariaLabel, ...props }, ref) => {
    const { translateText } = useOptionalI18n();
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        title={typeof title === 'string' ? translateText(title) : title}
        aria-label={typeof ariaLabel === 'string' ? translateText(ariaLabel) : ariaLabel}
        {...props}
      >
        {localizeChildren(children, translateText)}
      </Comp>
    );
  }
);
Button.displayName = "Button";

export { Button, buttonVariants };
