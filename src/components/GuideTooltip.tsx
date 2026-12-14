import { HelpCircle } from 'lucide-react';
import { useState } from 'react';

interface GuideTooltipProps {
  textId: string;
  label?: string;
}

export function GuideTooltip({ textId, label }: GuideTooltipProps) {
  const [open, setOpen] = useState(false);

  return (
    <span
      className="relative inline-flex items-center align-middle"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label={label || 'Indonesian guide'}
        className="inline-flex items-center justify-center rounded text-slate-400 hover:text-cyan-500 dark:text-slate-500 dark:hover:text-cyan-400 focus-visible:outline-2 focus-visible:outline-cyan-500 transition-colors p-0.5"
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>
      {open && (
        <span
          role="tooltip"
          className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 z-50 w-64 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs leading-relaxed text-slate-700 dark:text-slate-200 shadow-lg pointer-events-none"
        >
          <span className="block font-semibold text-cyan-700 dark:text-cyan-400 mb-0.5">
            Panduan
          </span>
          {textId}
        </span>
      )}
    </span>
  );
}
