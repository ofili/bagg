'use client';

import { Monitor, Moon, Sun } from 'lucide-react';

import { FormSection, RadioGroup } from '@/components/ui';
import { cn } from '@/lib/cn';

import { ThemePreference, useTheme } from './theme-provider';

const OPTIONS: {
  value: ThemePreference;
  label: string;
  description: string;
  Icon: typeof Monitor;
}[] = [
  {
    value: 'system',
    label: 'System',
    description: 'Follow your device settings',
    Icon: Monitor,
  },
  {
    value: 'light',
    label: 'Light',
    description: 'Always use light mode',
    Icon: Sun,
  },
  {
    value: 'dark',
    label: 'Dark',
    description: 'Always use dark mode',
    Icon: Moon,
  },
];

export function ThemePreferenceSection() {
  const { preference, resolvedTheme, setPreference } = useTheme();

  return (
    <FormSection
      id="appearance"
      title="Appearance"
      description="Choose how Bagg looks on this device."
      className="scroll-mt-24"
    >
      <RadioGroup
        label="Theme"
        value={preference}
        onChange={(value) => setPreference(value as ThemePreference)}
        variant="cards"
        columns={3}
        options={OPTIONS.map(({ value, label, description, Icon }) => ({
          value,
          label,
          description,
          icon: <Icon className="h-5 w-5" aria-hidden="true" />,
        }))}
      />

      <p className="text-caption text-text-muted" aria-live="polite">
        {preference === 'system'
          ? `Following your device preference. Currently using ${resolvedTheme} mode.`
          : `Your preference is saved. Bagg is using ${resolvedTheme} mode.`}
      </p>
    </FormSection>
  );
}

/**
 * Compact appearance picker for the account sheet, where the phone header no
 * longer has room for its own theme button.
 */
export function ThemePreferenceInline() {
  const { preference, setPreference } = useTheme();

  return (
    <div className="px-3 py-2">
      <p className="text-caption font-extrabold uppercase tracking-wide text-text-muted">
        Appearance
      </p>

      <div
        role="radiogroup"
        aria-label="Appearance"
        className="mt-2 grid grid-cols-3 gap-1.5"
      >
        {OPTIONS.map(({ value, label, Icon }) => {
          const selected = preference === value;

          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => setPreference(value)}
              className={cn(
                'flex min-h-11 flex-col items-center justify-center gap-1',
                'rounded-btn border-brut-thin px-1 py-2',
                'text-caption font-bold',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mango focus-visible:ring-offset-2',
                selected
                  ? 'border-ink bg-mango text-on-mango'
                  : 'border-line bg-surface text-text hover:bg-surface-tint',
              )}
            >
              <Icon aria-hidden className="h-4 w-4" />
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
