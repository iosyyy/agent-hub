// React 19 JSX typings for the Material Web (@material/web 2.5.0) elements the material3 skin renders.
// React 19 passes props to custom elements as properties when the element defines them, else as attributes.
import type { DetailedHTMLProps, HTMLAttributes } from 'react';

type Base = DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & { class?: string; slot?: string };
type Btn = Base & {
  disabled?: boolean;
  href?: string;
  target?: string;
  type?: 'button' | 'submit' | 'reset';
  value?: string;
  form?: string;
  'trailing-icon'?: boolean;
  'has-icon'?: boolean;
};
type Field = Base & {
  label?: string;
  value?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  type?: string;
  rows?: number;
  name?: string;
  'prefix-text'?: string;
  'supporting-text'?: string;
  error?: boolean;
  'error-text'?: string;
};

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'md-filled-button': Btn;
      'md-filled-tonal-button': Btn;
      'md-outlined-button': Btn;
      'md-text-button': Btn;
      'md-icon-button': Btn & { toggle?: boolean; selected?: boolean };
      'md-filled-icon-button': Btn & { toggle?: boolean; selected?: boolean };
      'md-icon': Base;
      'md-fab': Base & { label?: string; variant?: 'surface' | 'primary' | 'secondary' | 'tertiary'; size?: 'small' | 'medium' | 'large'; lowered?: boolean };
      'md-chip-set': Base;
      'md-filter-chip': Base & { label?: string; selected?: boolean; disabled?: boolean; elevated?: boolean; removable?: boolean };
      'md-assist-chip': Base & { label?: string; disabled?: boolean; href?: string; elevated?: boolean; 'has-icon'?: boolean };
      'md-outlined-text-field': Field;
      'md-outlined-select': Base & { label?: string; value?: string; disabled?: boolean; required?: boolean; 'menu-positioning'?: 'absolute' | 'fixed' | 'popover' };
      'md-select-option': Base & { value?: string; selected?: boolean; disabled?: boolean };
      'md-dialog': Base & { open?: boolean; 'no-focus-trap'?: boolean; quick?: boolean };
      'md-menu': Base & { open?: boolean; anchor?: string; positioning?: 'absolute' | 'fixed' | 'document' | 'popover'; quick?: boolean };
      'md-menu-item': Base & { disabled?: boolean; href?: string; selected?: boolean; type?: 'menuitem' | 'option' | 'button' | 'link'; 'keep-open'?: boolean };
      'md-tabs': Base & { 'active-tab-index'?: number; activeTabIndex?: number };
      'md-primary-tab': Base & { active?: boolean; 'inline-icon'?: boolean };
      'md-switch': Base & { selected?: boolean; disabled?: boolean; icons?: boolean };
      'md-linear-progress': Base & { value?: number; max?: number; indeterminate?: boolean; buffer?: number };
      'md-circular-progress': Base & { value?: number; indeterminate?: boolean };
      'md-ripple': Base & { for?: string; disabled?: boolean };
      'md-radio': Base & { checked?: boolean; name?: string; value?: string; disabled?: boolean };
    }
  }
}
