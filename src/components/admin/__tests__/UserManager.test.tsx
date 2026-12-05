import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import UserManager from '../UserManager';
import type { Role, User } from '@/lib/api';

const api = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), update: vi.fn(), resendInvite: vi.fn() }));
const mailStatus = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ adminApi: { users: api, mail: { status: mailStatus } } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));

const roles = [
  { id: 'r-admin', name: 'Admin' },
  { id: 'r-cash', name: 'Cashier' },
] as Role[];
const me = { id: 'u1', name: 'Owner', email: 'owner@example.com', roleIds: ['r-admin'], status: 'active' } as User;
const ann = { id: 'u2', name: 'Ann', email: 'ann@example.com', roleIds: ['r-cash'], status: 'active' } as User;

const renderManager = (onChanged = vi.fn()) =>
  render(<UserManager roles={roles} currentUserId="u1" canEdit onChanged={onChanged} />);

beforeEach(() => {
  api.list.mockReset().mockResolvedValue([me, ann]);
  api.create.mockReset();
  api.update.mockReset().mockResolvedValue({});
  api.resendInvite.mockReset();
  toast.mockReset();
  mailStatus.mockReset().mockResolvedValue({ hosted: false, addons: { email: false, sms: false } });
});

describe('UserManager', () => {
  it('lists users with their role names, and offers no deactivate on yourself', async () => {
    renderManager();

    const annRow = (await screen.findByText('ann@example.com')).closest('tr') as HTMLElement;
    expect(within(annRow).getByText('Cashier')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deactivate Ann' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deactivate Owner' })).not.toBeInTheDocument();
  });

  it('adds a user with a password and roles, then grants override approval', async () => {
    const onChanged = vi.fn();
    api.create.mockResolvedValue({ id: 'u3' });
    renderManager(onChanged);
    await screen.findByText('ann@example.com');

    fireEvent.click(screen.getByRole('button', { name: /add user/i }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Bo' } });
    fireEvent.change(within(dialog).getByLabelText('Email'), { target: { value: 'bo@example.com' } });
    fireEvent.change(within(dialog).getByLabelText('Password'), { target: { value: 'Str0ng-pass!' } });
    fireEvent.click(within(dialog).getByLabelText('Cashier'));
    fireEvent.click(within(dialog).getByLabelText(/approves manager overrides/i));
    fireEvent.click(within(dialog).getByRole('button', { name: /add user/i }));

    await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(api.create).toHaveBeenCalledWith({ name: 'Bo', email: 'bo@example.com', roleIds: ['r-cash'], password: 'Str0ng-pass!' });
    expect(api.update).toHaveBeenCalledWith('u3', { canOverride: true });
  });

  it('edits without sending a password when it is left blank', async () => {
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Ann' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Ann B' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));

    await vi.waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(api.update).toHaveBeenCalledWith('u2', { name: 'Ann B', email: 'ann@example.com', roleIds: ['r-cash'], canOverride: false });
  });

  it('deactivates someone else', async () => {
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Deactivate Ann' }));

    await vi.waitFor(() => expect(api.update).toHaveBeenCalledWith('u2', { status: 'inactive' }));
  });

  it('keeps the form open and shows why the server refused', async () => {
    api.create.mockRejectedValue(new Error('Password is too common'));
    renderManager();
    await screen.findByText('ann@example.com');

    fireEvent.click(screen.getByRole('button', { name: /add user/i }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Bo' } });
    fireEvent.change(within(dialog).getByLabelText('Email'), { target: { value: 'bo@example.com' } });
    fireEvent.change(within(dialog).getByLabelText('Password'), { target: { value: 'password' } });
    fireEvent.click(within(dialog).getByLabelText('Admin'));
    fireEvent.click(within(dialog).getByRole('button', { name: /add user/i }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Password is too common');
  });

  describe('resending an invitation', () => {
    const pending = { ...ann, invitePending: true } as User;

    it('offers the action only for an active person with a pending invite', async () => {
      api.list.mockResolvedValue([me, pending, { ...ann, id: 'u4', name: 'Cy', email: 'cy@example.com', invitePending: true, status: 'inactive' }, { id: 'u5', name: 'Di', email: 'di@example.com', roleIds: [], status: 'active' }]);
      renderManager();
      await screen.findByText('ann@example.com');

      expect(screen.getAllByRole('button', { name: /resend invite/i })).toHaveLength(1);
      expect(screen.getByRole('button', { name: 'Resend invite to Ann' })).toBeInTheDocument();
    });

    it('confirms when the email went out', async () => {
      api.list.mockResolvedValue([me, pending]);
      api.resendInvite.mockResolvedValue({ inviteSent: true });
      renderManager();
      fireEvent.click(await screen.findByRole('button', { name: 'Resend invite to Ann' }));

      await vi.waitFor(() => expect(toast).toHaveBeenCalled());
      expect(api.resendInvite).toHaveBeenCalledWith('u2');
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Invitation sent' }));
    });

    it('says so when the email could not be delivered', async () => {
      api.list.mockResolvedValue([me, pending]);
      api.resendInvite.mockResolvedValue({ inviteSent: false });
      renderManager();
      fireEvent.click(await screen.findByRole('button', { name: 'Resend invite to Ann' }));

      await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Invitation not sent', variant: 'destructive' })));
    });

    it('shows the server message when the request fails', async () => {
      api.list.mockResolvedValue([me, pending]);
      api.resendInvite.mockRejectedValue(new Error('This person has already accepted their invitation.'));
      renderManager();
      fireEvent.click(await screen.findByRole('button', { name: 'Resend invite to Ann' }));

      await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Could not send invitation', description: 'This person has already accepted their invitation.' })));
    });
  });
});

describe('UserManager add user, hosted', () => {
  const fillAndSubmit = async () => {
    renderManager();
    await screen.findByText('ann@example.com');
    await vi.waitFor(() => expect(mailStatus).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /add user/i }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Bo' } });
    fireEvent.change(within(dialog).getByLabelText('Email'), { target: { value: 'bo@example.com' } });
    fireEvent.click(within(dialog).getByLabelText('Cashier'));
    return dialog;
  };

  beforeEach(() => {
    mailStatus.mockResolvedValue({ hosted: true, addons: { email: false, sms: false } });
  });

  it('has no password field, says Send invite, and sends no password', async () => {
    api.create.mockResolvedValue({ id: 'u3', inviteSent: true });
    const dialog = await fillAndSubmit();
    expect(within(dialog).queryByLabelText('Password')).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send invite' }));

    await vi.waitFor(() => expect(api.create).toHaveBeenCalled());
    expect(api.create).toHaveBeenCalledWith({ name: 'Bo', email: 'bo@example.com', roleIds: ['r-cash'] });
    expect(toast).toHaveBeenCalledWith({ title: 'Invite sent to bo@example.com' });
  });

  it('keeps a message on screen until dismissed when the invite email did not send', async () => {
    api.create.mockResolvedValue({ id: 'u3', inviteSent: false });
    const dialog = await fillAndSubmit();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send invite' }));

    const alert = await screen.findByText(/Bo was added, but the invite email did not send\. Use Resend invite in the list to try again\./);
    expect(toast).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(alert).not.toBeInTheDocument();
  });
});

describe('UserManager add user, standalone', () => {
  it('requires a password and keeps the existing success message', async () => {
    api.create.mockResolvedValue({ id: 'u3' });
    renderManager();
    await screen.findByText('ann@example.com');
    await vi.waitFor(() => expect(mailStatus).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /add user/i }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Bo' } });
    fireEvent.change(within(dialog).getByLabelText('Email'), { target: { value: 'bo@example.com' } });
    fireEvent.click(within(dialog).getByLabelText('Cashier'));
    const submit = within(dialog).getByRole('button', { name: 'Add User' });
    expect(submit).toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText('Password'), { target: { value: 'Str0ng-pass!' } });
    fireEvent.click(submit);

    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith({ title: 'User added' }));
  });
});
