import { useState } from 'react';
import { useLanguage } from '../lib/i18n';
import { getFastEntryEnterStyle, setFastEntryEnterStyle, type FastEntryEnterStyle } from '../lib/fastEntryStyle';

// Settings -> Fast Entry: choose how the Enter key behaves in the Fast Entry bar.
// Stored on this device only.

export function FastEntryStyleSection() {
  const { t: tr } = useLanguage();
  const [style, setStyle] = useState<FastEntryEnterStyle>(getFastEntryEnterStyle());

  function choose(next: FastEntryEnterStyle) {
    setStyle(next);
    setFastEntryEnterStyle(next);
  }

  const options: { value: FastEntryEnterStyle; title: string; body: string }[] = [
    {
      value: 'step',
      title: tr('चरणबद्ध (Enter = Tab)', 'Step by step (Enter = Tab)'),
      body: tr(
        'Enter ले अर्को ठाउँमा जान्छ र अन्तिममा "सेभ" बटन आउँछ। Enter ले आधा भरेको फारम सेभ गर्दैन।',
        'Enter moves to the next field and the last stop is a Save button. Enter never saves a half-filled entry.',
      ),
    },
    {
      value: 'quick',
      title: tr('छिटो (पुरानै तरिका)', 'Quick (the original way)'),
      body: tr(
        'रकममा Enter थिचेपछि सेभ हुन्छ। विवरणमा Enter ले एकै पटकमा मिलाएर सेभ पनि गर्न सक्छ।',
        'Enter on Amount saves. Enter on Description can fill in and save in one stroke. No Save button.',
      ),
    },
  ];

  return (
    <section className="card card-pad space-y-3">
      <div>
        <h2 className="panel-title mb-1">{tr('फास्ट इन्ट्री: Enter कुञ्जी', 'Fast Entry: Enter key')}</h2>
        <p className="text-xs text-ink-500">{tr('यो रोजाइ यही उपकरणमा मात्र लागू हुन्छ।', 'This choice applies to this device only.')}</p>
      </div>
      <div role="radiogroup" aria-label={tr('Enter कुञ्जी शैली', 'Enter key style')} className="space-y-2">
        {options.map((o) => (
          <label
            key={o.value}
            className={`flex items-start gap-3 rounded-lg border p-3 cursor-pointer ${style === o.value ? 'border-teal-500 bg-teal-50' : 'border-line-300'}`}
          >
            <input
              type="radio"
              name="fast-entry-enter-style"
              checked={style === o.value}
              onChange={() => choose(o.value)}
              className="mt-1"
            />
            <span>
              <span className="block text-sm font-medium text-ink-900">{o.title}</span>
              <span className="block text-xs text-ink-500">{o.body}</span>
            </span>
          </label>
        ))}
      </div>
    </section>
  );
}
