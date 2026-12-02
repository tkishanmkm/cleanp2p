'use client';

import React from 'react';
import NextLink from 'next/link';
import { useOptionalI18n } from '@/context/i18n-context';

type LocalizedAttributes = { title?: string; 'aria-label'?: string; 'aria-description'?: string };
function useTranslatedAttributes<T extends LocalizedAttributes>(props: T): T {
  const { translateText } = useOptionalI18n();
  return { ...props, title: typeof props.title === 'string' ? translateText(props.title) : props.title, 'aria-label': typeof props['aria-label'] === 'string' ? translateText(props['aria-label']) : props['aria-label'], 'aria-description': typeof props['aria-description'] === 'string' ? translateText(props['aria-description']) : props['aria-description'] };
}

export const LocalizedInput = React.forwardRef<HTMLInputElement, React.ComponentPropsWithoutRef<'input'>>((props, ref) => {
  const { translateText } = useOptionalI18n();
  return <input {...useTranslatedAttributes(props)} ref={ref} placeholder={typeof props.placeholder === 'string' ? translateText(props.placeholder) : props.placeholder} />;
});
LocalizedInput.displayName = 'LocalizedInput';

export const LocalizedTextarea = React.forwardRef<HTMLTextAreaElement, React.ComponentPropsWithoutRef<'textarea'>>((props, ref) => {
  const { translateText } = useOptionalI18n();
  return <textarea {...useTranslatedAttributes(props)} ref={ref} placeholder={typeof props.placeholder === 'string' ? translateText(props.placeholder) : props.placeholder} />;
});
LocalizedTextarea.displayName = 'LocalizedTextarea';

export const LocalizedButton = React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<'button'>>((props, ref) => <button {...useTranslatedAttributes(props)} ref={ref} />);
LocalizedButton.displayName = 'LocalizedButton';

export function LocalizedDiv(props: React.HTMLAttributes<HTMLDivElement>) { return <div {...useTranslatedAttributes(props)} />; }
export function LocalizedLink(props: React.ComponentProps<typeof NextLink>) { return <NextLink {...useTranslatedAttributes(props)} />; }
