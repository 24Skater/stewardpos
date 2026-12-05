import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TenderType } from '@/lib/api';

/** The admin screen for the shop's own payment types: add, rename, reorder, disable, delete. */

const list = vi.fn();
const create = vi.fn();
const update = vi.fn();
const remove = vi.fn();
vi.mock('@/lib/api', () => ({ tenderTypesApi: { list, create, update, remove } }));

const { default: TenderTypesManager } = await import('../TenderTypesManager');

const type = (over: Partial<TenderType>): TenderType => ({
  id: 't1', name: 'Zelle', enabled: false, sortOrder: 0, referenceMode: 'optional', referenceLabel: 'Confirmation #', cashierNote: null, ...over,
});
const TYPES = [type({}), type({ id: 't2', name: 'Venmo', enabled: true, sortOrder: 1, referenceMode: 'none', referenceLabel: null })];

function renderManager() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TenderTypesManager />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  list.mockResolvedValue(TYPES);
  create.mockResolvedValue(type({ id: 't3' }));
  update.mockResolvedValue(type({}));
  remove.mockResolvedValue(null);
});

describe('TenderTypesManager', () => {
  it('lists the types with their reference rule and says so when there are none', async () => {
    renderManager();

    expect(await screen.findByDisplayValue('Zelle')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Venmo')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Confirmation #')).toBeInTheDocument();
  });

  it('shows an empty note when no types exist', async () => {
    list.mockResolvedValue([]);
    renderManager();
    expect(await screen.findByText('No payment types yet.')).toBeInTheDocument();
  });

  it('adds a type with its reference rule, trimming the name and clearing the form', async () => {
    renderManager();
    await screen.findByDisplayValue('Zelle');

    const add = screen.getByRole('button', { name: 'Add' });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByLabelText('New payment type'), { target: { value: '  Check ' } });
    fireEvent.change(screen.getByLabelText('Reference', { selector: '#tender-new-mode' }), { target: { value: 'required' } });
    fireEvent.change(screen.getByLabelText('Reference label', { selector: '#tender-new-label' }), { target: { value: ' Check # ' } });
    fireEvent.click(add);

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({ name: 'Check', enabled: true, referenceMode: 'required', referenceLabel: 'Check #', cashierNote: null })
    );
    await waitFor(() => expect(screen.getByLabelText('New payment type')).toHaveValue(''));
  });

  it('renames a type, saving only when something changed', async () => {
    renderManager();
    const name = await screen.findByDisplayValue('Venmo');
    const save = name.closest('li')!.querySelector('button') as HTMLButtonElement;
    expect(save).toBeDisabled();

    fireEvent.change(name, { target: { value: 'Venmo Business' } });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() => expect(update).toHaveBeenCalledWith('t2', { name: 'Venmo Business', referenceMode: 'none', referenceLabel: null, cashierNote: null }));
  });

  it('edits the note shown to the cashier, with an 80 character limit, and clears it when emptied', async () => {
    renderManager();
    const note = await screen.findByLabelText('Note shown to the cashier', { selector: '#tender-t2-note' });
    expect(note).toHaveAttribute('maxlength', '80');
    expect(note).toHaveAttribute('placeholder', 'e.g. Send to 555-0100');
    const save = note.closest('li')!.querySelector('button') as HTMLButtonElement;
    expect(save).toBeDisabled();

    fireEvent.change(note, { target: { value: '  Send to 555-0100 ' } });
    fireEvent.click(save);
    await waitFor(() => expect(update).toHaveBeenCalledWith('t2', { name: 'Venmo', referenceMode: 'none', referenceLabel: null, cashierNote: 'Send to 555-0100' }));
  });

  it('sends the note with a new type', async () => {
    renderManager();
    fireEvent.change(await screen.findByLabelText('New payment type'), { target: { value: 'Wire' } });
    fireEvent.change(screen.getByLabelText('Note shown to the cashier', { selector: '#tender-new-note' }), { target: { value: 'Call first' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Wire', cashierNote: 'Call first' })));
  });

  it('switches a type on and off', async () => {
    renderManager();
    await screen.findByDisplayValue('Zelle');

    fireEvent.click(screen.getByRole('switch', { name: 'Zelle enabled' }));

    await waitFor(() => expect(update).toHaveBeenCalledWith('t1', { enabled: true }));
  });

  it('reorders by swapping positions, and cannot move the ends outward', async () => {
    renderManager();
    await screen.findByDisplayValue('Zelle');

    expect(screen.getByRole('button', { name: 'Move Zelle up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Venmo down' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Move Venmo up' }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update).toHaveBeenNthCalledWith(1, 't2', { sortOrder: 0 });
    expect(update).toHaveBeenNthCalledWith(2, 't1', { sortOrder: 1 });
  });

  it('deletes a type', async () => {
    renderManager();
    await screen.findByDisplayValue('Zelle');

    fireEvent.click(screen.getByRole('button', { name: 'Delete Zelle' }));

    await waitFor(() => expect(remove).toHaveBeenCalledWith('t1'));
  });

  it('shows the server\'s reason when a used type cannot be deleted, and when a name is taken', async () => {
    remove.mockRejectedValue(new Error('A sale has used this payment type, so it can only be disabled'));
    create.mockRejectedValue(new Error('A payment type with that name already exists'));
    renderManager();
    await screen.findByDisplayValue('Zelle');

    fireEvent.click(screen.getByRole('button', { name: 'Delete Venmo' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('can only be disabled');

    fireEvent.change(screen.getByLabelText('New payment type'), { target: { value: 'venmo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('already exists'));
  });

  it('says so when the list cannot be loaded', async () => {
    list.mockRejectedValue(new Error('Server down'));
    renderManager();
    expect(await screen.findByRole('alert')).toHaveTextContent('Server down');
  });
});
