import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfirmDeleteButton } from './ConfirmDeleteButton';

describe('ConfirmDeleteButton (issue #302)', () => {
  it('opens a dialog naming the item and consequence before calling onConfirm', () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmDeleteButton
        itemName="Living Room Jellyfin"
        consequence="Its libraries and synced items will also be removed."
        onConfirm={onConfirm}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).not.toHaveBeenCalled();

    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('Delete “Living Room Jellyfin”?');
    expect(dialog).toHaveTextContent('Its libraries and synced items will also be removed.');

    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('cancels without deleting on Cancel or Escape', () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmDeleteButton
        itemName="qBittorrent"
        consequence="Its grab history will also be removed."
        onConfirm={onConfirm}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('keeps Tab and Shift+Tab inside the open dialog', async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button">Before</button>
        <ConfirmDeleteButton
          itemName="qBittorrent"
          consequence="Its grab history will also be removed."
          onConfirm={vi.fn()}
        />
        <button type="button">After</button>
      </>,
    );

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const confirm = screen.getByRole('button', { name: 'Confirm delete' });
    expect(cancel).toHaveFocus();

    await user.tab();
    expect(confirm).toHaveFocus();
    await user.tab();
    expect(cancel).toHaveFocus();
    await user.tab({ shift: true });
    expect(confirm).toHaveFocus();

    // Clicking the dialog's text drops focus to the body; Tab re-enters.
    confirm.blur();
    await user.tab();
    expect(cancel).toHaveFocus();
    cancel.blur();
    await user.tab({ shift: true });
    expect(confirm).toHaveFocus();
  });

  it('does not open when disabled', () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmDeleteButton
        itemName="admin"
        consequence="Their API tokens will also be removed."
        disabled
        title="You cannot delete your own account."
        onConfirm={onConfirm}
      />,
    );

    const button = screen.getByRole('button', { name: 'Delete' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'You cannot delete your own account.');
    fireEvent.click(button);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
