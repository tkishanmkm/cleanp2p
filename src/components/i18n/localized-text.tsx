'use client';

import React from 'react';
import { useI18n } from '@/context/i18n-context';

type LocalizedTextProps = {
  value: string;
  before?: string;
  after?: string;
};

/** Translates an exact English UI phrase through the active locale dictionary. */
export function LocalizedText({ value, before = '', after = '' }: LocalizedTextProps) {
  const { translateText } = useI18n();
  return <>{before}{translateText(value)}{after}</>;
}
