/**
 * ConfirmationDialog — accessible native-button confirmation surface
 * (design section 8.4) in the Gentelella modal vocabulary:
 * `.modal-backdrop.show` > `.modal-dialog` with `.modal-header` /
 * `.modal-title` / `.modal-body` / `.modal-footer`.
 *
 * Escape cancels unless a request is pending, initial focus lands on the safe
 * cancel button, and focus is restored to the previously focused element when
 * the dialog closes. The `modal-open` body class owns the scroll lock (as in
 * Gentelella's shell).
 */

import { useEffect, useId, useRef, type ReactNode } from "react";
import { classNames } from "../classnames";

export interface ConfirmationDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  readonly cancelLabel?: string;
  readonly tone?: "default" | "danger";
  readonly pending?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function ConfirmationDialog(props: ConfirmationDialogProps): ReactNode {
  const cancelLabel = props.cancelLabel ?? "Cancel";
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const previouslyFocused = useRef<Element | null>(null);
  const titleId = useId();
  const pending = props.pending === true;

  // Move focus onto the dialog when it opens and restore it when it closes.
  useEffect(() => {
    if (props.open) {
      previouslyFocused.current = document.activeElement;
      cancelRef.current?.focus();
      return;
    }
    const restoreTo = previouslyFocused.current;
    if (restoreTo instanceof HTMLElement) {
      restoreTo.focus();
    }
    previouslyFocused.current = null;
  }, [props.open]);

  // Gentelella's `body.modal-open` owns the page scroll lock while the modal
  // is open.
  useEffect(() => {
    if (!props.open) return;
    document.body.classList.add("modal-open");
    return () => document.body.classList.remove("modal-open");
  }, [props.open]);

  // Escape cancels unless a request is pending.
  useEffect(() => {
    if (!props.open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !pending) {
        event.preventDefault();
        props.onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [props.open, pending, props.onCancel]);

  if (!props.open) return null;
  return (
    <div className="modal-backdrop show">
      <div className="modal-dialog modal-sm" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="modal-header">
          <h2 id={titleId} className="modal-title">
            {props.title}
          </h2>
        </div>
        <div className="modal-body">
          <p>{props.message}</p>
        </div>
        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-outline"
            ref={cancelRef}
            onClick={props.onCancel}
            disabled={pending}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={classNames("btn", props.tone === "danger" ? "btn-danger" : "btn-primary")}
            onClick={props.onConfirm}
            disabled={pending}
          >
            {props.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
