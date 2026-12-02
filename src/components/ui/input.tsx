'use client';

import * as React from "react";
import { cn } from "@/lib/utils";
import { useOptionalI18n } from "@/context/i18n-context";

export type InputProps = React.ComponentProps<"input">;

const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, placeholder, title, 'aria-label': ariaLabel, ...props }, ref) => {
    const { translateText } = useOptionalI18n();
    return (
      <input
        type={type}
        className={cn(
          "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-base ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
          className
        )}
        ref={ref}
        placeholder={typeof placeholder === 'string' ? translateText(placeholder) : placeholder}
        title={typeof title === 'string' ? translateText(title) : title}
        aria-label={typeof ariaLabel === 'string' ? translateText(ariaLabel) : ariaLabel}
        {...props}
      />
    );
  }
);
Input.displayName = "Input";

export { Input };
