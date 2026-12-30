import { useEffect, useState } from 'react';
import { X } from 'lucide-react';

export function isValidTime24h(value: string): boolean {
  const s = value.trim();
  if (!s) return true;
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  if (!m) return false;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59;
}

function formatAsTyping(raw: string): string {
  const cleaned = raw.replace(/[^\d:]/g, '');
  if (cleaned.includes(':')) {
    const [hPart = '', ...rest] = cleaned.split(':');
    const mPart = rest.join('').replace(/\D/g, '').slice(0, 2);
    return `${hPart.replace(/\D/g, '').slice(0, 2)}:${mPart}`;
  }
  const digits = cleaned.replace(/\D/g, '').slice(0, 4);
  if (digits.length <= 2) return digits;
  return `${digits.slice(0, 2)}:${digits.slice(2)}`;
}

function normalizeOnBlur(raw: string): { value: string; valid: boolean } {
  const s = raw.trim();
  if (!s) return { value: '', valid: true };

  // Handle "9:30", "09:30", "9:5"
  let m = /^(\d{1,2}):(\d{1,2})$/.exec(s);
  if (m) {
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      return {
        value: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
        valid: true,
      };
    }
    return { value: s, valid: false };
  }

  // Handle "0930" or "930"
  const digits = s.replace(/\D/g, '');
  if (digits.length === 3 || digits.length === 4) {
    const padded = digits.padStart(4, '0');
    const hh = Number(padded.slice(0, 2));
    const mm = Number(padded.slice(2, 4));
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      return {
        value: `${padded.slice(0, 2)}:${padded.slice(2, 4)}`,
        valid: true,
      };
    }
    return { value: s, valid: false };
  }

  // Handle "9" or "14" -> "09:00" or "14:00"
  if (digits.length === 1 || digits.length === 2) {
    const hh = Number(digits);
    if (hh >= 0 && hh <= 23) {
      return { value: `${String(hh).padStart(2, '0')}:00`, valid: true };
    }
  }

  return { value: s, valid: false };
}

interface TimeInput24hProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  allowClear?: boolean;
  id?: string;
  ariaLabel?: string;
}

export function TimeInput24h({
  value,
  onChange,
  placeholder = 'HH:MM',
  className = 'w-full min-h-[44px] px-3 py-2 text-sm font-mono bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]',
  allowClear = false,
  id,
  ariaLabel,
}: TimeInput24hProps) {
  const [draft, setDraft] = useState(value || '');
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    setDraft(value || '');
    if (isValidTime24h(value || '')) setInvalid(false);
  }, [value]);

  return (
    <div className="relative">
      <input
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        maxLength={5}
        aria-label={ariaLabel}
        value={draft}
        placeholder={placeholder}
        onChange={(e) => {
          const next = formatAsTyping(e.target.value);
          setDraft(next);
          if (invalid && isValidTime24h(next)) setInvalid(false);
          onChange(next);
        }}
        onBlur={() => {
          const norm = normalizeOnBlur(draft);
          setDraft(norm.value);
          setInvalid(!norm.valid);
          if (norm.valid && norm.value !== value) {
            onChange(norm.value);
          }
        }}
        className={`${className} ${allowClear && draft ? 'pr-8' : ''} ${
          invalid ? 'border-red-400 focus:border-red-500 focus:ring-red-200' : ''
        }`}
      />
      {allowClear && draft && (
        <button
          type="button"
          onClick={() => {
            setDraft('');
            setInvalid(false);
            onChange('');
          }}
          aria-label="Clear time"
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[#5F6368] hover:text-[#202124] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}
      {invalid && (
        <p className="mt-1 text-[11px] text-red-600">Use 24h format HH:MM (00:00–23:59)</p>
      )}
    </div>
  );
}
