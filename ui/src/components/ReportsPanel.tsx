import { Download, FileText } from 'lucide-react';
import { useEffect, useState } from 'react';
import { LANGUAGES } from '../../../src/shared/languages.ts';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useApp } from '../state';
import { useTheme } from '../theme';
import type { ReportDay } from '../types';
import { Button, Change, IconButton, Panel, useBusy } from './ui';

const FEW = 5;

function Day({ report: { day, trades, won, result }, canPrint }: { report: ReportDay; canPrint: boolean }) {
  const { t, lang, why } = useI18n();
  const { notify } = useApp();
  const [look] = useTheme();
  const [busy, run] = useBusy();
  const date = new Intl.DateTimeFormat(LANGUAGES[lang].dates, { weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(`${day}T12:00`));

  const show = () => {
    // Opened at once: a browser does not let a page open a window later.
    const tab = window.open('', '_blank');
    void run(async () => {
      try {
        const address = URL.createObjectURL(await api.report(day, 'html', lang, look));
        if (tab) tab.location.href = address;
      } catch (err) {
        tab?.close();
        notify(why(err), true);
      }
    });
  };
  const save = () =>
    run(async () => {
      try {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(await api.report(day, 'pdf', lang, look));
        link.download = `MATS-${day}.pdf`;
        link.click();
      } catch (err) {
        notify(why(err), true);
      }
    });

  return (
    <li>
      <div>
        <strong>{date}</strong>
        <p className="muted">{t('reportCount', { n: trades, won })}</p>
      </div>
      {result !== null && <Change value={100 * result} unit="pct" />}
      <span className="days-buttons">
        <Button small icon={FileText} busy={busy !== null} onClick={show}>
          {t('reportOpen')}
        </Button>
        {canPrint && <IconButton icon={Download} label={t('reportSave', { day: date })} disabled={busy !== null} onClick={() => void save()} />}
      </span>
    </li>
  );
}

/** Every day with finished trades, as a page to show or to keep. */
export function ReportsPanel() {
  const { t } = useI18n();
  const { live } = useApp();
  const [list, setList] = useState<{ days: ReportDay[]; canPrint: boolean } | null>(null);
  const [all, setAll] = useState(false);
  const stamp = live?.closedStamp;
  useEffect(() => {
    void api.reports().then(setList, () => undefined);
  }, [stamp]);
  if (!list?.days.length) return null;
  return (
    <Panel title={t('reportsTitle')} text={t(live?.settings.dailyReport ? 'reportsTextOn' : 'reportsText')}>
      <ul className="days">
        {list.days.slice(0, all ? undefined : FEW).map((report) => (
          <Day key={report.day} report={report} canPrint={list.canPrint} />
        ))}
      </ul>
      {!all && list.days.length > FEW && (
        <Button kind="quiet" onClick={() => setAll(true)}>
          {t('showMore')}
        </Button>
      )}
    </Panel>
  );
}
