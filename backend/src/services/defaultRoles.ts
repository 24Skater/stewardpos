/** The roles every organisation starts with: the seeder's, and a provisioned org's. */
export const DEFAULT_ROLES = [
  {
    name: 'Admin',
    system_role: 'admin',
    permissions: JSON.stringify({
      inventory: { read: true, write: true, delete: true },
      reports: { read: true, write: true, delete: true },
      exports: { read: true, write: true, delete: true },
      settings: { read: true, write: true, delete: true },
      users: { read: true, write: true, delete: true },
      services: { read: true, write: true, delete: true },
      customers: { read: true, write: true, delete: true },
      orders: { read: true, write: true, delete: true },
      returns: { read: true, write: true, delete: true },
      discounts: { read: true, write: true, delete: true },
      registers: { read: true, write: true, delete: true },
      timeclock: { read: true, write: true, delete: true },
    }),
  },
  {
    name: 'Supervisor',
    system_role: 'supervisor',
    permissions: JSON.stringify({
      inventory: { read: true, write: true, delete: true },
      reports: { read: true, write: false, delete: false },
      exports: { read: true, write: false, delete: false },
      settings: { read: true, write: false, delete: false },
      users: { read: true, write: false, delete: false },
      services: { read: true, write: true, delete: true },
      customers: { read: true, write: true, delete: true },
      orders: { read: true, write: true, delete: false },
      returns: { read: true, write: true, delete: false },
      discounts: { read: true, write: true, delete: false },
      // Write but not delete: a supervisor can name and configure a till,
      // but retiring or revoking one is how a register loses its credential
      // and stops being able to trade. That stays with an admin.
      registers: { read: true, write: true, delete: false },
      timeclock: { read: true, write: true, delete: false },
    }),
  },
  {
    name: 'Reporter',
    system_role: 'reporter',
    permissions: JSON.stringify({
      inventory: { read: true, write: false, delete: false },
      reports: { read: true, write: false, delete: false },
      exports: { read: true, write: false, delete: false },
      settings: { read: false, write: false, delete: false },
      users: { read: false, write: false, delete: false },
      services: { read: true, write: false, delete: false },
      customers: { read: true, write: false, delete: false },
      orders: { read: true, write: false, delete: false },
      returns: { read: true, write: false, delete: false },
      discounts: { read: true, write: false, delete: false },
      // Read-only, and genuinely needed: once reports break down by register,
      // a reporter has to resolve a register id to a name to read them.
      registers: { read: true, write: false, delete: false },
      timeclock: { read: false, write: false, delete: false },
    }),
  },
  {
    // The register's role. `settings.read` is required, not a courtesy: the
    // POS screen needs the store's tax rate, branding, and which tenders are
    // enabled, and reads them from settings. Payment-processor keys are
    // stripped from that response server-side, so this grants a cashier
    // store configuration, not credentials. `customers` read/write lets them
    // attach a sale to an existing customer or add a new one at the till.
    name: 'Standard',
    system_role: 'standard',
    permissions: JSON.stringify({
      inventory: { read: true, write: false, delete: false },
      reports: { read: false, write: false, delete: false },
      exports: { read: false, write: false, delete: false },
      settings: { read: true, write: false, delete: false },
      users: { read: false, write: false, delete: false },
      services: { read: true, write: false, delete: false },
      customers: { read: true, write: true, delete: false },
      orders: { read: true, write: true, delete: false },
      returns: { read: true, write: false, delete: false },
      discounts: { read: true, write: false, delete: false },
      // Read for the same reason as `settings.read` above: the till has to
      // know which register it is and what that register may do. The
      // capability flags — whether there is a cash drawer, whether cash is
      // accepted, whether a PIN is required — decide what the POS screen
      // renders. Write stays false; a cashier configures nothing.
      registers: { read: true, write: false, delete: false },
      timeclock: { read: false, write: false, delete: false },
    }),
  },
] as const;
