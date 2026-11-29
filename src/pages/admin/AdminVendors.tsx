import { useState } from 'react';
import type { FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import AdminLayout from '@/components/AdminLayout';
import { useCreateVendor, useUpdateVendor, useVendors } from '@/hooks/queries';
import { getErrorMessage } from '@/lib/errors';
import type { Vendor } from '@/lib/api';

/** `null` is a new vendor; a vendor is an edit. */
function VendorDialog({ vendor, onClose }: { vendor: Vendor | null; onClose: () => void }) {
  const create = useCreateVendor();
  const update = useUpdateVendor();
  const [name, setName] = useState(vendor?.name ?? '');
  const [email, setEmail] = useState(vendor?.email ?? '');
  const [phone, setPhone] = useState(vendor?.phone ?? '');
  const [failure, setFailure] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFailure(null);
    // Blank means no value; the server stores null rather than an empty string.
    const body = { name: name.trim(), email: email.trim() || null, phone: phone.trim() || null };
    try {
      if (vendor) await update.mutateAsync({ id: vendor.id, body });
      else await create.mutateAsync(body);
      onClose();
    } catch (err: unknown) {
      setFailure(getErrorMessage(err, 'The vendor could not be saved'));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{vendor ? 'Edit vendor' : 'New vendor'}</DialogTitle>
          <DialogDescription>The email is where purchase orders are sent.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="vendor-name">Name</Label>
            <Input id="vendor-name" required value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="vendor-email">Email</Label>
            <Input id="vendor-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="vendor-phone">Phone</Label>
            <Input id="vendor-phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
          {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
          <Button type="submit" disabled={create.isPending || update.isPending}>Save vendor</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function AdminVendors() {
  const vendors = useVendors();
  const [editing, setEditing] = useState<Vendor | null | undefined>(undefined);

  return (
    <AdminLayout>
      <div className="p-8">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold text-foreground">Vendors</h1>
            <p className="mb-6 text-muted-foreground">Suppliers you order stock from.</p>
          </div>
          <Button onClick={() => setEditing(null)}>Add vendor</Button>
        </div>
        <Card>
          <CardContent className="pt-6">
            {vendors.error && <p role="alert">{getErrorMessage(vendors.error, 'The vendors could not be loaded')}</p>}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Email</TableHead>
                  <TableHead>Phone</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {vendors.data?.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">No vendors yet</TableCell>
                  </TableRow>
                )}
                {vendors.data?.map((v) => (
                  <TableRow key={v.id}>
                    <TableCell className="font-medium">{v.name}</TableCell>
                    <TableCell>{v.email ?? ''}</TableCell>
                    <TableCell>{v.phone ?? ''}</TableCell>
                    <TableCell>
                      <Button variant="ghost" size="sm" onClick={() => setEditing(v)} aria-label={`Edit ${v.name}`}>Edit</Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        {editing !== undefined && <VendorDialog vendor={editing} onClose={() => setEditing(undefined)} />}
      </div>
    </AdminLayout>
  );
}
