import React, { useEffect, useRef, useState } from 'react';

interface BufferedNumberInputProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  fallback?: number;
  maxDigits?: number;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
  title?: string;
  onCommit: (nextValue: number) => void;
}

export const BufferedNumberInput: React.FC<BufferedNumberInputProps> = ({
  value,
  min,
  max,
  step = 1,
  fallback,
  maxDigits = 3,
  disabled = false,
  className = '',
  ariaLabel,
  title,
  onCommit,
}) => {
  const [draft, setDraft] = useState<string>(String(value));
  const isFocusedRef = useRef(false);

  useEffect(() => {
    if (!isFocusedRef.current) {
      setDraft(String(value));
    }
  }, [value]);

  const clampValue = (raw: string): number => {
    const parsed = parseInt(raw, 10);
    if (Number.isNaN(parsed)) {
      const fb = fallback ?? value;
      return Math.max(min, Math.min(max, fb));
    }
    return Math.max(min, Math.min(max, parsed));
  };

  const commitDraft = (raw: string) => {
    const next = clampValue(raw);
    setDraft(String(next));
    if (next !== value) {
      onCommit(next);
    }
  };

  return (
    <input
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      disabled={disabled}
      value={draft}
      aria-label={ariaLabel}
      title={title}
      onFocus={(e) => {
        isFocusedRef.current = true;
        e.currentTarget.select();
      }}
      onChange={(e) => {
        const digits = e.target.value.replace(/[^0-9]/g, '').slice(0, maxDigits);
        setDraft(digits);
        if (digits.length > 0) {
          const parsed = parseInt(digits, 10);
          if (!Number.isNaN(parsed) && parsed >= min && parsed <= max && parsed !== value) {
            onCommit(parsed);
          }
        }
      }}
      onBlur={() => {
        isFocusedRef.current = false;
        commitDraft(draft);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          isFocusedRef.current = false;
          commitDraft(draft);
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          isFocusedRef.current = false;
          setDraft(String(value));
          e.currentTarget.blur();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          const cur = parseInt(draft, 10);
          const next = Math.min(max, Math.max(min, (Number.isNaN(cur) ? value : cur) + step));
          setDraft(String(next));
          if (next !== value) onCommit(next);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          const cur = parseInt(draft, 10);
          const next = Math.max(min, Math.min(max, (Number.isNaN(cur) ? value : cur) - step));
          setDraft(String(next));
          if (next !== value) onCommit(next);
        }
      }}
      className={className}
    />
  );
};
