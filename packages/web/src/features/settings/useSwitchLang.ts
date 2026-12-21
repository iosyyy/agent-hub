'use client';

import { useToast } from '@agent-hub/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { getLang, type Lang, setLang, t } from '@/i18n';

import { errMsg, patch } from '../workspace-tabs/http';
import type { SettingsData } from '../workspace-tabs/types';

/** Switch the interface language (config ui.lang): applies at once, saved for the board, the CLI and agent notes. */
export function useSwitchLang() {
  const toast = useToast();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (next: Lang) =>
      patch<{ ok: true; settings: SettingsData }>('/api/v2/settings', { ui: { lang: next } }),
    onMutate: (next) => {
      const before = getLang();
      setLang(next);
      return { before };
    },
    onSuccess: (r) => {
      if (r?.settings) qc.setQueryData(['settings'], r.settings);
      toast.show(t('Language changed to English'), 'ok');
      qc.invalidateQueries({ queryKey: ['board'] });
    },
    onError: (e, _next, ctx) => {
      if (ctx) setLang(ctx.before);
      toast.show(errMsg(e), 'error');
    },
  });
}
