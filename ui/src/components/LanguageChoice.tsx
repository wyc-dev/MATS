import { ChevronDown, Languages } from 'lucide-react';
import { LANGS, LANGUAGES } from '../../../src/shared/languages.ts';
import { useI18n, type Lang } from '../i18n';

/** Each language under its own name. The list that opens is the browser's own, so it works the same on every device. */
export function LanguageChoice({ short, className = '' }: { short?: boolean; className?: string }) {
  const { t, lang, setLang } = useI18n();
  return (
    <label className={`icon-button with-word language ${className}`}>
      <Languages size={16} aria-hidden />
      <span aria-hidden>{LANGUAGES[lang][short ? 'short' : 'name']}</span>
      <ChevronDown size={14} aria-hidden />
      <select aria-label={t('language')} value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
        {LANGS.map((one) => (
          <option key={one} value={one} lang={one}>
            {LANGUAGES[one].name}
          </option>
        ))}
      </select>
    </label>
  );
}
