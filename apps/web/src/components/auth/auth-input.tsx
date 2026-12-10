'use client';

import { useId, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { EyeIcon, EyeSlashIcon } from '@phosphor-icons/react/ssr';

import styles from './sign-in-experience.module.css';

type AuthInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'className'> & {
  label: string;
  /** Leading icon inside the field. */
  icon?: ReactNode;
  /** Right side of the label row (e.g. a "Forgot password?" link or a hint). */
  aside?: ReactNode;
};

/**
 * Labelled, icon-led text field for the auth cards. type="password" gets a
 * show/hide toggle.
 */
export function AuthInput({ label, icon, aside, type = 'text', id, ...inputProps }: AuthInputProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const [revealed, setRevealed] = useState(false);
  const isPassword = type === 'password';

  return (
    <div className={styles.field}>
      <div className={styles.labelRow}>
        <label htmlFor={inputId} className={styles.fieldLabel}>
          {label}
        </label>
        {aside}
      </div>
      <div className={`${styles.inputWrap} ${icon ? '' : styles.inputWrapPlain}`}>
        {icon ? (
          <span className={styles.inputIcon} aria-hidden="true">
            {icon}
          </span>
        ) : null}
        <input
          id={inputId}
          type={isPassword && revealed ? 'text' : type}
          className={styles.input}
          {...inputProps}
        />
        {isPassword ? (
          <button
            type="button"
            className={styles.reveal}
            onClick={() => setRevealed((v) => !v)}
            aria-label={revealed ? 'Hide password' : 'Show password'}
            aria-pressed={revealed}
          >
            {revealed ? <EyeSlashIcon size={18} /> : <EyeIcon size={18} />}
          </button>
        ) : null}
      </div>
    </div>
  );
}
