import { useLanguage } from '../lib/i18n';

/** Small marker: this value was filled in automatically from past entries. It can still be changed. */
export function AutoBadge({ inline = false }: { inline?: boolean }) {
  const { t } = useLanguage();
  return (
    <span
      data-testid="auto-badge"
      title={t('पहिलेका कारोबारबाट स्वतः भरिएको — बदल्न सकिन्छ', 'Filled in from your past entries - you can change it')}
      className={`${inline ? 'ml-1' : 'pointer-events-none absolute right-8 top-1/2 -translate-y-1/2'} rounded bg-teal-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-teal-700`}
    >
      {t('स्वतः', 'auto')}
    </span>
  );
}
