// Writes both the requirement page's header menu and its details offer, as arguments for useAction's `act`.
import type { Project } from '@shared/types';

import { t } from '@/i18n';
import { patchProject } from '@/lib/api';

type Write = [() => ReturnType<typeof patchProject>, { ok: string }];

export const pinWrite = (p: Project): Write => [
  () => patchProject(p.id, { pinned: !p.pinned }),
  { ok: p.pinned ? t('Unpinned') : t('Pinned') },
];

export const archiveWrite = (p: Project): Write => [
  () => patchProject(p.id, { archived: !p.archived }),
  { ok: p.archived ? t('Unarchived') : t('Archived') },
];

/** The planned finish of one type of work (null clears it). */
export const dateWrite = (p: Project, cat: string, date: string | null): Write => [
  () => patchProject(p.id, { eta: { ...(p.eta ?? {}), [cat]: date } }),
  { ok: date ? t('Date set') : t('Date cleared') },
];
