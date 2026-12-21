// Chinese words the web reads in data rather than shows as UI text: what agents and people write in task titles
// ("[前端] …") and theme names, and the language's own name for the language picker. UI text lives in ./zh.ts.
import type { Category } from '@shared/types';

/** The language's name in itself, for the language picker. */
export const ZH_NATIVE_NAME = '中文';

/** Chinese title-prefix words and the category each one means (the English words are in lib/hierarchy.ts). */
export const ZH_CATEGORY_PREFIX: Record<string, Category> = {
  产品: 'pm',
  需求: 'pm',
  设计: 'design',
  数据: 'data',
  后端: 'backend',
  前端: 'frontend',
  测试: 'qa',
  运维: 'ops',
  部署: 'ops',
  文档: 'docs',
  调研: 'research',
  修复: 'bug',
  重构: 'refactor',
  安全: 'security',
  杂项: 'misc',
};

/** Chinese theme names and the English theme name whose colour they share (lib/hierarchy.ts KNOWN_THEME). */
export const ZH_THEME_NAMES: Record<string, string> = {
  前端: 'Frontend',
  协作: 'Collaboration',
  数据: 'Data',
  后端: 'Backend',
  设计: 'Design',
  测试: 'Testing',
  运维: 'Ops',
  文档: 'Docs',
};
