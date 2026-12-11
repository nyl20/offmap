import type { AnchorHTMLAttributes, ButtonHTMLAttributes } from 'react';

import { ExternalLink } from './external-link';
import styles from './button.module.css';

type Variant = 'primary' | 'secondary';

function classes(variant: Variant, block: boolean) {
  return [styles.btn, styles[variant], block ? styles.block : ''].filter(Boolean).join(' ');
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  block?: boolean;
};

export function Button({ variant = 'primary', block = false, className, ...props }: ButtonProps) {
  return <button className={`${classes(variant, block)} ${className ?? ''}`} {...props} />;
}

type LinkButtonProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
  variant?: Variant;
  block?: boolean;
};

// New-tab links go through ExternalLink, which keeps them working in phone
// apps' built-in browsers (see external-link.tsx).
export function LinkButton({ variant = 'primary', block = false, className, ...props }: LinkButtonProps) {
  const Anchor = props.target === '_blank' ? ExternalLink : 'a';
  return <Anchor className={`${classes(variant, block)} ${className ?? ''}`} {...props} />;
}
