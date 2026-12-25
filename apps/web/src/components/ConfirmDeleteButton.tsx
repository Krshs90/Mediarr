import { useEffect, useId, useRef, useState } from 'react';

interface ConfirmDeleteButtonProps {
  /** Human-readable name of the item being deleted (shown in the prompt). */
  itemName: string;
  /** Short sentence explaining what else is removed or affected. */
  consequence: string;
  disabled?: boolean;
  title?: string;
  onConfirm: () => void;
}

/**
 * Renders a Delete button that opens a confirmation alertdialog before
 * invoking `onConfirm`, naming the item and what else will be removed. Tab
 * and Shift+Tab stay inside the dialog while it is open.
 */
export function ConfirmDeleteButton({
  itemName,
  consequence,
  disabled,
  title,
  onConfirm,
}: ConfirmDeleteButtonProps) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const buttons = dialogRef.current?.querySelectorAll<HTMLButtonElement>(
        'button:not(:disabled)',
      );
      const first = buttons?.[0];
      const last = buttons?.[buttons.length - 1];
      if (!first || !last) return;
      // Wrap at either end. Focus can also sit outside the dialog (clicking
      // its text moves focus to the body), so Tab brings it back in.
      const active = document.activeElement;
      const outside = !dialogRef.current?.contains(active);
      if (event.shiftKey && (outside || active === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (outside || active === last)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  return (
    <>
      <button
        type="button"
        className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-red-400 transition hover:bg-red-950 disabled:opacity-50"
        disabled={disabled}
        title={title}
        onClick={() => setOpen(true)}
      >
        Delete
      </button>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setOpen(false)}
        >
          <div
            ref={dialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={descriptionId}
            className="w-full max-w-md space-y-4 rounded-xl border border-zinc-800 bg-zinc-900 p-5 text-zinc-100 shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="space-y-2">
              <h3 id={titleId} className="text-base font-semibold">
                Delete &ldquo;{itemName}&rdquo;?
              </h3>
              <p id={descriptionId} className="text-sm text-zinc-400">
                {consequence}
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                autoFocus
                className="rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-200 transition hover:bg-zinc-800"
                onClick={() => setOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="rounded-lg border border-red-800 bg-red-950 px-3 py-1.5 text-sm font-medium text-red-300 transition hover:bg-red-900 disabled:opacity-50"
                disabled={disabled}
                onClick={() => {
                  setOpen(false);
                  onConfirm();
                }}
              >
                Confirm delete
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
