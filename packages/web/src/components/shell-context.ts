'use client';

import type { PickerProps } from '@agent-hub/ui/components/Picker';
import type { Category } from '@shared/types';
import { createContext, useContext } from 'react';

export type NewPrefill = {
  title?: string;
  parent_id?: string;
  project_id?: string;
  category?: Category;
};
export type PickRequest = Omit<PickerProps, 'open' | 'onClose'> & { onClose?: () => void };
export type DocTarget = { issue_id?: string; project_id?: string; title?: string };

/** Actions the page frame offers to the views (dialogs, pickers and overlays live in the shell). */
export type Shell = {
  openNew: (prefill?: NewPrefill) => void;
  /** New requirement; `then` gets the new requirement id (e.g. to put a task in it). */
  openProject: (then?: (projectId: string) => void, prefill?: string) => void;
  openPalette: () => void;
  openHelp: () => void;
  /** + Dispatch another */
  openDispatch: (issueId: string) => void;
  /** Hand over…: another agent goes on with this conversation's work. */
  openHandover: (workspaceId: string) => void;
  /** + Link a doc / + Add */
  openDoc: (target: DocTarget) => void;
  /** Opens the pick-one popover next to `anchor`. */
  pick: (r: PickRequest) => void;
  /** The board on screen is the bundled sample data (writes are refused). */
  fixture: boolean;
};

const noop = () => {};
export const ShellContext = createContext<Shell>({
  openNew: noop,
  openProject: noop,
  openPalette: noop,
  openHelp: noop,
  openDispatch: noop,
  openHandover: noop,
  openDoc: noop,
  pick: noop,
  fixture: false,
});
export const useShell = () => useContext(ShellContext);
