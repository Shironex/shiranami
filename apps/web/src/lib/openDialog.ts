// A popover also has `role="dialog"`, but it sits beside the app rather than
// over it, so keys keep working behind one. An inline confirm (`alertdialog`
// without the open state of an overlay) is part of the page for the same reason.
const DIALOGS =
  '[role="dialog"][data-state="open"], [role="dialog"][aria-modal="true"], [role="alertdialog"][data-state="open"]';
const POPOVER = '[data-radix-popper-content-wrapper]';

/** Whether a dialog, confirm or the command palette is open and owns the keyboard. */
export function isDialogOpen(): boolean {
  return Array.from(document.querySelectorAll(DIALOGS)).some(node => !node.closest(POPOVER));
}
