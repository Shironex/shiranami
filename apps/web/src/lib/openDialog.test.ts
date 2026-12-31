import { afterEach, describe, expect, it } from 'vitest';
import { isDialogOpen } from './openDialog';

describe('isDialogOpen', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it.each([
    ['an open dialog', '<div role="dialog" data-state="open"></div>', true],
    ['a modal dialog', '<div role="dialog" aria-modal="true"></div>', true],
    ['an open confirm', '<div role="alertdialog" data-state="open"></div>', true],
    ['an inline confirm in the page', '<div role="alertdialog"></div>', false],
    [
      'a popover',
      '<div data-radix-popper-content-wrapper><div role="dialog" data-state="open"></div></div>',
      false,
    ],
    ['nothing', '', false],
  ])('answers for %s', (_name, html, expected) => {
    document.body.innerHTML = html;
    expect(isDialogOpen()).toBe(expected);
  });
});
